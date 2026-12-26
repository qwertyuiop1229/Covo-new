import {keepUnlock,prefersPassword} from '../sessionAdmission';
import { recordDiagnostic } from '../security/diagnostics';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FirebaseError } from 'firebase/app';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import { auth, firebaseConfig, googleProvider } from '../firebase';
import { deviceKeysEqual, exportAccountMaterial, unlockDeviceVault, type DeviceVault } from '../crypto/deviceKeys';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import {
  approvePairing, createRecoveryBackup, finishPairing, newPairRequest, openRecoveryBackup, pairingCode, signAction,
  validatePairRequest, type DeviceLifecycle, type PairApproval, type PairRequest,
} from '../crypto/deviceLifecycle';
import { createOlmIdentity, openOlmStore } from '../crypto/olmDm';
import { createLifecycleClient } from '../services/deviceLifecycleClient';
import { createGeneratedDeviceVault, openGeneratedDeviceSecret } from '../crypto/generatedDeviceVault';
import { stageDeviceVault } from '../crypto/stageDeviceVault';
import { announceDeviceEnrollment } from '../hooks/useRememberedDeviceUnlock';
import { rememberedDeviceStore } from '../crypto/rememberedDevice';

const namespace = `${firebaseConfig.projectId}-${firebaseConfig.firestoreDatabaseId ?? '(default)'}`;
const field = 'w-full rounded-md border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-input)] px-3 py-2 text-sm';
const button = 'rounded-md border border-[var(--dc-border-strong)] px-3 py-2 text-sm font-semibold text-[var(--dc-text-primary)] disabled:opacity-50';
type Mode = 'join-code' | 'approve-code' | 'replace' | 'extend' | 'choose' | 'lost' | 'backup' | 'restore' | 'join' | 'approve';
type PairingDisplay = { file: File; value: string; code?: string; expires: number };
const pairingFileLimit = 8192;
const replacementCodeStore = (vault: DeviceVault, backupId: string) =>
  rememberedDeviceStore(namespace + '-recovery', vault.uid, vault.publicKeys.deviceId + ':' + backupId);



function pairingDisplay(payload: PairRequest | PairApproval, code?: string): PairingDisplay {
  const value = JSON.stringify(payload);
  const request = 'recipientKey' in payload;
  const file = new File([value], request ? 'covo-device-request.txt' : 'covo-device-approval.txt', { type: 'text/plain' });
  return { file, value, code, expires: request ? payload.expires : payload.grant.expires };
}

class RecoveryGuidance extends Error {}
class BackupUnconfirmed extends Error {}

