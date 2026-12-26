import type {DeviceLifecycle} from '../crypto/deviceLifecycle';
import {withRequestDeadline} from '../services/requestDeadline';
import {keepUnlock} from '../sessionAdmission';
import {useRef,useState,useEffect,useLayoutEffect} from 'react';
import {signOut,type User} from 'firebase/auth';
import {auth,db,firebaseConfig} from '../firebase';
import {openDeviceVaultStore} from '../crypto/deviceStore';
import {deviceKeysEqual} from '../crypto/deviceKeys';
import {rememberedDeviceStore} from '../crypto/rememberedDevice';
import {openSessionDeviceKeys,readLoginDeviceRoster,rememberLoginDmRevision} from '../services/deviceLifecycleClient';
import {prepareFirstOlmIdentity} from '../services/firestoreOlmDm';
import {ChatDeviceGate} from './ChatDeviceGate';
import {DeviceLifecyclePanel} from './DeviceLifecyclePanel';
import {readChatLock} from '../security/chatLock';

const namespace = firebaseConfig.projectId+'-'+(firebaseConfig.firestoreDatabaseId ?? '(default)');
const noop = () => {};

export function LoginDeviceCheck({user,onReady,onInteractionRequired}:{user:User;onReady:(user:User)=>void;onInteractionRequired?:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [transferRequired,setTransferRequired]=useState(false);
  useLayoutEffect(()=>{if(error)onInteractionRequired?.();},[error,onInteractionRequired]);
  const [attempt,retry]=useState(0);
  const added=useRef<DeviceLifecycle | undefined>(undefined);
  const request=useRef<AbortController | undefined>(undefined);
  const live=useRef(true);
  const running=useRef(false);
  useEffect(()=>{live.current=true;return ()=>{live.current=false;request.current?.abort();};},[]);
  async function verify(secret:string, remember=false) {
    if(running.current) return;
    running.current=true;
    setBusy(true);
    performance.mark('covo:device-check');
    try {
      const vault=await openDeviceVaultStore(namespace).read(user.uid);
      if(!vault?.registered) throw new Error();
      const id=vault.publicKeys.deviceId;
      const keys=await openSessionDeviceKeys(user,vault,secret);
      if(!live.current || auth.currentUser!==user || readChatLock(user.uid)) return;
      const controller=new AbortController();
      request.current=controller;
      const committed=added.current;
      added.current=undefined;
      const roster=committed ?? await readLoginDeviceRoster(user,id,controller.signal);
      if(!live.current || auth.currentUser!==user || readChatLock(user.uid)) return;
      const entry=roster.devices[id];
      if(!entry || entry.revoked || !deviceKeysEqual(entry.keys,vault.publicKeys)){
        setError(entry?.revoked ? 'この端末の以前の登録は無効になっています。ここからチャットを使うための手続きを続けられます。' : 'このブラウザーの鍵と登録情報が一致しません。端末の状態を確認してください。');
        setTransferRequired(true);
        return;
      }
      if(remember && !vault.localUnlock) await rememberedDeviceStore(namespace,user.uid,id).save(secret);
      if (vault.localUnlock && user.emailVerified && roster.activeDeviceId === id && roster.revision === 0
        && roster.activeEpoch === 0 && !roster.backup && (!roster.deliveryDevices || roster.mlsOriginalDevice)) {
        // Give first-time recipients a chance to publish before opening the
        // workspace. Firestore trouble must not trap them on the login screen.
        await withRequestDeadline(controller.signal, () =>
          prepareFirstOlmIdentity(db,namespace,vault.publicKeys,secret,keys.deviceSigningKey,
            () => !controller.signal.aborted && auth.currentUser===user && !readChatLock(user.uid)), 2500).catch(()=>undefined);
      }
      if(live.current && auth.currentUser===user && !readChatLock(user.uid)) {
        performance.mark('covo:device-ready');
        rememberLoginDmRevision(user,id,roster.revision);
        if(!vault.localUnlock) keepUnlock(user,id,secret);
        if(roster.backup || roster.deliveryDevices?.length===2) {
          void import('../services/prepareLinked').then(({prepareLinked})=>
            prepareLinked(namespace,user,vault.publicKeys,secret,keys.deviceSigningKey,roster.revision)).catch(()=>undefined);
        }
        onReady(user);
      }
    } catch {
      setError('確認できませんでした。接続と端末のロック解除情報を確認してください。');
    } finally {running.current=false;setBusy(false);}
  }
  return <main className="h-[100dvh] overflow-y-auto grid place-items-center px-4 py-10">
    <div className="w-full max-w-md space-y-4 covo-view">
      <h1 className="text-xl font-bold">端末の確認</h1>
      <p className="break-all text-sm text-[var(--dc-text-secondary)]">{user.email}</p>
      {error ? <div className="covo-section space-y-3"><p role="alert">{error}</p>
        <button className="covo-secondary min-h-11" onClick={()=>{setError('');setTransferRequired(false);retry(attempt+1);}}>もう一度確認</button></div> :
        <ChatDeviceGate login key={attempt} user={user} namespace={namespace} opened={false} busy={busy} unlock={verify} onInteractionRequired={onInteractionRequired}
          transfer={<DeviceLifecyclePanel login onAdded={state=>{added.current=state;}} user={user} onManaged={noop} />} />}
      {transferRequired && <DeviceLifecyclePanel login user={user} onManaged={noop} onAdded={state=>{
        added.current=state;
        setError('');
        setTransferRequired(false);
        retry(value=>value+1);
      }} />}
      <button className="covo-secondary min-h-11" disabled={busy} onClick={()=>void signOut(auth)}>ログアウト</button>
    </div>
  </main>;
}
