import {useEffect,useState,type FormEvent} from 'react';
import type {User} from 'firebase/auth';
import {auth} from '../admission/auth-bridge';
import {cleanDeviceName,deviceNameLimit} from '../admission/device-name';
import {loadDeviceDirectory,saveDeviceName} from './device-directory';

export function DeviceNameSettings({user}:{user:User}){
 const [draft,setDraft]=useState(''),[current,setCurrent]=useState<{id:string;label:string;name:string}>();
 const [note,setNote]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 useEffect(()=>{
  let mounted=true;
  setCurrent(undefined);setDraft('');setNote('');
  void (async()=>{
   const row=(await loadDeviceDirectory(user)).find(device=>device.current);
   if(!mounted||auth.currentUser!==user)return;
   if(!row){setNote('この端末の登録を確認できません。');return}
   const {name}=row;
   setCurrent(row);
   setDraft(name);
  })().catch(()=>{if(mounted&&auth.currentUser===user)setNote('端末名を読み込めませんでした。')});
  return ()=>{mounted=false};
 },[user,reload]);
 async function save(event:FormEvent){
  event.preventDefault();
  if(!current||busy||auth.currentUser!==user)return;
  if(cleanDeviceName(draft)===current.name)return;
  setBusy(true);setNote('');
  try{
   const name=await saveDeviceName(user,current.id,draft);
   if(auth.currentUser!==user)return;
   setCurrent({...current,name,label:name});setDraft(name);
   window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid:user.uid,message:'端末名を保存しました。'}}));
  }catch(error){
   if(auth.currentUser===user)setNote(error instanceof Error&&error.message==='duplicate'?'同じ名前の端末があります。別の名前を入力してください。':'端末名を保存できませんでした。登録状態と接続を確認してください。');
  }finally{setBusy(false)}
 }
 return <section className="covo-section space-y-3">
  <h3 className="font-semibold">この端末の名前</h3>
  {current?<form onSubmit={save} className="flex flex-wrap items-end gap-2">
   <label className="grid min-w-0 flex-1 gap-1 text-sm">端末名
    <input className="covo-field w-full min-w-0" maxLength={deviceNameLimit} value={draft}
     onChange={event=>setDraft(event.target.value)} placeholder={current.label} disabled={busy}/>
   </label>
   <button type="submit" className="covo-primary min-h-11" disabled={busy||cleanDeviceName(draft)===current.name}>端末名を保存</button>
   <p className="w-full text-xs text-[var(--dc-text-secondary)]">端末一覧や交換画面に表示します。空欄で保存すると自動の名前になります。</p>
  </form>:note?<button type="button" className="covo-secondary min-h-11" onClick={()=>setReload(n=>n+1)}>もう一度確認</button>:<p role="status">端末名を確認しています…</p>}
  {note&&<p role="alert">{note}</p>}
 </section>;
}
