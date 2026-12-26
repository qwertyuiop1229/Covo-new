import {prepareHistory,rememberHistory} from './history-key';
import {getFirestore,getDocFromServer,doc} from 'firebase/firestore';
import {useState} from 'react';
import {auth} from '../admission/auth-bridge';
import {nextAction} from './actions';
import {openDeviceVaultStore} from '../../src/crypto/deviceStore';
import {exportAccountMaterial} from '../../src/crypto/deviceKeys';
import {openGeneratedDeviceSecret} from '../../src/crypto/generatedDeviceVault';
import {createRecoveryBackup,openRecoveryBackup} from '../../src/crypto/deviceLifecycle';

function notify(message:string){
 const uid=auth.currentUser?.uid;
 if(uid)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));
}

function LinkedDevices(){
 const [rows,setRows]=useState<{id:string,label:string,stopped:boolean}[]>([]);
 const [opened,open]=useState(false),[loaded,setLoaded]=useState(false);
 const [selected,select]=useState(''),[busy,setBusy]=useState(false),[note,setNote]=useState('');
 async function show(){
  const u=auth.currentUser;if(!u||busy)return;
  setBusy(true);setNote('');select('');setRows([]);
  try{
   const vault=await openDeviceVaultStore(auth.app.options.projectId+'-(default)').read(u.uid);
   const row=(await getDocFromServer(doc(getFirestore(auth.app),'secondDevice',u.uid))).data();
   if(auth.currentUser!==u)return;
   setLoaded(true);
   if(row?.status!=='approved'){setNote('ほかの端末は登録されていません。');return}
   if(row.parentId!==vault?.publicKeys.deviceId){setNote('最初に登録した端末から操作してください。');return}
   setRows([row,...Object.values<any>(row.extras??{})].map(r=>({
    id:r.keys.deviceId,label:(Number(r.slot??1)+1)+'台目・'+r.created.toDate().toLocaleString('ja-JP')+' 登録',
    stopped:!!row.retired?.includes(r.keys.deviceId)
   })));
  }catch{setNote('接続を確認してもう一度お試しください。')}
  finally{setBusy(false)}
 }
 async function stop(id:string){
  if(busy)return;
  setBusy(true);
  try{
   if(!(await nextAction('stopDevice',{old:id}))?.ok)throw Error();
   setRows(old=>old.map(r=>r.id===id?{...r,stopped:true}:r));select('');setNote('');notify('選んだ端末の利用を停止しました。');
  }catch{setNote('停止を確認できませんでした。同じ端末を選んでもう一度お試しください。')}
  finally{setBusy(false)}
 }
 return <section className="covo-section space-y-3">
  <h3 className="font-semibold">使える端末</h3>
  <p className="text-sm text-[var(--dc-text-secondary)]">紛失した端末は、最初に登録した端末から利用を止められます。</p>
  <details onToggle={event=>{
   const visible=event.currentTarget.open;
   open(visible);
   if(visible&&!loaded&&!busy)void show();
  }}>
   <summary className="covo-safety-summary">端末一覧</summary>
   {opened&&<div className="grid gap-3 pt-3">
    <p className="text-sm">この端末で利用中</p>
    {busy&&<p role="status">端末を確認しています…</p>}
    <button type="button" disabled={busy} className="covo-secondary min-h-11 justify-self-start" onClick={show}>一覧を更新</button>
  {rows.map(r=><div key={r.id} className="space-y-1 text-sm">
   <p>{r.label} {r.stopped?'停止済み':''}</p>
   {selected===r.id?<><p>この端末での利用を停止します。ほかの端末は使い続けられます。</p>
   <button className="covo-primary min-h-11" disabled={busy} onClick={()=>stop(r.id)}>この端末を停止する</button>
   <button className="covo-secondary min-h-11" disabled={busy} onClick={()=>select('')}>戻る</button></>:
   <button className="covo-secondary min-h-11" disabled={busy} onClick={()=>select(r.id)}>{r.stopped?r.label.split('・')[0]+'の停止を再確認':r.label.split('・')[0]+'の利用を停止'}</button>}
  </div>)}
  {note&&<p role="status">{note}</p>}
   </div>}
  </details>
 </section>
}
export function KeyBackup(){
 const [busy,setBusy]=useState(false),[code,setCode]=useState(''),[note,setNote]=useState('');
 const [pending,stage]=useState<{uid:string,device:string,history:CryptoKey,previous:string|null,backup:Awaited<ReturnType<typeof createRecoveryBackup>>['backup']}>();
 const user=auth.currentUser;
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
 const primary='covo-primary min-h-11',field='covo-field mt-1 w-full';
 return <><LinkedDevices/><section className="covo-section space-y-3">
  <h3 className="font-semibold">回復コード</h3>
  <p className="text-sm text-[var(--dc-text-secondary)]">端末を入れ直したときに、チャットを引き継ぐためのコードです。</p>
  {code&&pending?.uid===user.uid?<div className="space-y-3 animate-dc-pop">
   <p>保存後、この端末で開いた個チャを最大200件ずつ暗号化して保存します。以前に別のコードで保存した会話には、そのコードが必要です。</p><p>自分だけが見られる場所に保管してください。保存を確認すると、前のコードが使えなくなります。</p>
   <textarea aria-label="新しい回復コード" className={field} readOnly value={code} spellCheck={false}/>
   <button className="covo-secondary min-h-11" onClick={()=>navigator.clipboard.writeText(code).then(()=>{setNote('');notify('回復コードをコピーしました。')},()=>setNote('コードを選択してコピーしてください。'))}>回復コードをコピー</button>
   <button className={primary} disabled={busy} onClick={commit}>回復コードを保存しました</button>
     <button className="covo-secondary min-h-11" disabled={busy} onClick={()=>{stage(undefined);setCode('');setNote('');}}>キャンセル</button>
  </div>:<button className={primary} disabled={busy} onClick={save}>{busy?'コードを準備しています…':'回復コードを作成'}</button>}
  {note&&<p role="status">{note}</p>}
 </section></>
}
