import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {publishedWindowsVersion} from '../src/components/WindowsDownload';
import {nextAction} from './actions';
import {auth} from '../admission/auth-bridge';
import {enablePush,registeredPush,savedPush,subscription,pairedEndpoints} from './push';

type Props={uid:string};
type Link={at:number;id:string};
const windows=()=>/Windows NT/i.test(navigator.userAgent);
const pairing=()=> (window as Window & {__COVO_DESKTOP__?:{pair?:()=>Promise<string|null>}}).__COVO_DESKTOP__?.pair;
const code=(token:string)=>token.slice(0,6).toUpperCase();
function request(uid:string,op:string,fields:object={}){
 return nextAction('push',{op,...fields},undefined,uid);
}

function PairSheet({children,close}:{children:ReactNode;close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const view=ref.current!;
  view.showModal();
  return ()=>view.close();
 },[]);
 return <dialog className="covo-pair-sheet covo-section" aria-label="通知の連携" ref={ref} onCancel={event=>{event.preventDefault();close()}}>
  <div className="grid gap-3 text-sm">{children}</div>
 </dialog>;
}
function NumberPanel({token}:{token:string}){
 return <div className="covo-pair-code"><small>確認番号</small><strong>{code(token).slice(0,3)} {code(token).slice(3)}</strong></div>;
}
export function PairPage({uid,theme}:Props&{theme:string}){
 const [ready,setReady]=useState(false),[busy,setBusy]=useState(true),[note,setNote]=useState('');
 useEffect(()=>{
  let active=true;
  const user=auth.currentUser;
  if(user?.uid===uid)void registeredPush(user).then(ok=>{if(active)setReady(ok)})
   .catch(()=>{if(active)setNote('通知の登録を確認できませんでした。接続を確認してください。')})
   .finally(()=>{if(active)setBusy(false)});
  return ()=>{active=false};
 },[uid]);
 async function enable(){
  const user=auth.currentUser;
  if(!user||user.uid!==uid)return;
  setBusy(true);setNote('');
  try{await enablePush(user);setReady(true)}
  catch{setNote('ブラウザーでこのサイトの通知を許可し、もう一度お試しください。')}
  finally{setBusy(false)}
 }
 return <div className="covo-app-shell covo-pair-page" data-theme={theme}>
  <main className="covo-section grid gap-4">
   <div><small>Covo　/　Windows</small><h1 className="text-xl font-bold">このブラウザーの通知連携</h1></div>
   <p className="text-sm">{auth.currentUser?.email}</p>
   {ready?<BrowserLink uid={uid}/>:<><p>Windows 版と同じアカウントで、このブラウザーの通知を有効にしてください。</p>
   <button type="button" className="covo-primary" disabled={busy} onClick={()=>void enable()}>{busy?'確認しています…':'通知を有効にする'}</button></>}
   {note&&<p role="status">{note}</p>}
   <a className="covo-secondary" href="./#talk">Covo を開く</a>
  </main>
 </div>;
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
  const suggest=()=>{
   try{
    if(document.querySelector<HTMLElement>('section[data-pair-account]')?.dataset.pairAccount!==uid||localStorage.getItem(key+'/windows'))return;
    localStorage.setItem(key+'/windows','1');
    setOffer(true);
   }catch{}
  };
  window.addEventListener('covo-multiple-devices',suggest);
  suggest();
  const receive=()=>void take().then(value=>{
   if(value&&active){setOffer(false);setNote('');setToken(value)}
  }).catch(()=>{});
  window.addEventListener('covo-pair-request',receive);
  receive();
  return ()=>{active=false;window.removeEventListener('covo-multiple-devices',suggest);window.removeEventListener('covo-pair-request',receive)};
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
 const close=()=>{if(!busy){setToken('');setOffer(false);setNote('')}};
 if(offer)return <section aria-label="Windows 版との連携" className="covo-section covo-push-offer p-4 grid gap-3 text-sm">
  {pairing()?<LinkedBrowsers uid={uid}/>:<BrowserLink uid={uid}/>}
  <button type="button" className="covo-secondary" onClick={close}>閉じる</button>
 </section>;
 return <PairSheet close={close}>
  {note?<p role="status">{note}</p>:<>
   <strong>この PC のブラウザーと通知を連携しますか？</strong>
   <p>自分で連携を開始し、ブラウザーと同じ番号が表示されている場合のみ許可してください。</p>
   <NumberPanel token={token}/>
   <button type="button" className="covo-primary" disabled={busy} onClick={()=>void confirm()}>番号が一致したので連携</button>
  </>}
  <button type="button" className="covo-secondary" disabled={busy} onClick={close}>{token?'キャンセル':'閉じる'}</button>
 </PairSheet>;
}

