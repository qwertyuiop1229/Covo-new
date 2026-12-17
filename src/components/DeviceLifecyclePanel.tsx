import {keepUnlock,prefersPassword} from '../sessionAdmission';
import { recordDiagnostic } from '../security/diagnostics';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FirebaseError } from 'firebase/app';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import QRCode from 'qrcode';
import {imageQr} from '../utils/imageQr';
import { auth, firebaseConfig, googleProvider } from '../firebase';
import { deviceKeysEqual, exportAccountMaterial, unlockDeviceVault, type DeviceVault } from '../crypto/deviceKeys';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import {
  approvePairing, createRecoveryBackup, finishPairing, newPairRequest, openRecoveryBackup, pairingCode, signAction,
  type DeviceLifecycle, type PairApproval, type PairRequest,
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
type Mode = 'extend' | 'choose' | 'lost' | 'backup' | 'restore' | 'join' | 'approve';
type Qr = { image: string; value: string; code?: string };
const replacementCodeStore = (vault: DeviceVault, backupId: string) =>
  rememberedDeviceStore(namespace + '-recovery', vault.uid, vault.publicKeys.deviceId + ':' + backupId);



async function qr(value: object, code?: string): Promise<Qr> {
  const json = JSON.stringify(value);
  return { image: await QRCode.toDataURL(json, { margin: 4, width: 640, errorCorrectionLevel: 'M' }), value: json, code };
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
  const [display, setDisplay] = useState<Qr | null>(null);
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
  const approved = Boolean(currentDevice && !currentDevice.revoked);
  const requiresFreshBrowser = Boolean(local?.registered || currentDevice);
  const revocable = Object.entries(state?.devices ?? {}).filter(([id, item]) => id !== local?.publicKeys.deviceId && !item.revoked);
  const browserManaged = Boolean(local?.localUnlock);
  const extending = mode === 'extend';
  const full = revocable.length >= 2;
  const newDeviceFlow = extending || mode === 'join' || mode === 'restore';
  const needsNewDevicePass = newDeviceFlow && (local ? !local.localUnlock : manualNewDevice);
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
        setNotice('この端末の追加を確認できませんでした。本人確認をやり直してください。登録済みの端末が2台ある場合は、先に使わない端末を解除してください。');
      } else if (mode==='restore' && !requiresFreshBrowser) {
        setNotice('操作を完了できませんでした。設定を閉じてもう一度開き、「この端末でチャットできます」が表示されるか確認してください。表示されない場合はネット接続とブラウザーの保存設定を確認してください。');
      } else {
        setNotice('操作を完了できませんでした。入力内容、登録状態、QR の有効期限、接続を確認してください。');
      }
    }
    finally { setBusy(false); setStep(''); running.current = false; }
  }

  async function qrInput(file?: File) {
    if (!file) return;
    await run(async () => setScanned(await imageQr(file)));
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
    if (mode === 'join' || extending) onAdded?.(remote);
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
    const rawSecret = String(data.get('secret') ?? '');
    const secret = method === 'code' ? rawSecret.trim() : rawSecret;
    const enteredCode = String(data.get('pairCode') ?? '');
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
      if((extending || mode==='join') && Object.values(latest.devices).filter(d=>!d.revoked).length>=2) {
        setState(latest);
        setMode('choose');
        setDisplay(null);
        pending.current=null;
        throw new RecoveryGuidance('すでに2台登録されています。以前の端末はそのまま使えます。');
      }
      const alreadyRegistered = (id: string) => Boolean(latest.devices[id]);
      if (mode === 'join') {
        if (!pending.current) throw new Error('Pairing not started');
        const approval: PairApproval = JSON.parse(scanned);
        const material = await finishPairing(pending.current, approval, latest);
        const { vault, keys } = await stageDeviceVault(namespace, user.uid, store, material, newPass, alreadyRegistered);
        setLocal(vault);
        const id = vault.publicKeys.deviceId;
        const claim = await signAction(user.uid, id, latest.revision, 'pair-device', pending.current.request.id,
          pending.current.claimSigner, pending.current.request.expires);
        const command = await signAction(user.uid, id, latest.revision, 'add',
          { device: vault.publicKeys, grant: approval.grant, claim }, keys.deviceSigningKey);
        await completeRegistration(command, vault, undefined, newPass);
        pending.current = null; setDisplay(null); setScanned('');
        return;
      }
      if (mode === 'restore' || extending) {
        if (!latest.backup) throw new RecoveryGuidance('バックアップが見つかりません。ログインしたアカウントを確認してください。');
        if (!extending && (!recoveryPass || recoveryPass !== confirmation || recoveryPass === pass ||
          (method === 'passphrase' && recoveryPass === secret))) throw new Error('A new recovery passphrase is required');
        const saved = await openRecoveryBackup(user.uid, latest.accountPublicKey, latest.backup, method, secret)
          .catch(()=>{ throw new RecoveryGuidance(method==='code' ? 'このバックアップを開けませんでした。現在のアカウントで最後に発行された回復コードを確認してください。復旧方法を「復旧用パスフレーズ」に変えて試すこともできます。' : 'バックアップを開けませんでした。以前の復旧用パスフレーズを確認するか、最新の回復コードを使ってください。'); });
        setStep('2 / 3　このブラウザーに鍵を保存しています');
        const { vault, secret: unlockSecret, keys } = await stageDeviceVault(namespace, user.uid, store, saved.material, newPass, alreadyRegistered);
        setLocal(vault);
        if (extending) {
          const id = vault.publicKeys.deviceId;
          const backupId = latest.backup.id;
          const claim = await signAction(user.uid,id,latest.revision,'claim-backup',backupId,keys.deviceSigningKey);
          const command = await signAction(user.uid,id,latest.revision,'add-with-backup',
            {device:vault.publicKeys,backupId,claim},saved.proof);
          setStep('3 / 3　この端末を追加しています');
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
        setDisplay(await qr(await approvePairing(request, user.uid, id, latest.revision, keys.deviceSigningKey, material, enteredCode)));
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
    }, mode === 'approve' ? '承認 QR を新しい端末で読み取ってください。'
      : extending || mode === 'join' ? '新しい端末を登録しました。以前の端末も使えます。過去の履歴は会話上部の「履歴を引き継ぐ」から移せます。'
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

  function startPairing() {
    selectMode('join');
    void run(async () => {
      const pair = await newPairRequest(user.uid);
      const picture = await qr(pair.request, await pairingCode(pair.request));
      pending.current = pair;
      setDisplay(picture);
    });
  }

  function selectMode(next: Mode) {
    setMode(next); setDisplay(null); setScanned(''); setNotice(''); pending.current = null;
    setCompleted(false); setManualNewDevice(false); setMethod('code'); setFault(false);
  }
  const activeHere = approved && local?.publicKeys.deviceId === state?.activeDeviceId;
  const primary = 'covo-primary min-h-11 w-full sm:w-auto';
  return (
    <section className="covo-section covo-view space-y-4" aria-labelledby="lifecycle-title">
      <h3 id="lifecycle-title" className="font-bold">{!state ? 'チャットの準備' : approved ? activeHere ? 'この端末でチャットできます' : 'この端末は登録済みです' :
        extending ? '以前の端末を残して追加' : mode === 'lost' ? 'この端末で新しく始める' : mode === 'restore' ? 'バックアップから再開' : mode === 'join' ? '以前の端末で確認' : '以前の端末でCovoを開けますか？'}</h3>
      {notice && !state && <p role={fault ? 'alert' : 'status'} className="text-sm">{notice}</p>}
      {!state && notice && <button type="button" className={button} onClick={() => { setNotice(''); setRetry((value) => value + 1); }}>端末管理を再読み込み</button>}
      {!state && !notice && <p role="status" className="text-sm">この端末を確認しています…</p>}
      {state && (
        <>
          {!approved && !requiresFreshBrowser && mode === 'choose' && <div className="covo-view space-y-4 text-sm leading-relaxed">
            {full ? <p>すでに2台登録されています。登録済みの端末で、使わない端末を解除してください。</p> : <>
              <p>この端末を追加すると、次回からそのまま使えます。以前の端末も引き続き使えます。</p>
              {state.backup && <button className="covo-primary min-h-12 w-full" onClick={()=>selectMode('extend')}>回復コード・パスフレーズで追加</button>}
              <button className={button+' min-h-12 w-full'} onClick={startPairing}>以前の端末で開ける</button>
            </>}
            <div className="border-t border-[var(--dc-border-subtle)] pt-3 space-y-2">
              <p className="text-xs text-[var(--dc-text-secondary)]">紛失・削除した場合のみ。こちらは以前の端末をすべて無効にします。</p>
              <button type="button" className={button+' min-h-11 w-full'} onClick={()=>selectMode(state.backup ? 'restore' : 'lost')}>以前の端末が使えない</button>

            </div>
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
          {mode !== 'choose' && !recoveryCode && <button className={button+' min-h-11'} type="button" disabled={busy} onClick={()=>selectMode('choose')}>戻る</button>}
          {login && approved && !busy && !recoveryCode && !pendingStoredCode && <button className={primary} onClick={()=>announceDeviceEnrollment(true)}>チャットを開く</button>}
          {completed && notice && <p role="status" className="rounded-xl bg-[var(--dc-bg-input)] p-4 text-sm">{notice} 設定を閉じてチャットに戻れます。</p>}
          {approved && mode === 'choose' && !pendingStoredCode && !recoveryCode && <div className="space-y-3 text-sm">
            <p>{state.backup ? 'バックアップは保存済みです。' : 'スマホの紛失やアプリの削除に備えて、回復コードを作っておきましょう。'}</p>
            <div className="flex flex-wrap gap-2">
              <button className={state.backup ? button+' min-h-11' : primary} disabled={busy} onClick={()=>selectMode('backup')}>{state.backup ? '回復コードを作り直す' : '回復コードを作る'}</button>
              <button className={button+' min-h-11'} disabled={busy} onClick={()=>selectMode('approve')}>端末を承認</button>
            </div>
          </div>}
          {mode === 'backup' && <p className="text-sm">復旧用の合言葉を16文字以上で決め、同じものを2回入力します。{state.backup && '保存すると以前の回復コードは使えなくなります。'}</p>}
          {mode === 'approve' && <p className="text-sm">自分の新しい端末に表示されたQR画像か内容を使います。知らない端末は承認しないでください。</p>}
          {mode === 'join' && !requiresFreshBrowser && <p className="text-sm leading-relaxed">{display ? '以前の端末で「設定」→「セキュリティセンター」→「端末を承認」を開きます。下のQR画像と照合コードを使って承認し、表示された承認用QR画像をこちらに入れてください。' : 'QRコードを準備しています…'}</p>}
          {mode === 'join' && !requiresFreshBrowser && !pending.current && !busy && <button type="button" className={button} onClick={startPairing}>QRコードを作り直す</button>}
          {display && <div className="space-y-2">
            <img className="mx-auto h-auto max-w-full rounded-xl" src={display.image} width="320" height="320" alt={mode === 'join' ? '端末追加の QR コード' : '端末承認の QR コード'} />
            {display.code && <p className="text-center font-mono tracking-wide select-text">照合コード {display.code}</p>}
            {mode === 'join' && <button type="button" disabled={busy} className={button} onClick={startPairing}>期限切れの場合は作り直す</button>}
            <details><summary className="text-sm">QR の内容を表示</summary><textarea aria-label="QR の内容" className={field} readOnly value={display.value} /></details>
          </div>}
          {((!requiresFreshBrowser && (extending || mode === 'restore' || (mode === 'join' && pending.current))) || (approved && (mode === 'backup' || (mode === 'approve' && !display)))) && (
            <form key={mode} onSubmit={submit} className="grid gap-2" aria-busy={busy}><fieldset className="grid min-w-0 gap-3" disabled={busy}>
              {(mode === 'join' || mode === 'approve') && <>
                <label className="text-sm">もう一方の端末のQRを撮影するか、画像を選択<input type="file" accept="image/png,image/jpeg,image/webp" className={field} disabled={busy}
                  onChange={(event) => void qrInput(event.currentTarget.files?.[0])} /></label>
                <label className="text-sm">QR の内容を貼り付け<textarea className={field} maxLength={8192} required value={scanned}
                  onChange={(event) => setScanned(event.target.value)} /></label>
              </>}
              {mode === 'approve' && <label className="text-sm">新しい端末に表示された照合コード<input autoCapitalize="characters" autoComplete="off" spellCheck={false} name="pairCode" className={field} required maxLength={12} /></label>}
              {(extending || mode === 'restore') && <>
                {extending ? <><p>保存した回復コードか復旧用パスフレーズを入力してください。過去の履歴はあとから引き継げます。</p>{confirmationField()}</> : <><p className="text-sm font-semibold">この端末でチャットを再開する</p><p className="text-sm">保存してある最新の回復コード（COVO1. で始まる49文字）か、以前の復旧用パスフレーズを使います。次回用の新しいパスフレーズを下の2欄に入力し、最後のボタンを押してください。</p></>}
                <label className="text-sm">復旧方法<select className={field} value={method} onChange={(event) => setMethod(event.target.value === 'code' ? 'code' : 'passphrase')}>
                  <option value="code">回復コード</option><option value="passphrase">復旧用パスフレーズ</option>
                </select></label>
                <label className="text-sm">{method === 'code' ? '回復コード' : '以前の復旧用パスフレーズ'}<input key={method} name="secret" type="password" className={field} required maxLength={512} /></label>
                {!extending && <p className="text-sm">復旧すると以前の端末と回復コードは失効し、DMやグループの過去の履歴は戻りません。以前の端末が使える場合は「以前の端末で開ける」から追加してください。新しい復旧用パスフレーズは16文字以上で、ログイン用とは別のものを設定してください。</p>}
              </>}
              {newDeviceFlow && !local && <label className="flex items-center gap-2 text-sm">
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
              <button className="covo-primary min-h-11" disabled={busy}>{extending ? '本人確認して追加' : mode === 'restore' ? '鍵を復旧して以前の端末を失効'
                : mode === 'join' ? '承認を使って登録' : mode === 'approve' ? '承認 QR を作成' : '暗号化バックアップを保存'}</button></fieldset>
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
          {approved && <details className="text-sm"><summary className="cursor-pointer py-3">登録した端末を確認</summary>
          <ul className="space-y-1 text-sm">
            {Object.entries(state.devices).map(([id, item]) => <li key={id} className="break-all">
              <span className="font-mono">{id}</span> ・ {item.revoked ? '失効済み' + (item.revokedAt ? '（' + new Date(item.revokedAt).toLocaleDateString('ja-JP') + '）' : '') : id === state.activeDeviceId ? 'メイン端末' : '承認済み'}{id === local?.publicKeys.deviceId && ' ・ この端末'}
            </li>)}
          </ul>
          </details>}
          {approved && (revocable.length > 0 || local?.publicKeys.deviceId !== state.activeDeviceId) && (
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
