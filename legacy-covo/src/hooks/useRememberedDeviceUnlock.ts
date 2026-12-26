import { useEffect, useRef, useState } from 'react';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { rememberedDeviceStore } from '../crypto/rememberedDevice';
import { openGeneratedDeviceSecret } from '../crypto/generatedDeviceVault';
import { readChatLock } from '../security/chatLock';

const enrolledEvent = 'covo-device-enrolled';

export function announceDeviceEnrollment(activated = false) {
  window.dispatchEvent(new CustomEvent(enrolledEvent, { detail: activated }));
}


type Mode = 'checking' | 'manual' | 'saved' | 'transfer' | 'failed' | 'pendingManual';
type Prepare = () => Promise<{ kind: string }>;

export function useRememberedDeviceUnlock(namespace: string, uid: string, unlock: (passphrase: string) => void, prepare?: Prepare, alreadyOpen = false, session?:(id:string)=>string|undefined) {
  const live = useRef(alreadyOpen);
  live.current = alreadyOpen;
  const open = useRef(unlock);
  const setup = useRef(prepare);
  const retry = useRef<() => void>(undefined);
  const [mode, setMode] = useState<Mode>('checking');
  open.current = unlock;
  setup.current = prepare;
  useEffect(() => {
    let active = true;
    let checking = false;
    let opened = false;
    let refreshPending = false;
    const store = openDeviceVaultStore(namespace);
    const allowed = () => active && !readChatLock(uid);
    async function check(force = false) {
      if (checking) { refreshPending = true; return; }
      if (!active || (opened && !force)) return;
      checking = true;
      setMode('checking');
      try {
        if (!allowed()) throw new Error('Locked');
        let vault = await store.read(uid);
        if (!allowed()) return;
        if (!vault?.registered) {
          if (vault && !vault.localUnlock) { setMode('pendingManual'); return; }
          const enroll = setup.current;
          if (!enroll) { setMode('failed'); return; }
          const prepareOnce = async () => {
            if (!allowed()) throw new Error('Locked');
            if ((await store.read(uid))?.registered) return { kind: 'registered' };
            return enroll();
          };
          const status = navigator.locks
            ? await navigator.locks.request(JSON.stringify(['covo-first-device', namespace, uid]), prepareOnce)
            : await prepareOnce();
          if (!allowed()) return;
          if (status.kind === 'recovery' || status.kind === 'conflict') { setMode('transfer'); return; }
          if (status.kind !== 'registered') throw new Error('Registration pending');
          vault = await store.read(uid);
        }
        if (!vault?.registered || vault.uid !== uid) throw new Error('Unavailable');
        const passphrase = session?.(vault.publicKeys.deviceId) ?? (vault.localUnlock ? await openGeneratedDeviceSecret(namespace, vault)
          : await rememberedDeviceStore(namespace, uid, vault.publicKeys.deviceId).read().catch(() => undefined));
        if (!allowed()) return;
        if (!passphrase) { setMode('manual'); return; }
        opened = true;
        setMode('saved');
        open.current(passphrase);
      } catch {
        if (active) setMode('failed');
      } finally {
        checking = false;
        if (refreshPending && active) { refreshPending = false; void check(); }
      }
    }
    const refresh = (event?: Event) => {
      if (!live.current) void check(event instanceof CustomEvent && event.detail === true);
    };
    retry.current = () => void check(true);
    refresh();
    window.addEventListener(enrolledEvent, refresh);
    return () => { active = false; retry.current = undefined; window.removeEventListener(enrolledEvent, refresh); };
  }, [namespace, uid]);
  return { mode, retry: () => retry.current?.() };
}
