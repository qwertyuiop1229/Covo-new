import {useEffect,useState} from 'react';
import {publishedWindowsVersion} from '../src/components/WindowsDownload';
import {nextAction} from './actions';
import {auth} from '../admission/auth-bridge';
import {savedPush,subscription,pairedEndpoints} from './push';

type Props={uid:string};
type Link={at:number;id:string};
const windows=()=>/Windows NT/i.test(navigator.userAgent);
const pairing=()=> (window as Window & {__COVO_DESKTOP__?:{pair?:()=>Promise<string|null>}}).__COVO_DESKTOP__?.pair;
const code=(token:string)=>token.slice(0,6).toUpperCase();
function request(uid:string,op:string,fields:object={}){
 return nextAction('push',{op,...fields},undefined,uid);
}

export function PairPrompt({uid}:Props){
 const [token,setToken]=useState('');
 const [note,setNote]=useState('');
 const [busy,setBusy]=useState(false);
 const [offer,setOffer]=useState(false);
 const key='covo.pair.offered/'+uid;
 useEffect(()=>{
  const take=pairing();
  if(!take){
   const suggest=()=>{
    try{
     const user=auth.currentUser;
     if(publishedWindowsVersion&&windows()&&user?.uid===uid&&savedPush(user)&&!localStorage.getItem(key)&&!(window as any).__COVO_DESKTOP__){
      localStorage.setItem(key,'1');
      setOffer(true);
     }
    }catch{}
   };
   suggest();
   return;
  }
  let active=true;
  const receive=()=>void take().then(value=>{
   if(value&&active){setNote('');setToken(value)}
  }).catch(()=>{});
  window.addEventListener('covo-pair-request',receive);
  receive();
  return ()=>{active=false;window.removeEventListener('covo-pair-request',receive)};
 },[uid,key]);
 async function confirm(){
  setBusy(true);
  try{
   const result=await request(uid,'desktopPair',{token});
   setNote(result.paired?'連携しました。Windows 版が受け取った通知は、このブラウザーでは重複しません。':'有効期限が切れたか、アカウントが異なります。ブラウザーからやり直してください。');
   if(result.paired)window.dispatchEvent(new Event('covo-paired'));
  }catch{setNote('連携できませんでした。接続を確認してやり直してください。')}
  finally{setToken('');setBusy(false)}
 }
 if(!offer&&!token&&!note)return null;
 return <section aria-label="Windows 版との連携" className="covo-section covo-push-offer p-4 grid gap-3 text-sm">
  {offer?<BrowserLink uid={uid}/>:note?<p role="status">{note}</p>:<>
   <strong>この PC のブラウザーと通知を連携しますか？</strong>
   <p>自分で連携を開始し、ブラウザーに同じ番号が表示されている場合のみ許可してください。</p>
   <strong className="text-center text-xl tracking-widest">{code(token)}</strong>
   <button type="button" className="covo-primary" disabled={busy} onClick={()=>void confirm()}>番号が一致したので連携</button>
  </>}
  <button type="button" className="covo-secondary" disabled={busy} onClick={()=>{setToken('');setOffer(false);setNote('')}}>{token?'キャンセル':'閉じる'}</button>
 </section>;
}

