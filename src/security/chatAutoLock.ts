import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { firebaseConfig } from '../firebase';
import { readChatLock } from './chatLock';
import { chatPinStore } from './chatPin';

export const autoLockMinutes = [0, 1, 5, 15] as const;
type AutoLockMinutes = typeof autoLockMinutes[number];
const scope = JSON.stringify([firebaseConfig.projectId, firebaseConfig.firestoreDatabaseId ?? '(default)']);
const delayKey = (uid: string) => 'covo-auto-lock:' + scope + ':' + uid;
const hiddenKey = (uid: string) => 'covo-background-at:' + scope + ':' + uid;
const coverAttribute = 'data-covo-chat-private';
const preferenceChanged = 'covo-auto-lock-changed';

export function getAutoLockMinutes(uid: string): AutoLockMinutes {
  try {
    const value = Number(window.localStorage.getItem(delayKey(uid)));
    return autoLockMinutes.find((minutes) => minutes === value) ?? 0;
  } catch { return 0; }
}

export function setAutoLockMinutes(uid: string, value: number) {
  const minutes = autoLockMinutes.find((item) => item === value);
  if (minutes === undefined || (minutes > 0 && !navigator.locks)) throw new Error('Auto-lock unavailable');
  // Check storage before allowing the setting to be enabled.
  window.sessionStorage.setItem(hiddenKey(uid), '');
  if (minutes) window.localStorage.setItem(delayKey(uid), String(minutes));
  else window.localStorage.removeItem(delayKey(uid));
  window.dispatchEvent(new Event(preferenceChanged));
}

function subscribeAutoLockPreference(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener(preferenceChanged, refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener(preferenceChanged, refresh);
  };
}

export function useAutoLockMinutes(uid: string) {
  const snapshot = useCallback(() => getAutoLockMinutes(uid), [uid]);
  return useSyncExternalStore(subscribeAutoLockPreference, snapshot);
}

export function useChatAutoLock(uid: string | undefined, marker: string | null) {
  const [failure, setFailure] = useState<string>();

  useLayoutEffect(() => {
    if (!uid) return;
    const accountId = uid;
    const root = document.documentElement;
    const key = hiddenKey(accountId);
    let active = true;
    let checking = false;
    let hiddenAt: number | undefined;
    try { hiddenAt = Number(window.sessionStorage.getItem(key)) || undefined; } catch { /* In-memory fallback. */ }

    function clearBackgroundTime() {
      hiddenAt = undefined;
      try { window.sessionStorage.removeItem(key); } catch { /* In-memory fallback. */ }
    }

    function cover() { root.setAttribute(coverAttribute, ''); }
    function reveal() { root.removeAttribute(coverAttribute); }

    function background() {
      if (!getAutoLockMinutes(accountId) || readChatLock(accountId)) return;
      hiddenAt ??= Date.now();
      try { window.sessionStorage.setItem(key, String(hiddenAt)); } catch { /* Keep the active tab protected. */ }
      cover();
    }

    function foreground() {
      if (checking) return;
      const minutes = getAutoLockMinutes(accountId);
      const start = hiddenAt;
      const elapsed = start === undefined ? 0 : Date.now() - start;
      if (readChatLock(accountId)) {
        clearBackgroundTime();
        return; // The committed lock screen releases the cover.
      }
      if (!minutes || start === undefined || (elapsed >= 0 && elapsed < minutes * 60_000)) {
        clearBackgroundTime();
        reveal();
        return;
      }
      cover();
      checking = true;
      void chatPinStore(accountId).lock(() => active && getAutoLockMinutes(accountId) === minutes).then(() => {
        if (!active) return;
        clearBackgroundTime();
        if (!readChatLock(accountId)) reveal();
      }).catch(() => {
        if (active) setFailure(accountId);
      }).finally(() => { checking = false; });
    }

    function visibilityChanged() {
      if (document.hidden) background();
      else foreground();
    }

    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('pagehide', background);
    window.addEventListener('pageshow', visibilityChanged);
    visibilityChanged();
    return () => {
      active = false;
      reveal();
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('pagehide', background);
      window.removeEventListener('pageshow', visibilityChanged);
    };
  }, [uid]);

  useLayoutEffect(() => {
    if (marker || failure === uid && failure !== undefined) document.documentElement.removeAttribute(coverAttribute);
  }, [marker, uid, failure]);

  return failure !== undefined && failure === uid;
}