export function BrowserLink({uid}:Props){
 const stable=sessionStorage.getItem('covo.pair.channel')==='stable'||(!!publishedWindowsVersion&&sessionStorage.getItem('covo.pair.channel')!=='beta');
 const prefix=stable?'covo-stable://pair/':'covo://pair/';
 const [paired,setPaired]=useState(()=>pairedEndpoints.get(uid)===true);
 const [token,setToken]=useState('');
 const [note,setNote]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  const refresh=()=>{
   const linked=pairedEndpoints.get(uid)===true;
   setPaired(linked);
   if(linked&&token){setDone(true);setToken('');setNote('')}
  };
  window.addEventListener('covo-link-status',refresh);
  return ()=>window.removeEventListener('covo-link-status',refresh);
 },[uid,token]);
 const [done,setDone]=useState(false);
 const checkId=useRef(0);
 useEffect(()=>{
  if(!token||paired)return;
  let busy=false,again=false;
  const id=++checkId.current;
  const check=async()=>{
   if(id!==checkId.current)return;
   if(busy){again=true;return}
   busy=true;
   try{
    const sub=await subscription();
    if(!sub||auth.currentUser?.uid!==uid||id!==checkId.current)return;
    const result=await request(uid,'desktopStatus',{endpoint:sub.endpoint});
    if(id!==checkId.current||auth.currentUser?.uid!==uid)return;
    if(result.paired===true){
     pairedEndpoints.set(uid,true);setDone(true);setToken('');setNote('');
     window.dispatchEvent(new Event('covo-link-status'));
    }
   }catch{}finally{busy=false;if(again){again=false;void check()}}
  };
  const onSignal=(e:Event)=>{if((e as CustomEvent).detail===token.slice(0,6))void check()};
  let timer:number|undefined;
  const resume=()=>{clearTimeout(timer);if(!document.hidden)timer=window.setTimeout(check,180)};
  const expiry=setTimeout(()=>{setToken('');setNote('番号の有効期限が切れました。もう一度発行してください。')},120000);
  window.addEventListener('covo-browser-paired',onSignal);
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',resume);
  return ()=>{
   checkId.current++;clearTimeout(expiry);clearTimeout(timer);
   window.removeEventListener('covo-browser-paired',onSignal);
   window.removeEventListener('focus',resume);
   document.removeEventListener('visibilitychange',resume);
  };
 },[uid,token,paired]);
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
   if(op!=='desktopStatus'||result.paired)setToken(result.token||'');
   setDone(op==='desktopStatus'&&result.paired);
   if(op==='desktopOffer'&&/^[a-f0-9-]{36}$/.test(result.token??'')){
    const link=document.createElement('a');
    link.href=prefix+result.token;
    document.body.append(link);
    try{link.click()}finally{link.remove()}
   }
   if(op==='desktopStatus'&&!result.paired)setNote('Windows 版の承認を待っています。番号が一致しているか確認してください。');
  }catch{setNote('通知の登録と接続を確認してやり直してください。')}
  finally{setBusy(false)}
 }
 return <div className="grid gap-2 text-sm">
  <strong>{paired?'Windows 版と連携中':'Windows 版と通知をまとめる'}</strong>
  <p className="text-xs text-[var(--dc-text-secondary)]">この PC の Windows 版で受け取れなかったときは、このブラウザーに通知します。</p>
  {done&&<PairSheet close={()=>setDone(false)}><strong role="status">Windows 版と通知を連携しました</strong><p>この PC での通知の重複を防ぎます。</p><button className="covo-primary" type="button" onClick={()=>setDone(false)}>閉じる</button></PairSheet>}
  {token&&!paired?<PairSheet close={()=>setToken('')}><strong>Windows 版で番号を確認</strong><NumberPanel token={token}/><p>2 分以内に同じ番号の画面で「番号が一致したので連携」を押してください。</p>
   <a className="covo-primary text-center" href={prefix+token}>{stable?'Covo':'Covo Beta'} を開く</a>
   {publishedWindowsVersion&&<a className="covo-secondary text-center" href={(stable?'covo://pair/':'covo-stable://pair/')+token}>{stable?'Covo Beta':'Covo'} で開く</a>}
   <button className="covo-secondary" type="button" disabled={busy} onClick={()=>void change('desktopStatus')}>連携を確認</button>{note&&<p role="status">{note}</p>}<button type="button" className="covo-secondary" onClick={()=>{setToken('');setNote('')}}>閉じる</button></PairSheet>:
   <button className="covo-secondary" type="button" disabled={busy} onClick={()=>void change(paired?'desktopDetach':'desktopOffer')}>{paired?'このブラウザーの連携を解除':'連携用の番号を発行'}</button>}
  {!token&&note&&<p role="status">{note}</p>}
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