export function BrowserLink({uid}:Props){
 const stable=sessionStorage.getItem('covo.pair.channel')==='stable'||(!!publishedWindowsVersion&&sessionStorage.getItem('covo.pair.channel')!=='beta');
 const prefix=stable?'covo-stable://pair/':'covo://pair/';
 const [paired,setPaired]=useState(()=>pairedEndpoints.get(uid)===true);
 const [token,setToken]=useState('');
 const [note,setNote]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  const refresh=()=>setPaired(pairedEndpoints.get(uid)===true);
  window.addEventListener('covo-link-status',refresh);
  return ()=>window.removeEventListener('covo-link-status',refresh);
 },[uid]);
 if(!windows())return null;
 async function change(op:string){
  setBusy(true);setNote('');
  try{
   const user=auth.currentUser;
   const sub=await subscription();
   if(!sub||user?.uid!==uid||!savedPush(user))throw Error();
   const result=await request(uid,op,{endpoint:sub.endpoint});
   if(typeof result.paired!=='boolean')throw Error();
   pairedEndpoints.set(uid,result.paired);
   window.dispatchEvent(new Event('covo-link-status'));
   setToken(result.token||'');
   if(op==='desktopOffer'&&/^[a-f0-9-]{36}$/.test(result.token??'')){
    const link=document.createElement('a');
    link.href=prefix+result.token;
    document.body.append(link);
    try{link.click()}finally{link.remove()}
   }
   if(op==='desktopStatus'&&!result.paired)setNote('連携が未完了です。番号をもう一度発行できます。');
  }catch{setNote('通知の登録と接続を確認してやり直してください。')}
  finally{setBusy(false)}
 }
 return <div className="grid gap-2 text-sm">
  <strong>{paired?'Windows 版と連携中':'Windows 版と通知をまとめる'}</strong>
  <p className="text-xs text-[var(--dc-text-secondary)]">この PC の Windows 版で受け取れなかったときは、このブラウザーに通知します。</p>
  {token&&!paired?<><p>確認番号 <strong>{code(token)}</strong>（2 分間有効）</p>
   <a className="covo-primary text-center" href={prefix+token}>{stable?'Covo':'Covo Beta'} を開く</a>
   {publishedWindowsVersion&&<a className="covo-secondary text-center" href={(stable?'covo://pair/':'covo-stable://pair/')+token}>{stable?'Covo Beta':'Covo'} で開く</a>}
   <button className="covo-secondary" type="button" disabled={busy} onClick={()=>void change('desktopStatus')}>連携を確認</button></>:
   <button className="covo-secondary" type="button" disabled={busy} onClick={()=>void change(paired?'desktopDetach':'desktopOffer')}>{paired?'このブラウザーの連携を解除':'連携用の番号を発行'}</button>}
  {note&&<p role="status">{note}</p>}
 </div>;
}

export function LinkedBrowsers({uid}:Props){
 const openBrowser=(window as Window & {__COVO_DESKTOP__?:{pairBrowser?:()=>Promise<boolean>}}).__COVO_DESKTOP__?.pairBrowser;
 const [openFailed,setOpenFailed]=useState(false);
 const [links,setLinks]=useState<Link[]>([]);
 const [error,setError]=useState(false);
 const [busy,setBusy]=useState(false);
 async function load(id?:string){
  setBusy(true);
  try{
   const result=await request(uid,id?'desktopUnlink':'desktopLinks',{id});
   if(!Array.isArray(result.links))throw Error();
   setLinks(result.links);setError(false);
  }catch{setError(true)}
  finally{setBusy(false)}
 }
 useEffect(()=>{
  const refresh=()=>void load();
  refresh();
  window.addEventListener('covo-paired',refresh);
  return ()=>window.removeEventListener('covo-paired',refresh);
 },[uid]);
 return <div className="grid gap-2 text-sm">
  <strong>ブラウザーとの通知連携</strong>
  <p className="text-xs text-[var(--dc-text-secondary)]">同じ PC の Web 版でも通知を受け取る場合に、通知の重複を防げます。Windows 版だけなら設定は不要です。</p>
  {openBrowser&&<button className="covo-secondary" type="button" onClick={async()=>{
    try{setOpenFailed(!await openBrowser())}catch{setOpenFailed(true)}
  }}>ブラウザーの通知設定を開く</button>}
  {(!openBrowser||openFailed)&&<p>Web 版の「ユーザー設定」→「通知」を開いてください。</p>}
  <p className="text-xs">同じアカウントで「連携用の番号を発行」を押し、両方の番号が一致したら Windows 版で許可してください。</p>
  {error&&<button type="button" className="covo-secondary" onClick={()=>void load()}>連携情報を再取得</button>}
  {links.map(link=><div className="flex flex-wrap gap-2 items-center justify-between" key={link.id}>
   <span>{new Date(link.at).toLocaleString('ja-JP')} に連携</span>
   <button className="covo-secondary" disabled={busy} type="button" onClick={()=>void load(link.id)}>連携を解除</button>
  </div>)}
 </div>;
}
