import {useThreadPolicy} from '../admission/useThreadPolicy';
import {prepareHistory,rememberHistory} from './history-key';
import {getFirestore,getDocFromServer,doc} from 'firebase/firestore';
import {useEffect,useState,type FormEvent} from 'react';
import {MonitorSmartphone} from 'lucide-react';
import {deviceNameForSave,labelDeviceRows,loadDeviceDirectory,saveDeviceName} from './device-directory';
import {deviceNameLimit} from '../admission/device-name';
import {savedPush,unsubscribeFromWebPush} from './push';
import {auth} from '../admission/auth-bridge';
import {nextAction} from './actions';
import {openDeviceVaultStore} from '../src/crypto/deviceStore';
import {exportAccountMaterial} from '../src/crypto/deviceKeys';
import {openGeneratedDeviceSecret} from '../src/crypto/generatedDeviceVault';
import {createRecoveryBackup,openRecoveryBackup} from '../src/crypto/deviceLifecycle';

function notify(message:string){
 const uid=auth.currentUser?.uid;
 if(uid)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));
}

function LinkedDevices({onPrimary}:{onPrimary:(primary:boolean)=>void}){
 const user=auth.currentUser;
 const [rows,setRows]=useState<Awaited<ReturnType<typeof loadDeviceDirectory>>>();
 const [reload,setReload]=useState(0),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 const [selected,select]=useState<{id:string;action:'name'|'logout'|'remove'}>();
 const [draft,setDraft]=useState('');
 useEffect(()=>{
  if(!user)return;
  let mounted=true;
  setRows(undefined);setNote('');select(undefined);onPrimary(false);
  void loadDeviceDirectory(user).then(list=>{if(mounted){setRows(list);onPrimary(list.some(row=>row.current&&row.primary))}},()=>{
   if(mounted)setNote('端末一覧を読み込めませんでした。接続を確認してください。');
  });
  return ()=>{mounted=false};
 },[user,reload,onPrimary]);
 const canManage=rows?.some(row=>row.current&&row.primary)??false;
 async function change(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const row=rows?.find(entry=>entry.id===selected?.id);
  if(!user||auth.currentUser!==user||!row||!selected||busy)return;
  const {action}=selected;
  if(action==='name'&&deviceNameForSave(row.id,draft)===row.name)return;
  if((action==='remove'&&(row.primary||(!row.current&&!canManage)))||(action==='logout'&&!row.current&&!canManage))return;
  setBusy(true);setNote('');
  try{
   if(action==='name'){
    const name=await saveDeviceName(user,row.id,draft);
    setRows(list=>list&&labelDeviceRows(list.map(entry=>entry.id===row.id?{...entry,name}:entry)));
    notify('端末名を保存しました。');
   }else if(action==='logout'&&row.current){
    if(savedPush(user))await Promise.race([unsubscribeFromWebPush(user).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1800))]);
    if(auth.currentUser===user)await auth.signOut();
    return;
   }else{
    if(!(await nextAction(action==='remove'?'stopDevice':'logoutDevice',{old:row.id}))?.ok)throw Error('changed');
    if(action==='remove'&&row.current){if(auth.currentUser===user)await auth.signOut();return}
    if(action==='remove')setRows(list=>list&&labelDeviceRows(list.filter(entry=>entry.id!==row.id)));
    notify(action==='remove'?'端末の登録を削除しました。':'選んだ端末からログアウトしました。');
   }
   select(undefined);
  }catch(error){
   if(auth.currentUser===user)setNote(error instanceof Error&&error.message==='duplicate'?'同じ名前の端末があります。別の名前を入力してください。':'操作の完了を確認できませんでした。接続を確認して、必要なら一覧を更新してください。');
  }finally{setBusy(false)}
 }
 function choose(row:NonNullable<typeof rows>[number],action:NonNullable<typeof selected>['action']){
  select({id:row.id,action});setDraft(row.name);setNote('');
 }
 const secondary='covo-secondary min-h-11';
 const stamp=(created:number)=>new Date(created).toLocaleDateString('ja-JP');
 return <section aria-labelledby="registered-devices-heading" className="covo-section space-y-3">
  <div className="flex flex-wrap items-start justify-between gap-2">
   <div>
    <h3 id="registered-devices-heading" className="font-semibold">登録済みの端末</h3>
    <p className="text-sm text-[var(--dc-text-secondary)]">ログアウトしても端末の登録は残ります。次に同じ端末でログインすると、その登録を使えます。</p>
   </div>
   <button type="button" disabled={busy} className={secondary} onClick={()=>setReload(n=>n+1)}>一覧を更新</button>
  </div>
  {!rows&&!note&&<p role="status" className="text-sm">端末を確認しています…</p>}
  {rows?.length===0&&<p className="text-sm">登録済みの端末が見つかりませんでした。</p>}
  {rows?.length&&!canManage?<p className="text-xs text-[var(--dc-text-secondary)]">ほかの端末からログアウトしたり、登録を削除したりする操作は、最初に登録した端末から行えます。</p>:null}
  <ul className="space-y-2">
   {rows?.map(row=>{
    const title='device-title-'+row.id;
    const action=selected?.id===row.id?selected.action:undefined;
    const nameUnchanged=action==='name'&&deviceNameForSave(row.id,draft)===row.name;
    return <li key={row.id} aria-labelledby={title} className="space-y-3 rounded-lg border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-sidebar)] p-3">
     <div className="flex min-w-0 gap-3">
      <MonitorSmartphone className="mt-0.5 size-5 shrink-0 text-[var(--dc-text-secondary)]" aria-hidden="true"/>
      <div className="min-w-0">
       <h4 id={title} className="break-words font-semibold">{row.label}</h4>
       <p className="text-xs text-[var(--dc-text-secondary)]">{[row.current?'この端末':'',row.primary?'最初に登録した端末':'',stamp(row.created)+'に登録'].filter(Boolean).join(' · ')}</p>
      </div>
     </div>
     {action?<form onSubmit={change} className="space-y-2 border-t border-[var(--dc-border-subtle)] pt-3">
      {action==='name'?<label className="grid gap-1 text-sm">端末名<input autoFocus className="covo-field w-full" value={draft} onChange={event=>setDraft(event.target.value)} maxLength={deviceNameLimit} placeholder={row.label} disabled={busy}/></label>
       :<p className="text-sm">{action==='remove'?'この端末の利用を停止します。次に使うには、端末の追加申請が必要です。':'この端末だけをログアウトします。同じ端末でまたログインできます。'}</p>}
      <div className="flex flex-wrap gap-2">
       <button type="submit" disabled={busy||nameUnchanged} className="covo-primary min-h-11">{action==='name'?'端末名を保存':action==='remove'?'登録を削除する':'ログアウトする'}</button>
       <button type="button" disabled={busy} className={secondary} onClick={()=>{select(undefined);setNote('')}}>キャンセル</button>
      </div>
     </form>:<div className="flex flex-wrap gap-2">
      <button type="button" className={secondary} onClick={()=>choose(row,'name')} disabled={busy}>名前を変更</button>
      {(row.current||canManage)&&<button type="button" className={secondary} onClick={()=>choose(row,'logout')} disabled={busy}>ログアウト</button>}
      {(canManage||row.current)&&!row.primary&&<button type="button" className={secondary+' text-[var(--dc-danger)]'} onClick={()=>choose(row,'remove')} disabled={busy}>登録を削除</button>}
     </div>}
    </li>;
   })}
  </ul>
  {note&&<p role="alert" className="text-sm">{note}</p>}
 </section>;
}
export function KeyBackup(){
 const [primary,setPrimary]=useState(false);
 const [busy,setBusy]=useState(false),[code,setCode]=useState(''),[note,setNote]=useState('');
 const [pending,stage]=useState<{uid:string,device:string,history:CryptoKey,previous:string|null,backup:Awaited<ReturnType<typeof createRecoveryBackup>>['backup']}>();
 const user=auth.currentUser;
 const paused=useThreadPolicy(user?.uid??'')?.backup;
 if(!user)return null;
 async function save(){
  if(!user||busy||auth.currentUser!==user)return;
  setBusy(true);setNote('');
  try{
   const ns=auth.app.options.projectId+'-(default)';
   const vault=await openDeviceVaultStore(ns).read(user.uid);
   if(!vault)throw Error();
   const material=await exportAccountMaterial(vault,await openGeneratedDeviceSecret(ns,vault));
   const previous=(await getDocFromServer(doc(getFirestore(auth.app),'keyRecovery',user.uid))).data()?.backup.id??null;
   // Keep the older backup format readable. Its unused passphrase is random
   // and stays in memory only, while the recovery code is shown to the user.
   const random=crypto.getRandomValues(new Uint8Array(32));
   const pass=Array.from(random,byte=>byte.toString(16).padStart(2,'0')).join('');
   random.fill(0);
   const {backup,recoveryCode}=await createRecoveryBackup(user.uid,material,pass);
   const checked=await openRecoveryBackup(user.uid,material.publicKey,backup,'code',recoveryCode);
   if(checked.material.signingKey!==material.signingKey||auth.currentUser!==user)throw Error();
   stage({uid:user.uid,previous,backup,device:vault.publicKeys.deviceId,history:await prepareHistory(user.uid,material.root)});
   setCode(recoveryCode);
  }catch{setNote('保存できませんでした。最初に登録した端末で接続を確認して、もう一度お試しください。')}
  finally{setBusy(false)}
 }
 async function commit(){
  if(!user||user!==auth.currentUser||busy||pending?.uid!==user.uid)return;
  setBusy(true);setNote('');
  try{
   const saved=await nextAction('keyBackup',{previous:pending.previous,backup:pending.backup});
   if(!saved?.ok||user!==auth.currentUser)throw Error();
   const enabled=await rememberHistory(user.uid,pending.device,pending.history).then(()=>true,()=>false);
   stage(undefined);setCode('');setNote(enabled?'新しい回復コードが使えます。':'回復コードは有効ですが、個チャの自動保存を設定できませんでした。');
  }catch{setNote('更新を確認できません。新旧のコードを保管し、再度お試しください。別の端末で変更した場合は作り直してください。')}
  finally{setBusy(false)}
 }
 const primaryButton='covo-primary min-h-11',field='covo-field mt-1 w-full';
 return <><LinkedDevices onPrimary={setPrimary}/><section className="covo-section space-y-3">
  <h3 className="font-semibold">回復コード</h3>
  <p className="text-sm text-[var(--dc-text-secondary)]">端末を交換・紛失したときに、保存済みの個チャを引き継ぐためのコードです。最初に登録した端末で作成できます。</p>
  {code&&pending?.uid===user.uid?<div className="space-y-3 animate-dc-pop">
   <p>保存後、この端末で開いた個チャを最大200件ずつ暗号化して保存します。以前に別のコードで保存した会話には、そのコードが必要です。</p><p>自分だけが見られる場所に保管してください。保存を確認すると、前のコードが使えなくなります。</p>
   <textarea aria-label="新しい回復コード" className={field} readOnly value={code} spellCheck={false}/>
   <button className="covo-secondary min-h-11" onClick={()=>navigator.clipboard.writeText(code).then(()=>{setNote('');notify('回復コードをコピーしました。')},()=>setNote('コードを選択してコピーしてください。'))}>回復コードをコピー</button>
   <button className={primaryButton} disabled={busy||paused} onClick={commit}>回復コードを保存しました</button>
     <button className="covo-secondary min-h-11" disabled={busy} onClick={()=>{stage(undefined);setCode('');setNote('');}}>キャンセル</button>
  </div>:<button className={primaryButton} disabled={busy||!primary||paused} onClick={save}>{busy?'コードを準備しています…':'回復コードを作成'}</button>}
  {note&&<p role="status">{note}</p>}
 </section></>
}
