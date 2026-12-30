import {useEffect,useState} from 'react';
import {Bell} from 'lucide-react';
import {auth} from '../admission/auth-bridge';
import {enablePush,isPushSupported,pushOwnedByAnother,registeredPush,savedPush,subscription} from './push';

export function PushOffer({uid}:{uid:string}){
 const [open,setOpen]=useState(false);
 const [busy,setBusy]=useState(false);
 const [note,setNote]=useState('');
 const key='next-push-offer/'+uid;
 useEffect(()=>{
  const host=(window as Window & {__COVO_DESKTOP__?:{version:number;notify?:unknown}}).__COVO_DESKTOP__;
  if(host?.version===1&&typeof host.notify==='function')return;
  const user=auth.currentUser;
  if(!user||user.uid!==uid||!isPushSupported()||Notification.permission==='denied'||pushOwnedByAnother(user))return;
  try{if(sessionStorage.getItem(key))return}catch{return}
  let alive=true;
  async function offer(){
   if(!user)return;
   const sub=await subscription();
   if(!alive||auth.currentUser!==user)return;
   if(document.hidden){
    document.addEventListener('visibilitychange',whenVisible);
    return;
   }
   if(sub&&(savedPush(user)||await registeredPush(user)))return;
   if(alive&&auth.currentUser===user&&!sessionStorage.getItem(key))setOpen(true);
  }
  function whenVisible(){
   if(document.hidden)return;
   document.removeEventListener('visibilitychange',whenVisible);
   void offer().catch(()=>{});
  }
  const enabled=()=>{if(auth.currentUser===user&&savedPush(user))close()};
  window.addEventListener('next-push-enabled',enabled);
  void offer().catch(()=>{});
  return ()=>{
   alive=false;
   window.removeEventListener('next-push-enabled',enabled);
   document.removeEventListener('visibilitychange',whenVisible);
  };
 },[uid,key]);

 function close(){
  try{sessionStorage.setItem(key,'1')}catch{}
  setOpen(false);
 }
 async function enable(){
  const user=auth.currentUser;
  if(!user||user.uid!==uid||busy)return;
  setBusy(true);setNote('');
  try{
   await enablePush(user,savedPush(user)??undefined);
   window.dispatchEvent(new Event('next-push-updated'));
   close();
  }catch{
   setNote(Notification.permission==='denied'?'ブラウザーのサイト設定から通知を許可できます。':'通知を有効にできませんでした。接続を確認してもう一度お試しください。');
  }finally{setBusy(false)}
 }
 if(!open)return null;
 return <section aria-label="この端末の通知設定" className="covo-section covo-push-offer p-4">
  <h2 className="flex items-center gap-2 text-sm font-semibold"><Bell size={17} aria-hidden="true"/>新着通知を受け取りますか？</h2>
  <p className="mt-1.5 text-xs text-[var(--dc-text-secondary)]">Covoを見ていないときに、この端末へお知らせします。</p>
  {note&&<p role="status" className="mt-2 text-xs">{note}</p>}
  <div className="mt-3 flex flex-wrap justify-end gap-2">
   <button type="button" className="covo-secondary" disabled={busy} onClick={close}>あとで</button>
   <button type="button" className="covo-primary" disabled={busy} onClick={()=>void enable()}>この端末で有効にする</button>
  </div>
 </section>;
}