export function DeviceLifecyclePanel({ user, onManaged, onSwitchAccount, login, onAdded }: { onAdded?:(state:DeviceLifecycle)=>void; login?: boolean; user: User; onSwitchAccount?: () => void; onManaged: (managed: boolean) => void }) {
  const [state, setState] = useState<DeviceLifecycle | null>(null);
  const [retry, setRetry] = useState(0);
  const [local, setLocal] = useState<DeviceVault | undefined>();
  const [mode, setMode] = useState<Mode>('choose');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [fault, setFault] = useState(false);
  const [display, setDisplay] = useState<PairingDisplay | null>(null);
  const [pairingDownload,setPairingDownload]=useState<{ file: File; url: string }>();
  const [pairingQr,setPairingQr]=useState<{ value: string; image: string }>();
  const [pairingNotice,setPairingNotice]=useState('');
  const [pairingInputName,setPairingInputName]=useState('');
  const [relayCode, setRelayCode] = useState('');
  const [relayReady, setRelayReady] = useState(false);
  const [relayRequest, setRelayRequest] = useState<PairRequest>();
  const [targetSelected, setTargetSelected] = useState(false);
  const [restoreDetails, setRestoreDetails] = useState(false);
  const restoreSecret = useRef('');
  const shareable = Boolean(display && typeof navigator.share === 'function' && navigator.canShare?.({ files: [display.file] }));
  const pairingUrl = pairingDownload?.file === display?.file ? pairingDownload?.url : undefined;
  useEffect(()=>{
    setPairingQr(undefined);
    setPairingNotice('');
    if (!display) { setPairingDownload(undefined); return; }
    const url = URL.createObjectURL(display.file);
    setPairingDownload({ file:display.file, url });
    return ()=>URL.revokeObjectURL(url);
  },[display]);
  const [scanned, setScanned] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [storedCodeId, setStoredCodeId] = useState<string>();
  const codeField = useRef<HTMLTextAreaElement>(null);
  const [clipboardNotice, setClipboardNotice] = useState('');
  const [manualNewDevice, setManualNewDevice] = useState(false);
  const [method, setMethod] = useState<'code' | 'passphrase'>('code');
  const [target, setTarget] = useState('');
  const pending = useRef<Awaited<ReturnType<typeof newPairRequest>> | null>(null);
  const [step,setStep]=useState('');
  const resultRef=useRef<HTMLDivElement>(null);
  const [completed,setCompleted]=useState(false);
  useEffect(()=>{
    if (notice || step || storedCodeId || recoveryCode) {
      const frame=requestAnimationFrame(()=>resultRef.current?.scrollIntoView({block:'nearest'}));
      return ()=>cancelAnimationFrame(frame);
    }
  },[notice,step,recoveryCode,storedCodeId]);
  const running = useRef(false);
  const client = createLifecycleClient(user);
  const store = openDeviceVaultStore(namespace);
  const currentDevice = local && state?.devices[local.publicKeys.deviceId];
  const matchedDevice = local && currentDevice && deviceKeysEqual(currentDevice.keys, local.publicKeys) ? currentDevice : undefined;
  const approved = Boolean(matchedDevice && !matchedDevice.revoked);
  const revokedHere = matchedDevice?.revoked === true;
  const requiresFreshBrowser = Boolean((local?.registered || currentDevice) && !revokedHere);
  const revocable = Object.entries(state?.devices ?? {}).filter(([id, item]) => id !== local?.publicKeys.deviceId && !item.revoked);
  const browserManaged = Boolean(local?.localUnlock);
  const replacing = mode === 'replace';
  const extending = mode === 'extend' || replacing;
  const full = revocable.length >= 2;
  const newDeviceFlow = extending || mode === 'join' || mode === 'restore';
  const needsNewDevicePass = newDeviceFlow && (local && !revokedHere ? !local.localUnlock : manualNewDevice);
  const pendingStoredCode = storedCodeId && state?.backup?.id === storedCodeId;
  const [usePassword,setUsePassword]=useState(()=>prefersPassword(user));
  const hasGoogle = user.providerData.some((provider) => provider.providerId === 'google.com');

  const both=hasGoogle && !!user.email && user.providerData.some(p=>p.providerId==='password');
  const google=hasGoogle && !(both && usePassword);
  function confirmationField() {
    return <>{confirmationInput()}{both && <button type="button" disabled={busy} className="covo-secondary min-h-11"
      onClick={()=>setUsePassword(google)}>{google?'パスワードで本人確認する':'Googleで本人確認する'}</button>}</>;
  }
  function confirmationInput() {
    if (google) return <p className="text-sm text-[var(--dc-text-secondary)]">次にGoogleで本人確認します。</p>;
    return <label className="text-sm">本人確認用のログインパスワード
      <input type="password" name="accountPassword" autoComplete="current-password" className={field} required disabled={busy} />
    </label>;
  }

  async function confirmDeviceSecret(vault: DeviceVault, passphrase: string, accountPassword: string) {
    if (!vault.localUnlock) return passphrase;
    if (auth.currentUser !== user) throw new Error('Account changed');
    if (google) await reauthenticateWithPopup(user, googleProvider);
    else if (accountPassword && user.email && user.providerData.some((provider) => provider.providerId === 'password')) {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, accountPassword));
    } else throw new Error('Account confirmation unavailable');
    if (auth.currentUser !== user) throw new Error('Account changed');
    return openGeneratedDeviceSecret(namespace, vault);
  }

  useEffect(() => {
    let active = true;
    const unavailable = () => {
      if (!active) return;
      active = false;
      window.clearTimeout(timeout);
      setFault(true);
      setNotice('端末管理を読み込めません。接続とブラウザーの保存設定を確認してから再試行してください。');
    };
    const timeout = window.setTimeout(unavailable, 12_000);
    Promise.all([createLifecycleClient(user).read(), openDeviceVaultStore(namespace).read(user.uid)]).then(async ([remote, vault]) => {
      if (!active) return;
      if (remote.backup === undefined) { unavailable(); return; }
      const entry = vault && remote.devices[vault.publicKeys.deviceId];
      if (vault && !vault.registered && entry && !entry.revoked && deviceKeysEqual(entry.keys, vault.publicKeys)) {
        await openDeviceVaultStore(namespace).markRegistered(user.uid, vault.publicKeys.deviceId);
        vault = { ...vault, registered: true };
        if (active) announceDeviceEnrollment(true);
      }
      if (!active) return;
      window.clearTimeout(timeout);
      setState(remote); setLocal(vault);
      if (vault?.localUnlock && entry?.revoked === false && remote.activeDeviceId === vault.publicKeys.deviceId && remote.backup) {
        const code = await replacementCodeStore(vault, remote.backup.id).read().catch(() => undefined);
        if (active && auth.currentUser === user && code) {
          setStoredCodeId(remote.backup.id);
        }
      }
    }).catch(unavailable);
    return () => { active = false; window.clearTimeout(timeout); };
  }, [user, retry]);

  useEffect(() => {
    if (state) onManaged(state.activeEpoch > 0 || Object.keys(state.devices).length > 1);
  }, [state, onManaged]);

  async function run(operation: () => Promise<void>, success?: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true); setCompleted(false); setFault(false); setNotice('');
    try { await operation(); if (success) setNotice(success); }
    catch (error) {
      setFault(true);
      const code = error instanceof FirebaseError ? error.code : '';
      if (error instanceof RecoveryGuidance) {
        setNotice(error.message);
      } else if (error instanceof BackupUnconfirmed) {
        setNotice('保存結果を確認できません。接続が戻ったら端末管理を開き直し、バックアップを作り直してください。');
      } else if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') {
        setNotice('操作を完了できませんでした。本人確認欄にはCovoにログインするときのパスワードを入力してください。');
      } else if (extending) {
        setNotice('この端末の追加を確認できませんでした。本人確認をやり直してください。別の端末で登録を変更した場合は、この画面を開き直してください。');
      } else if (mode==='restore' && !requiresFreshBrowser) {
        setNotice('操作を完了できませんでした。設定を閉じてもう一度開き、「この端末でチャットできます」が表示されるか確認してください。表示されない場合はネット接続とブラウザーの保存設定を確認してください。');
      } else {
        setNotice('操作を完了できませんでした。入力内容、登録状態、手続きの有効期限、接続を確認してください。');
      }
    }
    finally { setBusy(false); setStep(''); running.current = false; }
  }

  async function loadPairingFile(file: File, image: boolean) {
    setScanned('');
    setPairingInputName('');
    await run(async () => {
      try {
        if (!image && file.size > pairingFileLimit) throw new Error();
        const value = (image ? await (await import('../utils/imageQr')).imageQr(file) : await file.text()).trim();
        if (value.length > pairingFileLimit) throw new Error();
        const parsed = JSON.parse(value);
        if (mode === 'approve') {
          validatePairRequest(parsed, user.uid);
        } else if (mode === 'join') {
          const request = pending.current?.request;
          if (!request || request.expires <= Date.now() || parsed.grant?.uid !== user.uid ||
            parsed.grant?.payload?.id !== request.id || typeof parsed.ciphertext !== 'string' ||
            typeof parsed.encapsulation !== 'string') throw new Error();
        } else return;
        setScanned(value);
        setPairingInputName(file.name);
      } catch {
        throw new RecoveryGuidance(image
          ? 'QRコードを読み取れませんでした。「ファイルを選ぶ」から読み込むか、もう一方の端末で作り直してください。'
          : 'このファイルを読み込めません。もう一方の端末で今の手続き用に作ったファイルを選んでください。');
      }
    });
  }

  async function sharePairing(displayed: PairingDisplay, copy = false) {
    if (displayed.expires <= Date.now()) {
      setPairingNotice('有効期限が切れました。新しい端末でやり直してください。');
      return;
    }
    try {
      if (copy) {
        await navigator.clipboard.writeText(displayed.value);
        setPairingNotice('コピーしました。もう一方の端末で貼り付けてください。');
      } else {
        await navigator.share({ files: [displayed.file], title: 'Covoの端末確認' });
      }
    } catch (error) {
      if ((error as { name?: string })?.name !== 'AbortError') {
        setPairingNotice('ファイルを保存して、もう一方の端末に渡してください。');
      }
    }
  }

  async function stageOlm(vault: DeviceVault, passphrase: string, epoch: number, signer: CryptoKey) {
    const olm = await openOlmStore(namespace + '-epoch-' + epoch, user.uid, passphrase);
    try {
      return await olm.update(async (existing) => {
        if (existing && existing.bundle.device.deviceId !== vault.publicKeys.deviceId) throw new Error('Local state conflict');
        const saved = existing ?? await createOlmIdentity(vault.publicKeys, signer);
        return { state: saved, result: saved.bundle };
      });
    } finally { olm.close(); }
  }

  async function registered(vault: DeviceVault, remote: DeviceLifecycle, manual?:string) {
    await store.markRegistered(user.uid, vault.publicKeys.deviceId);
    if(login && manual && auth.currentUser===user && !vault.localUnlock) keepUnlock(user,vault.publicKeys.deviceId,manual);
    setLocal({ ...vault, registered: true });
    setMode('choose'); setDisplay(null); setScanned(''); pending.current = null;
    setState(remote);
    if (mode === 'join' || mode === 'join-code' || extending) onAdded?.(remote);
    if (!login || mode !== 'restore') announceDeviceEnrollment(true);
  }

  async function completeRegistration(command: Parameters<typeof client.execute>[0], vault: DeviceVault, backupId?: string, manual?:string) {
    function matches(remote: DeviceLifecycle | null): remote is DeviceLifecycle {
      if (!remote) return false;
      const entry = remote.devices[vault.publicKeys.deviceId];
      return Boolean(entry && !entry.revoked && deviceKeysEqual(entry.keys, vault.publicKeys)
        && (command.operation !== 'restart' || (remote.activeDeviceId === vault.publicKeys.deviceId && remote.accountPublicKey === vault.publicKeys.accountSigningPublicKey))
        && (!backupId || (remote.backup?.id === backupId && remote.activeDeviceId === vault.publicKeys.deviceId)));
    }
    let remote: DeviceLifecycle | null;
    try { remote = await client.execute(command); }
    catch (error) {
      remote = await client.read().catch(() => null);
      if (!matches(remote)) throw error;
    }
    if (!matches(remote) || auth.currentUser !== user) throw new Error('Registration could not be verified');
    await registered(vault, remote, manual);
  }

  function restart(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state || state.backup !== null || requiresFreshBrowser || mode !== 'lost' || busy) return;
    const password = String(new FormData(event.currentTarget).get('accountPassword') ?? '');
    event.currentTarget.reset();
    void run(async () => {
      const check = () => {
        if (auth.currentUser !== user) throw new RecoveryGuidance('ログインが変わりました。設定を開き直してください。');
      };
      check();
      setStep('本人確認をしています');
      try {
        if (google) await reauthenticateWithPopup(user, googleProvider);
        else if (user.email && password && user.providerData.some(p=>p.providerId==='password')) {
          await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
        } else throw new Error();
      } catch (error) {
        if (google && ['auth/popup-blocked','auth/network-request-failed'].includes((error as {code?:string})?.code ?? '')) recordDiagnostic('console','popup-failed');
        throw new RecoveryGuidance(google ? '本人確認が完了していません。今と同じGoogleアカウントを選んでください。' : '本人確認ができませんでした。ログイン用のパスワードを確認してください。');
      }
      check();
      setStep('このブラウザーでチャットを準備しています');
      try {
        let vault = await store.read(user.uid);
        if (!vault) {
          const candidate = await createGeneratedDeviceVault(namespace,user.uid);
          check();
          await store.add({...candidate,firstRegistrationPending:true});
          vault = await store.read(user.uid);
          if (vault?.publicKeys.deviceId !== candidate.publicKeys.deviceId) throw new Error();
        }
        if (!vault?.firstRegistrationPending || !vault.localUnlock || vault.registered || state.devices[vault.publicKeys.deviceId]
          || vault.publicKeys.accountSigningPublicKey === state.accountPublicKey) throw new Error();
        const secret = await openGeneratedDeviceSecret(namespace,vault);
        const {deviceSigningKey} = await unlockDeviceVault(vault,secret);
        const bundle = await stageOlm(vault,secret,state.revision+1,deviceSigningKey);
        const action = await signAction(user.uid,vault.publicKeys.deviceId,state.revision,'restart',
          {device:vault.publicKeys,bundle,previousKey:state.accountPublicKey},deviceSigningKey);
        check();
        setStep('新しい端末に切り替えています');
        await completeRegistration(action,vault);
        setCompleted(true);
      } catch {
        throw new RecoveryGuidance('切り替えを確認できませんでした。設定を開き直してください。「この端末でチャットできます」と出たら完了です。以前の端末について聞かれた場合だけ、もう一度お試しください。');
      }
    }, '準備ができました。次回からはこのブラウザーで鍵を入力せずに使えます。');
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const pass = String(data.get('devicePass') ?? '');
    const newPass = needsNewDevicePass ? pass : undefined;
    const accountPassword = String(data.get('accountPassword') ?? '');
    const recoveryPass = String(data.get('recoveryPass') ?? '');
    const confirmation = String(data.get('confirmRecovery') ?? '');
    const rawSecret = mode === 'restore' ? restoreSecret.current : String(data.get('secret') ?? '');
    const secret = method === 'code' ? rawSecret.trim() : rawSecret;
    const enteredCode = String(data.get('pairCode') ?? '');
    if ((mode === 'join' || mode === 'approve') && (!scanned.trim() || scanned.length > pairingFileLimit)) {
      setFault(true);
      setNotice('もう一方の端末で作ったファイルを選ぶか、内容を貼り付けてください。');
      return;
    }
    if ((mode === 'backup' || mode === 'restore') && recoveryPass !== confirmation) {
      setFault(true);
      setNotice('新しい復旧用パスフレーズと確認欄が一致していません。');
      form.querySelector<HTMLInputElement>('[name=confirmRecovery]')?.focus();
      return;
    }
    if (mode==='restore' || extending) {
      if (method==='code' && !/^COVO1\.[A-Za-z0-9_-]{43}$/.test(secret)) {
        setFault(true); setNotice('回復コードは COVO1. で始まる49文字です。途中で切れていないか確認し、全文を貼り付けてください。'); return;
      }
      if (!extending) {
        const length=Array.from(recoveryPass.normalize('NFC').trim()).length;
      if(length<16 || length>256) {
        setFault(true); setNotice('新しい復旧用パスフレーズは、前後の空白を除いて16〜256文字で設定してください。'); return;
      }
      if (recoveryPass===secret || recoveryPass===pass) {
        setFault(true);setNotice('新しい復旧用パスフレーズは、以前の入力と違うものにしてください。');return;
      }
      }
      setStep('1 / 3　バックアップを確認しています');
    } else form.reset();
    void run(async () => {
      if (extending) {
        if(auth.currentUser!==user) throw new Error();
        setStep('1 / 3　本人確認をしています');
        if(google) await reauthenticateWithPopup(user,googleProvider);
        else if(user.email && accountPassword) await reauthenticateWithCredential(user,EmailAuthProvider.credential(user.email,accountPassword));
        else throw new Error();
        if(auth.currentUser!==user) throw new Error();
      }
      const approvedDevice = mode === 'backup' || mode === 'approve' ? local : undefined;
      const deviceSecret = approvedDevice ? await confirmDeviceSecret(approvedDevice, pass, accountPassword) : pass;
      const latest = await client.read().catch(error=>{
        if(mode==='restore') throw new RecoveryGuidance('バックアップの確認に失敗しました。接続を確認してからもう一度お試しください。');
        throw error;
      });
      if((mode==='extend' || mode==='join') && Object.values(latest.devices).filter(d=>!d.revoked).length>=2) {
        setState(latest);
        setMode('choose');
        setDisplay(null);
        pending.current=null;
        throw new RecoveryGuidance('すでに2台登録されています。回復情報がある場合は、使わなくなった端末を引き継げます。');
      }
      const alreadyRegistered = (id: string) => Boolean(latest.devices[id]);
      const previous = local && latest.devices[local.publicKeys.deviceId];
      const revokedKeys = previous?.revoked ? previous.keys : undefined;
      if (replacing && (!target || !Object.hasOwn(latest.devices, target) || latest.devices[target].revoked)) {
        setState(latest);
        selectMode('choose');
        throw new RecoveryGuidance('選んだ端末の登録が変わりました。引き継ぐ端末をもう一度選んでください。');
      }
      if (mode === 'join') {
        if (!pending.current) throw new Error('Pairing not started');
        const approval: PairApproval = JSON.parse(scanned);
        await registerPairing(approval, latest, newPass);
        return;
      }
      if (mode === 'restore' || extending) {
        if (!latest.backup) throw new RecoveryGuidance('バックアップが見つかりません。ログインしたアカウントを確認してください。');
        if (!extending && (!recoveryPass || recoveryPass !== confirmation || recoveryPass === pass ||
          (method === 'passphrase' && recoveryPass === secret))) throw new Error('A new recovery passphrase is required');
        const saved = await openRecoveryBackup(user.uid, latest.accountPublicKey, latest.backup, method, secret)
          .catch(()=>{ throw new RecoveryGuidance(method==='code' ? 'このバックアップを開けませんでした。現在のアカウントで最後に発行された回復コードを確認してください。復旧方法を「復旧用パスフレーズ」に変えて試すこともできます。' : 'バックアップを開けませんでした。以前の復旧用パスフレーズを確認するか、最新の回復コードを使ってください。'); });
        setStep('2 / 3　このブラウザーに鍵を保存しています');
        const { vault, secret: unlockSecret, keys } = await stageDeviceVault(namespace, user.uid, store, saved.material, newPass, alreadyRegistered, revokedKeys);
        setLocal(vault);
        if (extending) {
          const id = vault.publicKeys.deviceId;
          const backupId = latest.backup.id;
          const claim = await signAction(user.uid,id,latest.revision,'claim-backup',backupId,keys.deviceSigningKey);
          const bundle = replacing && latest.activeDeviceId === target
            ? await stageOlm(vault, unlockSecret, latest.revision + 1, keys.deviceSigningKey) : undefined;
          const command = await signAction(user.uid, id, latest.revision, replacing ? 'replace-with-backup' : 'add-with-backup',
            { device: vault.publicKeys, backupId, claim, ...(replacing && { target }), ...(bundle && { bundle }) }, saved.proof);
          setStep(replacing ? '3 / 3　選んだ端末を引き継いでいます' : '3 / 3　この端末を追加しています');
          await completeRegistration(command,vault,undefined,newPass);
          form.reset();
          setCompleted(true);
          return;
        }
        const nextBackup = await createRecoveryBackup(user.uid, saved.material, recoveryPass);
        // Authenticate the new backup locally before replacing the prior generation.
        await openRecoveryBackup(user.uid, latest.accountPublicKey, nextBackup.backup, 'code', nextBackup.recoveryCode);
        const bundle = await stageOlm(vault, unlockSecret, latest.revision + 1, keys.deviceSigningKey);
        if (vault.localUnlock) await replacementCodeStore(vault, nextBackup.backup.id).save(nextBackup.recoveryCode);
        const command = await signAction(user.uid, vault.publicKeys.deviceId, latest.revision, 'recover',
          { device: vault.publicKeys, bundle, backupId: latest.backup.id, replacementBackup: nextBackup.backup }, saved.proof);
        setStep('3 / 3　この端末への切り替えを確認しています');
        await completeRegistration(command, vault, nextBackup.backup.id, newPass);
        restoreSecret.current='';
        form.reset();
        if (vault.localUnlock) setStoredCodeId(nextBackup.backup.id);
        setRecoveryCode(nextBackup.recoveryCode);
        return;
      }
      if (!local || latest.devices[local.publicKeys.deviceId]?.revoked !== false) throw new Error('Approved device required');
      const id = local.publicKeys.deviceId;
      const keys = await unlockDeviceVault(local, deviceSecret);
      const material = await exportAccountMaterial(local, deviceSecret);
      if (mode === 'approve') {
        void import('../services/prepareLinked').then(({prepareLinked})=>
          prepareLinked(namespace,user,local.publicKeys,deviceSecret,keys.deviceSigningKey,latest.revision)).catch(()=>undefined);
        const request: PairRequest = JSON.parse(scanned);
        setDisplay(pairingDisplay(await approvePairing(request, user.uid, id, latest.revision, keys.deviceSigningKey, material, enteredCode)));
        setScanned('');
        return;
      }
      if (recoveryPass !== confirmation || recoveryPass === deviceSecret) throw new Error('Separate recovery passphrase required');
      const result = await createRecoveryBackup(user.uid, material, recoveryPass);
      await openRecoveryBackup(user.uid, latest.accountPublicKey, result.backup, 'passphrase', recoveryPass);
      await openRecoveryBackup(user.uid, latest.accountPublicKey, result.backup, 'code', result.recoveryCode);
      const command = await signAction(user.uid, id, latest.revision, 'backup', result.backup, keys.deviceSigningKey);
      // A lost response can follow a committed rotation. Never display the previous code as current.
      setRecoveryCode('');
      setStoredCodeId(undefined);
      let confirmed: DeviceLifecycle;
      try { confirmed = await client.execute(command); }
      catch {
        const refreshed = await client.read().catch(() => null);
        if (!refreshed) throw new BackupUnconfirmed();
        confirmed = refreshed;
      }
      if (auth.currentUser !== user) throw new Error('Account changed');
      setState(confirmed);
      if (confirmed.backup?.id !== result.backup.id || confirmed.devices[id]?.revoked !== false) {
        throw new Error('Backup not confirmed');
      }
      if (storedCodeId) void replacementCodeStore(local, storedCodeId).remove().catch(() => undefined);
      void import('../services/prepareLinked').then(({prepareLinked})=>
        prepareLinked(namespace,user,local.publicKeys,deviceSecret,keys.deviceSigningKey,confirmed.revision)).catch(()=>undefined);
      setMode('choose'); setRecoveryCode(result.recoveryCode);
    }, mode === 'approve' ? '承認ファイルを新しい端末に渡してください。'
      : extending || mode === 'join' ? '新しい端末を登録しました。以前の端末も使えます。会話上部の「履歴を引き継ぐ」から、保存した暗号化ファイルを開くか、別の端末から履歴を移せます。'
      : mode === 'restore' ? '復旧が完了しました。以前の端末とコードは失効しました。過去の履歴は復元されません。新しい回復コードを保存してください。通知は設定から再登録できます。'
      : 'バックアップを保存しました。表示された回復コードを安全な場所に保管してください。');
  }

  function manage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const pass = String(data.get('passphrase') ?? '');
    const accountPassword = String(data.get('accountPassword') ?? '');
    const confirmation = String(data.get('confirmation') ?? '');
    const operation = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    if (operation !== 'activate' && operation !== 'revoke') return;
    if (operation === 'activate' && target) return;
    if (operation === 'revoke' && (!target || confirmation !== '失効')) {
      setFault(true);
      setNotice('対象の端末を選択し、確認欄に「失効」と入力してください。');
      return;
    }
    void run(async () => {
      if (!local) throw new Error('Device confirmation required');
      const deviceSecret = await confirmDeviceSecret(local, pass, accountPassword);
      const latest = await client.read();
      const { deviceSigningKey } = await unlockDeviceVault(local, deviceSecret);
      const payload = operation === 'activate'
        ? await stageOlm(local, deviceSecret, latest.revision + 1, deviceSigningKey)
        : { target, ...(target === latest.activeDeviceId && {
          bundle: await stageOlm(local, deviceSecret, latest.revision + 1, deviceSigningKey),
        }) };
      setState(await client.execute(await signAction(user.uid, local.publicKeys.deviceId, latest.revision, operation, payload, deviceSigningKey)));
      setTarget('');
      if (operation === 'activate' || latest.activeDeviceId === target) announceDeviceEnrollment(true);
    }, operation === 'activate' ? 'メイン端末を変更しました。' : '選択した端末を失効しました。');
    event.currentTarget.reset();
  }

  function acknowledgeRecoveryCode() {
    if (!local || !storedCodeId) return;
    void run(async () => {
      await replacementCodeStore(local, storedCodeId).remove();
      setStoredCodeId(undefined);
      setRecoveryCode('');
      setCompleted(true);
      if(login) announceDeviceEnrollment(true);
    }, '新しい回復コードの保存を確認しました。');
  }

  function revealRecoveryCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!local?.localUnlock || !storedCodeId) return;
    const password = String(new FormData(event.currentTarget).get('accountPassword') ?? '');
    event.currentTarget.reset();
    void run(async () => {
      await confirmDeviceSecret(local, '', password);
      const latest = await client.read();
      if (latest.backup?.id !== storedCodeId || latest.activeDeviceId !== local.publicKeys.deviceId
        || latest.devices[local.publicKeys.deviceId]?.revoked !== false) {
        setState(latest);
        throw new Error('Replacement recovery code is no longer current');
      }
      const code = await replacementCodeStore(local, storedCodeId).read();
      if (!code || auth.currentUser !== user) throw new Error('Recovery code unavailable');
      setRecoveryCode(code);
    });
  }

  async function copyRecoveryCode() {
    const field = codeField.current;
    if (!field) return;
    setClipboardNotice('');
    try {
      await navigator.clipboard.writeText(recoveryCode);
      if (codeField.current === field) setClipboardNotice('回復コードをコピーしました。');
    } catch {
      if (codeField.current !== field) return;
      field.focus({ preventScroll: true });
      field.select();
      setClipboardNotice('コピーできませんでした。選択した回復コードを長押ししてコピーしてください。');
    }
  }

  useEffect(() => { setClipboardNotice(''); }, [recoveryCode]);

  async function registerPairing(approval: PairApproval, latest: DeviceLifecycle, newPass?: string) {
    const pair = pending.current;
    if (!pair) throw new RecoveryGuidance('新しい端末で確認コードを作り直してください。');
    const material = await finishPairing(pair, approval, latest);
    const previous = local && latest.devices[local.publicKeys.deviceId];
    const { vault, keys } = await stageDeviceVault(namespace, user.uid, store, material, newPass,
      id => Boolean(latest.devices[id]), previous?.revoked ? previous.keys : undefined);
    setLocal(vault);
    const id = vault.publicKeys.deviceId;
    const claim = await signAction(user.uid, id, latest.revision, mode === 'join-code' ? 'pair-device-relay' : 'pair-device',
      pair.request.id, pair.claimSigner, pair.request.expires);
    const command = await signAction(user.uid, id, latest.revision, 'add',
      { device: vault.publicKeys, grant: approval.grant, claim }, keys.deviceSigningKey);
    await completeRegistration(command, vault, undefined, newPass);
  }

  function startCode(retry = false) {
    if (!retry) selectMode('join-code');
    void run(async () => {
      const existing = retry ? pending.current : undefined;
      const pair = existing && existing.request.expires > Date.now() ? existing : await newPairRequest(user.uid);
      pending.current = pair;
      await client.pair('start', pair.request).catch(() => {
        throw new RecoveryGuidance('確認コードを発行できません。接続を確認してください。別の端末でコードを作成済みの場合は、そのコードの5分間の期限が切れてから再試行できます。');
      });
      setRelayCode(await pairingCode(pair.request));
      setRelayReady(true);
    });
  }

  function checkApproval() {
    void run(async () => {
      const pair = pending.current;
      if (!pair || pair.request.expires <= Date.now()) {
        setRelayReady(false);
        throw new RecoveryGuidance('コードの有効期限が切れました。新しいコードを発行してください。');
      }
      const result = await client.pair('finish', pair.request.id);
      if (!result.approval || !result.state) {
        setNotice('まだ承認されていません。以前の端末で承認を済ませてから、もう一度押してください。');
        return;
      }
      await registerPairing(result.approval, result.state);
      setNotice('この端末を登録しました。');
    });
  }

  function approveCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (!relayRequest) {
      const code = String(fields.get('code') ?? '').replace(/[\s-]/g, '').toUpperCase();
      if (!/^[0-9A-F]{12}$/.test(code)) {
        setFault(true);
        setNotice('新しい端末に表示された12文字のコードを入力してください。');
        return;
      }
      void run(async () => {
        const { request } = await client.pair('lookup', code).catch(() => {
          throw new RecoveryGuidance('コードを確認できません。同じアカウントでログインし、新しい端末に出ているコードを確認してください。');
        });
        if (!request) throw new Error('Missing pairing request');
        validatePairRequest(request, user.uid);
        if (await pairingCode(request) !== code) throw new RecoveryGuidance('コードが一致しません。新しい端末の画面を確認してください。');
        setRelayCode(code);
        setRelayRequest(request);
      });
      return;
    }
    const request = relayRequest;
    const passphrase = String(fields.get('devicePass') ?? '');
    const password = String(fields.get('accountPassword') ?? '');
    void run(async () => {
      if (!approved || !local || !state) throw new Error('Approved device required');
      const secret = await confirmDeviceSecret(local, passphrase, password);
      const keys = await unlockDeviceVault(local, secret);
      const material = await exportAccountMaterial(local, secret);
      const approval = await approvePairing(request, user.uid, local.publicKeys.deviceId, state.revision,
        keys.deviceSigningKey, material, relayCode);
      await client.pair('approve', approval);
      setRelayReady(true);
      setCompleted(true);
    }, '承認しました。新しい端末で「承認を確認する」を押してください。');
  }

  function startPairing() {
    selectMode('join');
    void run(async () => {
      const pair = await newPairRequest(user.uid);
      const picture = pairingDisplay(pair.request, await pairingCode(pair.request));
      pending.current = pair;
      setDisplay(picture);
    });
  }

  function selectMode(next: Mode) {
    setPairingInputName('');
    setRelayCode(''); setRelayReady(false); setRelayRequest(undefined); setTargetSelected(false);
    setRestoreDetails(false); restoreSecret.current='';
    setMode(next); setTarget(''); setDisplay(null); setScanned(''); setNotice(''); pending.current = null;
    setCompleted(false); setManualNewDevice(false); setMethod('code'); setFault(false);
  }
  const activeHere = approved && local?.publicKeys.deviceId === state?.activeDeviceId;
  const primary = 'covo-primary min-h-11 w-full sm:w-auto';
  return (
    <section className="covo-section covo-view space-y-4" aria-labelledby="lifecycle-title">
      <h3 id="lifecycle-title" className="text-lg font-semibold">{!state ? 'チャットの準備' : mode === 'approve-code' ? '新しい端末を承認' : mode === 'join-code' ? 'この端末を追加' : approved ? activeHere ? 'この端末でチャットできます' : 'この端末は登録済みです' :
        replacing ? '使わなくなった端末を引き継ぐ' : extending ? '以前の端末を残して追加' : mode === 'lost' ? 'この端末で新しく始める' : mode === 'restore' ? 'バックアップから再開' : mode === 'join' ? '以前の端末で確認' : '以前の端末でCovoを開けますか？'}</h3>
      {notice && !state && <p role={fault ? 'alert' : 'status'} className="text-sm">{notice}</p>}
      {!state && notice && <button type="button" className={button} onClick={() => { setNotice(''); setRetry((value) => value + 1); }}>端末管理を再読み込み</button>}
      {!state && !notice && <p role="status" className="text-sm">この端末を確認しています…</p>}
      {state && (
        <>
          {!approved && !requiresFreshBrowser && mode === 'choose' && <div className="covo-view space-y-4 text-sm leading-relaxed">
            {full ? <>
              <p>端末が2台登録されています。アプリを入れ直した場合は、以前の登録を1台分引き継げます。</p>
              {state.backup
                ? <button className={primary} disabled={busy} onClick={()=>selectMode('replace')}>使わなくなった端末を引き継ぐ</button>
                : <p>回復情報がまだありません。今もCovoを開ける端末で回復コードを作るか、使わない端末を解除してください。</p>}
            </> : <>
              <p>この端末を追加すると、次回からそのまま使えます。以前の端末も引き続き使えます。</p>
              {state.backup && <button className="covo-primary min-h-12 w-full" onClick={()=>selectMode('extend')}>回復コード・パスフレーズで追加</button>}
              <button className={primary+' w-full'} onClick={()=>startCode()}>以前の端末で開ける</button>
              {state.backup && revocable.length === 1 && <button type="button" className={button+' min-h-11 w-full'} onClick={()=>selectMode('replace')}>使わなくなった端末を引き継ぐ</button>}
            </>}
            <details className="border-t border-[var(--dc-border-subtle)] pt-3 space-y-2">
              <summary className="cursor-pointer font-medium">以前の端末がどれも使えない</summary>
              <p className="text-xs text-[var(--dc-text-secondary)]">以前の登録をすべて無効にします。</p>
              {(!revokedHere || state.backup)
                ? <button type="button" className={button+' min-h-11 w-full'} onClick={()=>selectMode(state.backup ? 'restore' : 'lost')}>すべての端末を使えなくなった</button>
                : <p>回復情報もない場合、このブラウザーのデータを保持したまま、別のブラウザープロフィールで同じアカウントにログインすると新しく始められます。</p>}
            </details>
          </div>}
          {!approved && requiresFreshBrowser && <p>このブラウザーには以前の登録情報が残っています。別のブラウザーで同じアカウントにログインしてください。</p>}
          {mode === 'lost' && !requiresFreshBrowser && state.backup === null && <div className="covo-view space-y-4 text-sm leading-relaxed">
            <p>このアカウントにはバックアップがありません。本人確認をすると、今のアカウントのまま新しいチャットを始められます。</p>
            <div className="rounded-xl bg-[var(--dc-bg-input)] p-4">
              <p className="text-[var(--dc-text-secondary)]">ログイン中のアカウント</p>
              <strong className="break-all select-text">{user.email || user.displayName || 'マイアカウントで確認できます'}</strong>
              {onSwitchAccount && <button type="button" disabled={busy} className="block min-h-11 text-[var(--dc-text-link)]" onClick={onSwitchAccount}>別のアカウントに切り替える</button>}
            </div>
            <ul className="space-y-2 list-disc pl-5">
              <li>フレンドや参加中のサーバーはそのままです。</li>
              <li><strong>過去の暗号化されたメッセージはこの端末では読めません。</strong></li>
              <li>以前の端末はすべて送受信できなくなります。この操作は元に戻せません。</li>
            </ul>
            <form className="grid gap-3" onSubmit={restart} aria-busy={busy}>
              {(!google || both) && confirmationField()}
              <button type="submit" className={primary} disabled={busy}>{busy ? '処理中…' : google ? 'Googleで本人確認して新しく始める' : '本人確認して新しく始める'}</button>
            </form>
          </div>}
          {mode !== 'choose' && !recoveryCode && <button className={button+' min-h-11'} type="button" disabled={busy} onClick={()=>{if(replacing && targetSelected)setTargetSelected(false);else if(mode==='restore' && restoreDetails)setRestoreDetails(false);else selectMode('choose');}}>戻る</button>}
          {login && approved && !busy && !recoveryCode && !pendingStoredCode && <button className={primary} onClick={()=>{onAdded?.(state);announceDeviceEnrollment(true);}}>チャットを開く</button>}
          {completed && notice && <p role="status" className="rounded-xl bg-[var(--dc-bg-input)] p-4 text-sm">{notice} 設定を閉じてチャットに戻れます。</p>}
          {approved && mode === 'choose' && !pendingStoredCode && !recoveryCode && <div className="space-y-3 text-sm">
            <p>{state.backup ? 'バックアップは保存済みです。' : 'スマホの紛失やアプリの削除に備えて、回復コードを作っておきましょう。'}</p>
            <div className="flex flex-wrap gap-2">
              <button className={state.backup ? button+' min-h-11' : primary} disabled={busy} onClick={()=>selectMode('backup')}>{state.backup ? '回復コードを作り直す' : '回復コードを作る'}</button>
              <button className={button+' min-h-11'} disabled={busy} onClick={()=>selectMode('approve-code')}>端末を承認</button>
            </div>
          </div>}
          {mode === 'join-code' && <div className="covo-device-step grid gap-4" key={relayReady?'code':'preparing'}>
            {relayReady ? <>
              <p className="text-sm">以前の端末で「設定 → セキュリティセンター → 端末を承認」を開き、このコードを入力してください。有効期限は5分です。</p>
              <output aria-label="端末確認コード" className="select-all rounded-xl bg-[var(--dc-bg-input)] p-4 text-center font-mono text-lg tracking-wider sm:text-2xl">
                {relayCode.match(/.{1,4}/g)?.join(' ')}
              </output>
              <button type="button" className={primary} disabled={busy} onClick={checkApproval}>承認を確認する</button>
            </> : <>
              <p className="text-sm">{busy ? '確認コードを準備しています…' : '確認コードを発行すると、以前の端末から承認できます。'}</p>
              {!busy && <button type="button" className={primary} onClick={()=>startCode(true)}>確認コードを発行する</button>}
            </>}
            <button type="button" className={button} disabled={busy} onClick={startPairing}>ファイル・QRで進む</button>
          </div>}
          {mode === 'approve-code' && !relayReady && <form key={relayRequest?'verify':'code'} onSubmit={approveCode} className="covo-device-step grid gap-3" aria-busy={busy}>
            {relayRequest ? <>
              <p className="font-semibold">新しい端末を登録しますか？</p>
              <p className="text-sm">自分で操作している端末だけを承認してください。</p>
              {browserManaged ? confirmationField() : <label className="text-sm">現在の端末用パスフレーズ
                <input name="devicePass" type="password" className={field} required minLength={16} maxLength={512} disabled={busy} />
              </label>}
              <button className={primary} disabled={busy}>この端末を承認する</button>
              <button type="button" className={button} disabled={busy} onClick={()=>{setRelayRequest(undefined);setFault(false);setNotice('');}}>別のコードを入力</button>
            </> : <>
              <p className="text-sm">新しい端末に表示されたコードを入力してください。</p>
              <label className="text-sm">端末確認コード<input name="code" className={field} required maxLength={16} autoComplete="off" autoCapitalize="characters" spellCheck={false} disabled={busy} /></label>
              <button className={primary} disabled={busy}>コードを確認する</button>
              <button type="button" className={button} disabled={busy} onClick={()=>selectMode('approve')}>ファイル・QRで進む</button>
            </>}
          </form>}
          {mode === 'restore' && !restoreDetails && <form className="covo-device-step grid gap-3" onSubmit={event=>{
            event.preventDefault();
            restoreSecret.current=String(new FormData(event.currentTarget).get('restoreSecret') ?? '');
            setFault(false); setNotice(''); setRestoreDetails(true);
          }}>
            <p className="text-sm font-semibold">1 / 2　保存した回復情報を入力</p>
            <p className="text-sm">手続きが完了すると、以前の端末はすべて無効になります。</p>
            <label className="text-sm">復旧方法<select className={field} value={method} onChange={event=>setMethod(event.target.value==='code'?'code':'passphrase')}>
              <option value="code">回復コード</option><option value="passphrase">復旧用パスフレーズ</option>
            </select></label>
            <label className="text-sm">{method==='code'?'回復コード':'以前の復旧用パスフレーズ'}
              <input key={method} name="restoreSecret" type="password" className={field} required maxLength={512} />
            </label>
            <button className={primary}>次へ</button>
          </form>}
          {replacing && !targetSelected && <div className="covo-device-step grid gap-4">
            <fieldset className="grid gap-2 text-sm">
              <legend className="mb-2 font-semibold">1 / 2　使わなくなった端末を選ぶ</legend>
              {revocable.map(([id]) => <label key={id} className="flex min-h-11 items-center gap-3 rounded-lg border border-[var(--dc-border-subtle)] px-3">
                <input type="radio" name="replaceTarget" checked={target === id} onChange={()=>setTarget(id)} />
                <span>{id === state.activeDeviceId ? 'メイン登録' : '追加登録'} <code className="break-all text-xs">{id}</code></span>
              </label>)}
            </fieldset>
            <p className="text-xs text-[var(--dc-text-secondary)]">選んだ登録だけが無効になります。今も使える端末では、セキュリティセンターで登録IDを確認できます。</p>
            <button type="button" className={primary} disabled={!target || busy} onClick={()=>setTargetSelected(true)}>次へ</button>
          </div>}
          {mode === 'backup' && <p className="text-sm">復旧用の合言葉を16文字以上で決め、同じものを2回入力します。{state.backup && '保存すると以前の回復コードは使えなくなります。'}</p>}
          {mode === 'approve' && !display && <p className="text-sm">自分の新しい端末で作った依頼ファイルを選び、そちらの画面に表示された照合コードを入力してください。</p>}
          {mode === 'join' && !requiresFreshBrowser && <p className="text-sm leading-relaxed">{display ? '依頼ファイルを以前の端末に渡します。以前の端末で「設定」→「セキュリティセンター」→「端末を承認」を開き、照合コードを入力してください。できた承認ファイルは、この画面で開きます。' : '端末の追加を準備しています…'}</p>}
          {mode === 'join' && !requiresFreshBrowser && !pending.current && !busy && <button type="button" className={button} onClick={startPairing}>依頼ファイルを作り直す</button>}
          {display && <div className="space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3">
            {display.code && <p className="text-sm font-semibold select-text">照合コード <span className="font-mono tracking-wide">{display.code}</span></p>}
            <div className="flex flex-wrap gap-2">
              {shareable && <button type="button" className={primary} onClick={()=>void sharePairing(display)}>ファイルを共有</button>}
              {pairingUrl && <a className={shareable ? button+' inline-flex items-center' : primary+' inline-flex items-center justify-center'} href={pairingUrl} download={display.file.name}
                onClick={event=>{if(display.expires<=Date.now()){event.preventDefault();setPairingNotice('有効期限が切れました。新しい端末でやり直してください。');}}}>{mode === 'join' ? '依頼ファイルを保存' : '承認ファイルを保存'}</a>}
              <button type="button" className={button} onClick={()=>void sharePairing(display,true)}>内容をコピー</button>
            </div>
            <p className="text-xs text-[var(--dc-text-secondary)]">依頼を作ってから5分間有効です。ファイルは自分の端末間で共有してください。</p>
            {pairingNotice && <p role="status" className="text-sm">{pairingNotice}</p>}
            <details><summary className="cursor-pointer text-sm">QRコード・テキストで渡す</summary>
              <button type="button" className={button+' my-2'} onClick={()=>void import('qrcode').then(async QRCode=>{
                setPairingQr({value:display.value,image:await QRCode.toDataURL(display.value,{margin:4,width:640,errorCorrectionLevel:'M'})});
              }).catch(()=>setPairingNotice('QRコードを作れませんでした。ファイルで渡してください。'))}>QRコードを表示</button>
              {pairingQr?.value === display.value && <img className="mx-auto h-auto max-w-full rounded-xl" src={pairingQr.image} width="320" height="320"
                alt={mode === 'join' ? '端末追加の QR コード' : '端末承認の QR コード'} />}
              <textarea aria-label="確認データ" className={field} readOnly value={display.value} />
            </details>
            {mode === 'join' && <button type="button" disabled={busy} className={button} onClick={startPairing}>期限切れの場合は作り直す</button>}
          </div>}
          {((!requiresFreshBrowser && ((extending && (!replacing || targetSelected)) || (mode === 'restore' && restoreDetails) || (mode === 'join' && pending.current))) || (approved && (mode === 'backup' || (mode === 'approve' && !display)))) && (
            <form key={mode} onSubmit={submit} className="covo-device-step grid gap-2" aria-busy={busy}><fieldset className="grid min-w-0 gap-3" disabled={busy}>
              {(mode === 'join' || mode === 'approve') && <>
                <label className="grid gap-1 text-sm">{mode === 'join' ? '承認ファイルを選ぶ' : '依頼ファイルを選ぶ'}
                  <input type="file" accept=".txt,text/plain" className={field} onChange={event=>{
                    const input=event.currentTarget;
                    const file=input.files?.[0];
                    input.value='';
                    if(file)void loadPairingFile(file,false);
                  }} />
                </label>
                {pairingInputName && <p role="status" className="break-all text-sm">読み込み済み　{pairingInputName}</p>}
                <details><summary className="cursor-pointer text-sm">テキスト・QR画像から開く</summary>
                  <label className="mt-2 block text-sm">内容を貼り付け<textarea aria-label="確認データを貼り付け" className={field} maxLength={pairingFileLimit} value={scanned}
                    onChange={event=>{setScanned(event.target.value);setPairingInputName('');}} /></label>
                  <label className="block text-sm">QR画像を選ぶ<input type="file" accept="image/png,image/jpeg,image/webp" className={field}
                    onChange={event=>{
                      const input=event.currentTarget;
                      const file=input.files?.[0];
                      input.value='';
                      if(file)void loadPairingFile(file,true);
                    }} /></label>
                </details>
              </>}
              {mode === 'approve' && <label className="text-sm">新しい端末に表示された照合コード<input autoCapitalize="characters" autoComplete="off" spellCheck={false} name="pairCode" className={field} required maxLength={12} /></label>}
              {(extending || mode === 'restore') && <>
                {replacing && <p className="text-sm font-semibold">2 / 2　本人確認と回復情報の入力</p>}
                {extending ? <>{confirmationField()}
                <label className="text-sm">復旧方法<select className={field} value={method} onChange={(event) => setMethod(event.target.value === 'code' ? 'code' : 'passphrase')}>
                  <option value="code">回復コード</option><option value="passphrase">復旧用パスフレーズ</option>
                </select></label>
                <label className="text-sm">{method === 'code' ? '回復コード' : '以前の復旧用パスフレーズ'}<input key={method} name="secret" type="password" className={field} required maxLength={512} /></label>
                </> : <p className="text-sm">2 / 2　次回用の復旧用パスフレーズを16文字以上で設定してください。完了すると以前の回復コードは無効になります。</p>}
              </>}
              {newDeviceFlow && (!local || revokedHere) && <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={manualNewDevice} disabled={busy} onChange={(event) => setManualNewDevice(event.currentTarget.checked)} />
                この端末用のパスフレーズを自分で設定する
              </label>}
              {newDeviceFlow && !needsNewDevicePass && <p className="text-sm text-[var(--dc-text-secondary)]">
                このブラウザーに鍵を保存します。次回から鍵の入力は不要です。
              </p>}
              {browserManaged && !newDeviceFlow ? confirmationField() : (!newDeviceFlow || needsNewDevicePass) && <label className="text-sm">{newDeviceFlow ? 'この端末の新しいパスフレーズ' : '現在の端末用パスフレーズ'}
                <input name="devicePass" type="password" className={field} required minLength={16} maxLength={512} />
              </label>}
              {(mode === 'restore' || mode === 'backup') && <>
                <label className="text-sm">新しい復旧用パスフレーズ<input name="recoveryPass" type="password" className={field} required minLength={16} maxLength={512} /></label>
                <label className="text-sm">新しい復旧用パスフレーズ（確認）<input name="confirmRecovery" type="password" className={field} required maxLength={512} /></label>
              </>}
              <button className="covo-primary min-h-11" disabled={busy}>{replacing ? '本人確認して引き継ぐ' : extending ? '本人確認して追加' : mode === 'restore' ? '鍵を復旧して以前の端末を失効'
                : mode === 'join' ? '承認を使って登録' : mode === 'approve' ? '承認ファイルを作る' : '暗号化バックアップを保存'}</button></fieldset>
            </form>
          )}
          <div ref={resultRef} className="empty:hidden scroll-my-6">
            {step && <div role="status" className="covo-loading rounded-xl bg-[var(--dc-bg-input)] p-4"><span className="covo-spinner" />{step}。この画面を閉じずにお待ちください。</div>}
            {notice && (!completed || fault) && <div role={fault?'alert':'status'} className={'rounded-xl border p-4 space-y-2 text-sm '+(fault?'border-red-400/50 bg-red-400/10':'border-[var(--dc-border-strong)] bg-[var(--dc-bg-input)]')}>
              <p>{notice}</p>

            </div>}
            {recoveryCode && <p className="mt-3 text-sm font-semibold">次に、下のコードをコピーしてパスワード管理アプリなどに保存してください。コードは人に見せないでください。</p>}
          </div>
          {!recoveryCode && pendingStoredCode && <form className="grid gap-2" onSubmit={revealRecoveryCode}>
            <p className="text-sm">復旧は完了しました。まだ保存を確認していない回復コードがあります。</p>
            {confirmationField()}
            <button type="submit" className={button + ' justify-self-start'} disabled={busy}>本人確認して回復コードを表示</button>
          </form>}
          {recoveryCode && (!storedCodeId || pendingStoredCode) && <div className="grid gap-2">
            <label className="grid min-w-0 gap-1 text-sm">
              新しい回復コード
              <textarea ref={codeField} className={field + ' min-w-0 resize-none select-text whitespace-pre-wrap font-mono text-base leading-relaxed [overflow-wrap:anywhere] [-webkit-text-size-adjust:100%] [-webkit-touch-callout:default]'}
                aria-label="新しい回復コード" rows={4} wrap="soft" readOnly spellCheck={false} value={recoveryCode} />
            </label>
            <button type="button" className={button + ' min-h-11 justify-self-start'} onClick={() => void copyRecoveryCode()}>
              回復コードをコピー
            </button>
            {clipboardNotice && <p role="status" className="text-sm">{clipboardNotice}</p>}
            {!pendingStoredCode && <button type="button" className={primary} onClick={()=>{ setRecoveryCode(''); setNotice(''); }}>回復コードを保存しました</button>}
            {pendingStoredCode && <button type="button" className={button + ' justify-self-start'} disabled={busy}
              onClick={acknowledgeRecoveryCode}>回復コードを保存しました</button>}
          </div>}
          {approved && mode === 'choose' && <details className="text-sm"><summary className="cursor-pointer py-3">登録した端末を確認</summary>
          <ul className="space-y-1 text-sm">
            {Object.entries(state.devices).map(([id, item]) => <li key={id} className="break-all">
              <span className="font-mono">{id}</span> ・ {item.revoked ? '失効済み' + (item.revokedAt ? '（' + new Date(item.revokedAt).toLocaleDateString('ja-JP') + '）' : '') : id === state.activeDeviceId ? 'メイン端末' : '承認済み'}{id === local?.publicKeys.deviceId && ' ・ この端末'}
            </li>)}
          </ul>
          </details>}
          {approved && mode === 'choose' && (revocable.length > 0 || local?.publicKeys.deviceId !== state.activeDeviceId) && (
            <form onSubmit={manage} className="grid gap-2 border-t border-[var(--dc-border-subtle)] pt-3">
              {local?.publicKeys.deviceId !== state.activeDeviceId && <p className="text-sm">
                登録した2台で同時にチャットできます。メイン端末の変更は任意です。過去の履歴は両方で会話を開き、上部の「履歴を引き継ぐ」から移せます。
              </p>}
              {browserManaged ? confirmationField() : <label className="text-sm">操作確認用の端末パスフレーズ
                <input name="passphrase" type="password" className={field} required minLength={16} maxLength={512} />
              </label>}
              {!target && local?.publicKeys.deviceId !== state.activeDeviceId && <button className={button} value="activate" disabled={busy}>この端末をメインにする</button>}
              {revocable.length > 0 && <label className="text-sm">紛失端末を選択<select disabled={busy} className={field} value={target} onChange={(event) => setTarget(event.target.value)}>
                <option value="">端末を選択</option>
                {revocable
                  .map(([id]) => <option key={id} value={id}>{id}</option>)}
              </select></label>}
              {target && <><label key={target} className="text-sm">確認欄に「失効」と入力<input className={field} name="confirmation" /></label>
                <button className={button} value="revoke" disabled={busy}>紛失端末を失効</button></>}
            </form>
          )}
        </>
      )}
    </section>
  );
}
