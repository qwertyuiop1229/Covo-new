import {timelineOwner,activeTabId,positionFor,inDesktop,previewToken,finishTabPreview,parkTab,resumeTab} from '../src/utils/desktopSession';
import {useThreadPolicy} from './useThreadPolicy';
import {dayLabel,messageDay,messageTime,useSwipeReply,useThreadDay} from './thread-gestures';
import {useLocalChatDraft} from '../src/hooks/useLocalChatDraft';
import {nextChatDraftNamespace} from '../src/utils/localChatState';
import {CornerUpLeft,Sticker} from 'lucide-react';
import {releaseAsset} from '../src/utils/appRelease';
import {LegacyHistoryView,type LegacyHistorySource} from '../full-app/legacy-history-view';
import {ThreadScrollbar} from './ThreadScrollbar';
import {ChatLoading} from './ChatLoading';
import {showMentions} from '../full-app/mentions';
import {ServerExpressionsSettings,ServerExpressionText} from './ServerExpressions';
import {parseExpressionToken,expressionKind,type ExpressionScope} from './artClient';
import {SmilePlus,Settings2} from 'lucide-react';
import {Activity,Fragment,useCallback,useMemo} from 'react';
import {Archive,ArrowLeft,AtSign,Hash,TriangleAlert,Users} from 'lucide-react';
import {createDiagnosticReport} from '../src/security/diagnostics';
import {submitNextReport} from '../full-app/actions';
import {SecureMessageSearch,type HistorySource} from './SecureMessageSearch';
import {attachTouchMenus} from './touchMenus';
import {attachQuietScrollbars} from '../src/utils/quietScrollbars';
import {useLayoutEffect,useRef,useState,useEffect} from 'react';
import {createPortal} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {SendHorizontal,X,Download,Paperclip} from 'lucide-react';
import {ChatTimeline,leaveTimeline,type PreviousPage,type JumpOrigin,type TimelineHandle} from './ChatTimeline';
import {AvatarWithStatus} from '../src/components/AvatarWithStatus';
import {AttachmentBatchDraft,AttachmentBatchPicker} from '../src/components/DmAttachmentDraft';
import {AttachmentZoomImage,closePhotoViewer,dismissPhotoBackdrop,useImageZoom} from '../src/components/AttachmentZoomImage';
import {useTransfer,saveFile,type Progress} from './Transfer';
import {AttachmentFile,Outgoing} from './AttachmentFile';
import {attachmentPreviewType} from '../src/utils/attachmentPreview';
import {SafeTextLinks} from '../src/components/SafeTextLinks';
import {useAttachmentSelection} from '../src/hooks/useAttachmentSelection';
import {attachmentMediaKind,attachmentOriginalNotice,prepareAttachmentMedia} from '../src/utils/attachmentMedia';
import {submitOnComposerEnter} from '../src/utils/chatComposer';
import {dmProfileOnDesktop,useIgnoredProfileIds} from '../src/utils/profilePreferences';
import {reactionChoices,decodeSecureMessageAction,encodeSecureMessageAction} from '../src/utils/secureMessageActions';
import {ChatEmojiPicker,ChatEmojiText,EmojiComposer,focusChatComposer,insertChatEmoji} from './ChatEmojiPicker';
import {SecurePins,type PinPageSource,SecureMessageControls,SecureReplyDraft,SecureReplyLink,SecureReactions} from './SecureMessageControls';
import {ReadReceipt} from './ReadReceipt';
import {profileColors} from '../full-app/profile-colors';
import type {User} from '../src/types/covo';
import {attributes,load,useDisplay} from './display';

type Gap={cursor:string;load():Promise<boolean>;forward():Promise<boolean>};
type Row={gap?:Gap,actor?:string,id:string,seq:number,readSeq?:number,mine:boolean,name:string,body:string,reply?:string,read:string[],likes:string[],pinned?:boolean,
 posted?:number,pending?:boolean,duration?:number,bytes?:number,uploading?:string,open?:(signal?:AbortSignal,progress?:Progress)=>Promise<Blob>,thumbnail?:(signal?:AbortSignal)=>Promise<Blob>,remove?:()=>Promise<boolean>,pin?:()=>void,batch?:string,album?:Row[],masks?:[string,number][],react?:(bit:number,on:boolean)=>Promise<boolean>};
type Model={linkCard?:import('../src/security/linkCard').FetchCard,history?:HistorySource,older?:PreviousPage,nameColors?:Record<string,string|undefined>,profiles?:Record<string,Partial<User>|undefined>,loadPins?:PinPageSource,archive?:LegacyHistorySource,backup?:()=>void,retry?:()=>void,decryptFailed?:boolean,recoveryNote?:string,rights?:number,manage?:boolean,epoch?:number,viewScope?:number,art?:ExpressionScope["call"],title?:string,nav?:(name:string)=>void,uid:string,room:string,direct:boolean,me:string,selfName?:string,peer?:{uid:string;name:string;profile?:Partial<User>},readThrough?:number,rows:Row[],locked:boolean,observer:IntersectionObserver,
 send?:(body:string,files:File[],reply?:string,id?:string,attachmentStatus?:true | ((position:number,total:number,percent?:number)=>void))=>Promise<boolean|'pending'|'attachments-sent'>,waiting:boolean,attachmentWarning?:string,waitingFiles?:{name:string,remove:()=>void}[]};
function createAutomaticPreviews(){
 const pending=new Set<()=>Promise<void>>();
 let active=0;
 function start(){
  for(const next of pending){
   if(active>=2)return;
   pending.delete(next);
   active++;
   void next().finally(()=>{active--;start()});
  }
 }
 return (load:()=>Promise<void>)=>{
  pending.add(load);
  start();
  return ()=>{pending.delete(load)};
 };
}
// A retained view may temporarily drop older rows while restoring its cursor.
// Only rows with a live attachment capability may consume a cached blob.
const previewPool=new Map<string,ReturnType<typeof makePreviewCache>>();
// A chat tree may be evicted well before its images. Retain only the bounded
// blob cache, never the old model, DOM or attachment capabilities.
const detachedScopes=new Set<string>();
const recent=new Map<()=>void,number>();
let previewBytes=0;
function createImagePreviewCache(scope:string){
 let cache=previewPool.get(scope);
 if(!cache){cache=makePreviewCache(scope);previewPool.set(scope,cache)}
 detachedScopes.delete(scope);
 cache.refs++;
 return cache;
}
function makePreviewCache(scope:string){
 const entries=new Map<string,{blob:Blob,parked?:string,evict:()=>void}>();
 const positions=new Map<string,number>();
 const pending=new Map<string,{abort:AbortController,task:Promise<Blob|undefined>}>();
 const key=(id:string,small:boolean)=>JSON.stringify([id,small]);
 function remove(slot:string){
  positions.delete(slot);pending.get(slot)?.abort.abort();pending.delete(slot);
  entries.get(slot)?.evict();
 }
 function clear(){
  positions.clear();for(const slot of pending.keys())remove(slot);
  for(const slot of entries.keys())remove(slot);
 }
 window.addEventListener('pagehide',clear);
 window.addEventListener('covo-clear-media',clear);
 return {
  refs:0,
  release(discard=false){
   if(--this.refs)return;
   if(discard||(!entries.size&&!pending.size)){this.dispose();return}
   detachedScopes.add(scope);
   if(detachedScopes.size>16){
    const oldest=detachedScopes.values().next().value!;
    previewPool.get(oldest)?.dispose();
   }
  },
  dispose(){
   detachedScopes.delete(scope);
   window.removeEventListener('pagehide',clear);
   window.removeEventListener('covo-clear-media',clear);
   clear();previewPool.delete(scope);
  },
  position:(id:string)=>positions.get(key(id,false))??0,
  remember(id:string,n:number){
   const slot=key(id,false);
   if(entries.has(slot)&&Number.isFinite(n))positions.set(slot,n);
  },
  get(id:string,small:boolean){
   const entry=entries.get(key(id,small));
   if(entry){recent.delete(entry.evict);recent.set(entry.evict,entry.blob.size)}
   return entry?.blob;
  },
  park(id:string,small:boolean,url:string){
   if(!url)return;
   const entry=entries.get(key(id,small));
   if(!entry||entry.parked)URL.revokeObjectURL(url);
   else entry.parked=url;
  },
  url(id:string,small:boolean,take=false){
   const entry=entries.get(key(id,small));
   if(!entry)return;
   const url=entry.parked;
   if(take)delete entry.parked;
   return url;
  },
  read(id:string,small:boolean,fetch:(signal:AbortSignal)=>Promise<Blob|undefined>){
   const slot=key(id,small),existing=pending.get(slot);
   if(existing)return existing.task;
   const abort=new AbortController();
   const task=Promise.resolve().then(()=>fetch(abort.signal)).then(blob=>{
    if(abort.signal.aborted)throw Error('attachment cancelled');
    if(!blob?.size||blob.size>48*1024*1024)return blob;
    entries.get(slot)?.evict();
    const evict=()=>{
     const item=entries.get(slot);
     if(item?.parked)URL.revokeObjectURL(item.parked);
     positions.delete(slot);entries.delete(slot);recent.delete(evict);previewBytes-=blob.size;
    };
    entries.set(slot,{blob,evict});recent.set(evict,blob.size);previewBytes+=blob.size;
    while(recent.size>512||previewBytes>96*1024*1024)recent.keys().next().value!();
    return blob;
   }).finally(()=>{if(pending.get(slot)?.abort===abort)pending.delete(slot)});
   pending.set(slot,{abort,task});return task;
  },
  remove:(id:string,small:boolean)=>remove(key(id,small)),
  clear
 };
}
function MessageContent({row,observer,image,children}:{row:Row,observer:IntersectionObserver,image:boolean,children:React.ReactNode}){
 const subscribe=useCallback((element:HTMLDivElement|null)=>{
  if(!element||row.mine||!row.seq)return;
  observer.observe(element);
  return ()=>observer.unobserve(element);
 },[observer,row.mine,row.seq]);
 return <div ref={subscribe} data-seq={row.seq} data-id={row.id} data-image-preview={image||undefined}>{children}</div>;
}
function Media({row,queuePreview,imageCache}:{row:Row,queuePreview:ReturnType<typeof createAutomaticPreviews>,imageCache:ReturnType<typeof createImagePreviewCache>}){
 const [url,set]=useState(''),[busy,lock]=useState(false),[broken,fail]=useState(false);
 const transfer=useTransfer(row.body);
 const saving=useRef<AbortController|null>(null);
 useLayoutEffect(()=>()=>{saving.current?.abort();saving.current=null},[]);
 async function downloadOriginal(){
  if(saving.current||!row.open)return;
  const controller=saving.current=new AbortController();
  transfer.start();
  try{
   const file=imageCache.get(row.id,false)??await imageCache.read(row.id,false,signal=>row.open!(signal,transfer.update));
   if(controller.signal.aborted)return;
   if(!file)throw Error('empty');
   saveFile(file,row.body);transfer.finish(true);
  }catch{if(!controller.signal.aborted){transfer.finish(false);fail(true)}}
  finally{if(saving.current===controller)saving.current=null}
 }
 const [thumbnailUrl,setThumbnail]=useState('');
 const [opened,show]=useState(false),[ready,setReady]=useState(false);
 const [awaitingUpload,setAwaitingUpload]=useState(false);
 useEffect(()=>{if(opened&&!dialog.current?.open)dialog.current?.showModal()},[opened]);
 const dialog=useRef<HTMLDialogElement>(null),button=useRef<HTMLButtonElement>(null);
 const request=useRef<{controller:AbortController;automatic:boolean}|null>(null);
 const format=attachmentPreviewType(row.body),image=format?.kind==='image';
 const inlineImage=useRef<HTMLImageElement>(null);
 const gif=/\.gif$/i.test(row.body);
 const [still,freeze]=useState(()=>gif&&matchMedia('(prefers-reduced-motion: reduce)').matches);
 const frame=useRef<HTMLCanvasElement>(null);
 const inlineZoom=useImageZoom(button,inlineImage,image?thumbnailUrl||url:undefined,true);
 const address=useRef(''),smallAddress=useRef('');
 const thumbnailRetryAt=useRef(0);
 const failed=useRef<'automatic'|'manual'|undefined>(undefined);
 function showSource(source:string,small:boolean){
  if(small){smallAddress.current=source;setThumbnail(source)}
  else{address.current=source;set(source)}
 }
 function objectUrl(blob:Blob,small:boolean){
  return URL.createObjectURL(small?blob:blob.slice(0,blob.size,format&&format.kind!=='text'?format.mime:'application/octet-stream'));
 }
 async function decodeSource(blob:Blob,small:boolean,signal:AbortSignal){
  const source=objectUrl(blob,small);
  try{
   const preview=new Image();
   preview.src=source;
   await preview.decode();
   if(!signal.aborted&&button.current?.isConnected)return source;
  }catch{/* The caller can fall back or show the retry control. */}
  URL.revokeObjectURL(source);
 }
 function originalUnavailable(){
  imageCache.remove(row.id,false);
  URL.revokeObjectURL(address.current);
  address.current='';
  set('');show(false);setReady(!!smallAddress.current);
  failed.current='manual';fail(true);
 }
 // The observer outlives the transport session when a tab is parked.
 const activeRow=useRef(row);
 useLayoutEffect(()=>{activeRow.current=row},[row]);
 async function load(automatic=false){
  const row=activeRow.current;
  if(request.current||address.current||!row.open)return;
  const controller=new AbortController();
  const current=request.current={controller,automatic};
  let success=false;
  if(!automatic)transfer.start();
  lock(true);failed.current=undefined;fail(false);setAwaitingUpload(false);
  try{
   if(automatic&&row.thumbnail&&Date.now()>=thumbnailRetryAt.current){
    const thumb=imageCache.get(row.id,true)??await imageCache.read(row.id,true,signal=>row.thumbnail!(signal)).catch(()=>undefined);
    if(controller.signal.aborted||!button.current?.isConnected)return;
    // A preview can be absent during upload or skipped by the storage budget.
    if(!thumb)thumbnailRetryAt.current=Date.now()+15000;
    if(thumb){
     const source=await decodeSource(thumb,true,controller.signal);
     if(source){

      showSource(source,true);
      return;
     }
     if(controller.signal.aborted)return;
    }
    if(thumb)imageCache.remove(row.id,true);
    // A stale or missing preview should never make the original unavailable.
   }
   const cached=image?imageCache.get(row.id,false):undefined;
   const blob=cached??await (image?imageCache.read(row.id,false,signal=>row.open!(signal,automatic?undefined:transfer.update)):row.open(controller.signal,transfer.update));
   if(!blob)throw Error('empty image');
   if(controller.signal.aborted||!button.current?.isConnected)return;

   const source=image&&!cached?await decodeSource(blob,false,controller.signal):objectUrl(blob,false);
   if(!source){if(!controller.signal.aborted)imageCache.remove(row.id,false);throw Error('invalid image')}
   showSource(source,false);
   success=true;
   if(image&&!automatic)show(true);
  }catch(error){if(!controller.signal.aborted){
   failed.current=automatic?'automatic':'manual';
   setAwaitingUpload(error instanceof Error&&error.message==='attachment-pending');
   fail(true);
  }}finally{
   if(request.current===current){if(!automatic)transfer.finish(success);request.current=null;lock(false)}
  }
 }
 useLayoutEffect(()=>{
  if(image&&!document.hidden){
   if(failed.current==='automatic')failed.current=undefined;
   // Reuse the same source across tab switches so the browser can reuse decoded pixels.
   lock(false);
   const original=imageCache.get(row.id,false);
   const small=imageCache.get(row.id,true);
   if(original)showSource(imageCache.url(row.id,false,true)??objectUrl(original,false),false);
   else set('');
   if(small)showSource(imageCache.url(row.id,true,true)??objectUrl(small,true),true);
   else setThumbnail('');
   // The inline image error handler validates reused blobs. Restoring a parked
   // element may not fire a second load event when its URL is unchanged.
   setReady(!!(small||original));
  }
  let timer:number|undefined;
  let cancelQueued:(()=>void)|undefined;
  function cancelScheduled(){
   clearTimeout(timer);
   cancelQueued?.();
   cancelQueued=undefined;
  }
  function cancelAutomatic(){
   cancelScheduled();
   if(request.current?.automatic){
    request.current.controller.abort();
    request.current=null;
    lock(false);
   }
  }
  const io=new IntersectionObserver(entries=>{
   if(document.hidden||!entries.some(e=>e.isIntersecting)){
    cancelScheduled();
    return;
   }
   cancelScheduled();
   if(navigator.onLine===false)return;
   if(!address.current&&!smallAddress.current&&!request.current&&!failed.current)timer=window.setTimeout(()=>{
    if(!document.hidden)cancelQueued=queuePreview(async()=>{if(!document.hidden)await load(true)});
   },450);
  });
  const start=()=>{
   io.disconnect();
   cancelScheduled();
   if(document.hidden){cancelAutomatic();return}
   if(image&&button.current&&!address.current&&!smallAddress.current)io.observe(button.current);
  };
  const reconnect=()=>{
   if(failed.current==='automatic')failed.current=undefined;
   start();
  };
  start();
  document.addEventListener('visibilitychange',start);
  window.addEventListener('online',reconnect);
  window.addEventListener('pagehide',cancelAutomatic);
  window.addEventListener('pageshow',start);
  return ()=>{
   cancelScheduled();io.disconnect();
   document.removeEventListener('visibilitychange',start);
   window.removeEventListener('online',reconnect);
   window.removeEventListener('pagehide',cancelAutomatic);
   window.removeEventListener('pageshow',start);
   request.current?.controller.abort();request.current=null;
   imageCache.park(row.id,false,address.current);
   imageCache.park(row.id,true,smallAddress.current);
   address.current=smallAddress.current='';
  };
 },[]);
 return <div className="min-w-0">
  <div className={image?'covo-preview-frame':undefined}>
  <button ref={button} type="button" className={image?'covo-inline-image':'covo-secondary'} aria-label={'プレビュー '+row.body} aria-busy={busy} data-ready={ready||undefined} disabled={busy||image&&!ready}
   onClick={()=>{if(!url)void load();else if(image)show(true)}}>
   {image?<><span aria-hidden="true" className={"covo-inline-image-placeholder"+(busy?" covo-chat-loading-rows":"")}/>{thumbnailUrl||url?<img ref={inlineImage} data-cached-image={row.id} style={inlineZoom.style} data-wheel-zoom={inlineZoom.animate||undefined} src={thumbnailUrl||url} onLoad={e=>{
     setReady(true);
     if(gif&&frame.current){
      const img=e.currentTarget,ratio=Math.min(1,720/Math.max(img.naturalWidth,img.naturalHeight));
      frame.current.width=Math.max(1,Math.round(img.naturalWidth*ratio));
      frame.current.height=Math.max(1,Math.round(img.naturalHeight*ratio));
      frame.current.getContext('2d')?.drawImage(img,0,0,frame.current.width,frame.current.height);
     }
    }} alt={row.body} onError={()=>{
    imageCache.remove(row.id,!!thumbnailUrl);
    setReady(false);
    if(!thumbnailUrl){
     originalUnavailable();
     return;
    }
    URL.revokeObjectURL(smallAddress.current);smallAddress.current='';setThumbnail('');
    thumbnailRetryAt.current=Infinity;
    if(!address.current)void load(true);
   }}/>:null}{gif&&<canvas ref={frame} hidden={!still} className="cf-still"/>}</>:'プレビュー'}
  </button>
  <button hidden data-file-download="" type="button" onClick={()=>void downloadOriginal()}/>
  {!opened&&transfer.overlay}
  {gif&&ready&&<button type="button" className="cf-gif" aria-label={still?'GIFを再生':'GIFを一時停止'} onClick={()=>{
   if(!still&&frame.current&&inlineImage.current)frame.current.getContext('2d')?.drawImage(inlineImage.current,0,0,frame.current.width,frame.current.height);
   freeze(!still);
  }}>GIF {still?'▶':'Ⅱ'}</button>}
  {broken&&<p role="status">{awaitingUpload?'添付の準備ができていません。':'添付を取得できませんでした。'}{!url&&<button type="button" disabled={busy} onClick={()=>{thumbnailRetryAt.current=0;void load()}}>再試行</button>}</p>}
  </div>
  {url&&image&&opened&&<dialog onClose={()=>show(false)} ref={dialog} className="covo-attachment-preview covo-photo-viewer" aria-label={row.body}
    onCancel={e=>{e.preventDefault();closePhotoViewer(e.currentTarget)}} onClick={dismissPhotoBackdrop}>
   <header className="covo-photo-viewer-header"><h2 className="flex-1 truncate text-sm font-semibold">{row.body}</h2>
    <a className="covo-icon" onClick={()=>{transfer.start();transfer.finish(true)}} href={url} download={row.body} aria-label="表示中のファイルを保存"><Download size={17}/></a>
    <button type="button" autoFocus className="covo-icon" aria-label="プレビューを閉じる" onClick={()=>closePhotoViewer(dialog.current)}><X size={18}/></button></header>
   {transfer.overlay}
   <AttachmentZoomImage source={url} name={row.body} onError={originalUnavailable}/>
  </dialog>}
 </div>
}
function profile(name:string,id=name):User{
 return {id,username:name,displayName:name,...profileColors(id),status:'offline',bio:'',joinedAt:''};
}
function DecryptionNotice({direct}:{direct:boolean}){
 const dialog=useRef<HTMLDialogElement>(null);
 const [report,setReport]=useState<ReturnType<typeof createDiagnosticReport>>();
 const [sending,setSending]=useState(false),[result,setResult]=useState("");
 const request=useRef<AbortController|null>(null),id=useRef("");
 useEffect(()=>()=>request.current?.abort(),[]);
 function open(){
  if(!report){
   const time=new Date().toISOString().slice(0,16)+"Z";
   setReport({...createDiagnosticReport(),errors:[{source:"crypto",code:"decrypt-failed",firstMinute:time,lastMinute:time,count:1}]});
   id.current=crypto.randomUUID();
  }
  dialog.current?.showModal();
 }
 async function send(){
  if(request.current||!report)return;
  const abort=new AbortController();request.current=abort;setSending(true);
  try{await submitNextReport({id:id.current,report},abort.signal);setResult("運営に診断情報を送りました。")}
  catch{if(!abort.signal.aborted)setResult("送信できませんでした。もう一度お試しください。")}
  finally{if(!abort.signal.aborted){request.current=null;setSending(false)}}
 }
 return <>
  <button type="button" className="covo-icon covo-decryption-warning" aria-label="復号できませんでした。詳細を開く" onClick={open}><TriangleAlert size={17}/><span className="hidden sm:inline">復号できませんでした</span></button>
  <dialog className="covo-section covo-decryption-dialog" ref={dialog} aria-label="復号エラーの詳細">
   <h2>復号できませんでした</h2>
   <p>{direct?"この個チャ":"このチャンネル"}の一部のメッセージをこの端末で開けませんでした。</p>
   <p>エラーコード <code>decrypt-failed</code></p>
   {report&&<p>送信する情報は、エラーコード、時刻、アプリのバージョン、OS・ブラウザーの種類と動作環境です。メッセージや暗号鍵は含まれません。</p>}
   {result&&<p role="status">{result}</p>}
   <div className="flex flex-wrap gap-2">
    <button type="button" className="covo-secondary" onClick={()=>dialog.current?.close()}>閉じる</button>
    <button type="button" className="covo-primary" onClick={()=>void send()} disabled={sending||result==="運営に診断情報を送りました。"}>{sending?"送信中…":"診断情報を運営に送る"}</button>
   </div>
  </dialog>
 </>;
}
function HistoryGap({page}:{page:Gap}){
 const ref=useRef<HTMLDivElement>(null);
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  const el=ref.current;
  if(!el||failed)return;
  const root=el.closest('[role=log]');
  const observer=new IntersectionObserver(entries=>{
   const entry=entries.find(item=>item.isIntersecting);
   if(!entry||!root||!el.isConnected)return;
   observer.disconnect();
   const rect=root.getBoundingClientRect();
   const load=entry.boundingClientRect.top>=(rect.top+rect.bottom)/2?page.forward:page.load;
   void load().catch(()=>false).then(ok=>{if(!ok)setFailed(true)});
  },{root,rootMargin:'100px 0px'});
  observer.observe(el);
  return ()=>observer.disconnect();
 },[page.cursor,failed]);
 return <div ref={ref} className="covo-history-start">{failed?<button type="button" onClick={()=>setFailed(false)}>履歴を再試行</button>:'前後のメッセージを取得中…'}</div>;
}
function IgnoredMessage({children}:{children:()=>React.ReactNode}){
 const [open,setOpen]=useState(false);
 return <details className="covo-ignored-message" onToggle={event=>setOpen(event.currentTarget.open)}>
  <summary>無視したユーザーのメッセージを表示</summary>{open&&children()}
 </details>;
}
function Thread({m,painted,imageCache}:{m:Model,painted:()=>void,imageCache:ReturnType<typeof createImagePreviewCache>}){
 const ignoredProfiles=useIgnoredProfileIds(m.uid);
 const peerId=m.direct?m.peer?.uid:undefined;
 const isIgnored=useCallback((row:Row)=>!row.mine&&ignoredProfiles.has(row.actor??peerId??''),[ignoredProfiles,peerId]);
 const searchText=useCallback((row:Row)=>isIgnored(row)?'':row.body,[isIgnored]);
 const [searchDock,setSearchDock]=useState<HTMLElement|null>(null);
 const [profileShown,setProfileShown]=useState(()=>matchMedia('(min-width:1120px)').matches&&dmProfileOnDesktop(m.uid));
 useLayoutEffect(()=>{
  const update=(event:Event)=>{
   const {room,shown,dock}=(event as CustomEvent<{room:string;shown:boolean;dock?:HTMLElement|null}>).detail;
   if(m.room===room){setProfileShown(shown);setSearchDock(dock??null);}
  };
  window.addEventListener('covo-dm-profile-state',update);
  window.dispatchEvent(new CustomEvent('covo-dm-profile-query',{detail:m.room}));
  return ()=>window.removeEventListener('covo-dm-profile-state',update);
 },[m.direct,m.room]);
 const [queuePreview]=useState(createAutomaticPreviews);
 useLayoutEffect(()=>{
  if(m.locked){imageCache.clear();return}
  for(const row of m.rows)if(!row.open){imageCache.remove(row.id,true);imageCache.remove(row.id,false)}
 },[imageCache,m.rows,m.locked]);
 useLayoutEffect(painted,[painted]);
 useEffect(attachTouchMenus,[]);
 const policy=useThreadPolicy(m.uid);
 const removePaused=m.direct?policy?.dmRemove:policy?.channelRemove;
 const scope=useMemo<ExpressionScope|undefined>(()=>m.art&&!policy?.artRead?{server:m.room,uid:m.uid,images:new Map(),call:m.art}:undefined,[m.room,m.uid,m.epoch,m.manage,policy?.artRead]);
 useEffect(()=>{
  if(!scope)return;
  scope.closed=false;
  return ()=>{scope.closed=true;for(const value of scope.images.values())void value.then(url=>{if(url)URL.revokeObjectURL(url)});scope.images.clear()};
 },[scope]);
 const editor=useRef<HTMLDialogElement>(null);
 const [kind,edit]=useState<'emoji'|'sticker'>();
 useEffect(()=>{if(kind&&editor.current&&!editor.current.open)editor.current.showModal()},[kind]);
 
 const prefs=useDisplay(m.uid),scroll=useRef<HTMLDivElement>(null),timeline=useRef<TimelineHandle>(null),input=useRef<HTMLTextAreaElement>(null);
 const displayRoleColor=(color?:string)=>color&&prefs.theme==='light'
  ?`color-mix(in srgb, ${color} var(--covo-role-ink), var(--dc-text-primary))`:color;
 const [typing,setTyping]=useState('');
 useEffect(()=>{
  const people=new Map<string,{name:string,timer:number}>();
  const refresh=()=>setTyping(people.size?[...people.values()].map(x=>x.name).slice(0,2).join('、')+(people.size>2?' ほか'+(people.size-2)+'人':'')+' が入力中…':'');
  refresh();
  const show=(event:Event)=>{
   const e=(event as CustomEvent).detail;
   if(e.account!==m.uid||e.typing!==m.room||!e.name)return;
   clearTimeout(people.get(e.uid)?.timer);
   people.set(e.uid,{name:e.name,timer:window.setTimeout(()=>{people.delete(e.uid);refresh()},6000)});
   refresh();
  };
  window.addEventListener('next-signal',show);
  return ()=>{for(const p of people.values())clearTimeout(p.timer);window.removeEventListener('next-signal',show)};
 },[m.room,m.uid]);
 const [timelineTab,refreshTimeline]=useState(activeTabId);
 useEffect(()=>{
  if(!inDesktop())return;
  const switchTab=()=>{if(scroll.current?.isConnected)refreshTimeline(activeTabId())};
  window.addEventListener('covo-timeline-switch',switchTab);
  return ()=>window.removeEventListener('covo-timeline-switch',switchTab);
 },[]);


 const paused=policy?.send||(m.direct?policy?.dmSend:policy?.channelSend);
 const unavailable=[(m.direct?policy?.dmSeen:policy?.channelSeen)&&'既読送信',removePaused&&'投稿の削除',!m.direct&&policy?.pinList&&'固定一覧',!m.direct&&policy?.activity&&'投稿の反応詳細',!m.direct&&policy?.artRead&&'サーバー素材',m.manage&&policy?.art&&'素材管理',paused&&'メッセージ送信',policy?.attachment&&'添付',(m.direct?policy?.dmReaction:policy?.reaction)&&'リアクション',(m.direct?policy?.dmPins:policy?.pins)&&'固定',policy?.fileGet&&'添付ファイルの取得'].filter(Boolean);
 const enabled=!!m.send&&!m.locked;
 const draftScope=inDesktop()?JSON.stringify([m.direct?"dm":"channel",m.direct?m.epoch:m.viewScope]):undefined;
 const [draft,setDraft,draftStorageFailed,beginDraftSend,draftLoading]=useLocalChatDraft(nextChatDraftNamespace,m.uid,m.room,enabled,draftScope);
 const [reply,answer]=useState<string>(),[busy,setBusy]=useState(false);
 const warn=(message:string)=>{if(message)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid:m.uid,message}}));};
 const signalDraftInput=(cancel:boolean)=>window.dispatchEvent(new CustomEvent('next-input',{detail:{room:m.room,uid:m.uid,cancel}}));
 const editDraft=(value:string)=>{
  if(value===draft)return;
  setDraft(value);
  if(m.send)signalDraftInput(!value.trim());
 };
 useEffect(()=>()=>{window.dispatchEvent(new CustomEvent('next-input',{detail:{room:m.room,uid:m.uid,cancel:true}}))},[m.uid,m.room]);
 const [attachmentStatus,setAttachmentStatus]=useState(''),[attachmentNotice,setAttachmentNotice]=useState(''),[attachmentError,setAttachmentError]=useState('');
 const [sticker,setSticker]=useState<string>();
 const [outgoing,setOutgoing]=useState<Row[]>([]);
 const [failed,setFailed]=useState<{id:string,body:string,reply?:string,stamp:boolean}[]>([]);
 const submittedDrafts=useRef(new Map<string,()=>void>());
 useEffect(()=>{
  if(!failed.length)return;
  const delivered=new Set(m.rows.map(row=>row.id));
  if(failed.some(item=>delivered.has(item.id))){
   for(const item of failed)if(delivered.has(item.id)){
    submittedDrafts.current.get(item.id)?.();
    submittedDrafts.current.delete(item.id);
   }
   setFailed(items=>items.filter(item=>!delivered.has(item.id)));
  }
 },[m.rows,failed]);
 const firstFailed=failed[0];
 const [retracted,setRetracted]=useState<Set<string>>(new Set());
 const [reacting,setReacting]=useState<Map<string,boolean>>(new Map());
 const editing=useRef(new Set<string>());
 const queue=useRef<Promise<unknown>>(Promise.resolve());
 const hold=useRef(false),abort=useRef(new AbortController());
 const prepared=useRef(new Map<string,Awaited<ReturnType<typeof prepareAttachmentMedia>>>());
 const fallbackPending=useRef(false);
 const attachmentDraft=useAttachmentSelection(()=>!hold.current&&!m.waiting&&!m.locked,setAttachmentError,()=>setAttachmentNotice(''),id=>prepared.current.delete(id));
 const {files,original}=attachmentDraft;
 const [transfer,setTransfer]=useState<number[]>([]);
 const sending=transfer.length>0;
 useLayoutEffect(()=>{
  const el=scroll.current;
  if(el&&sending)el.scrollTop=el.scrollHeight;
 },[sending]);
 function notifyOriginal(){
  if(window.dispatchEvent(new CustomEvent('next-system-notice',{cancelable:true,detail:{uid:m.uid,message:attachmentOriginalNotice}})))setAttachmentNotice(attachmentOriginalNotice);
 }
 useLayoutEffect(()=>{
  // Activity preserves refs when a tab is parked. Renew the controller on resume.
  const lifetime=new AbortController();
  abort.current=lifetime;
  return ()=>lifetime.abort();
 },[]);
 const openingRead=useRef(m.readThrough);
 const rows=useMemo(()=>{
  const canonical=new Set(m.rows.map(row=>row.id));
  return [...m.rows,...outgoing.filter(row=>!canonical.has(row.id))].filter(row=>!retracted.has(row.id)).map(row=>{
   const a=m.direct&&!row.open?decodeSecureMessageAction(row.body):undefined;
   return a?.type==='reply'?{...row,reply:a.target,body:a.text}:row;
  });
 },[m.rows,m.direct,outgoing,retracted]);
 useEffect(()=>{
  if(!m.direct&&m.me)return showMentions(m.uid,m.room,m.me,m.rows);
 },[m.rows,m.direct,m.uid,m.me,m.room]);
 const List=m.direct?Fragment:"div";
 const display:Row[]=[];
 const albumIds=new Map<string,string>();
 for(const row of rows){
  if(sending&&row.uploading&&row.mine)continue;
  const prev=display.at(-1);
  const image=(x:Row)=>x.open&&attachmentPreviewType(x.body)?.kind==='image';
  if(prev&&!row.gap&&typeof row.batch==='string'&&row.batch.length===36&&prev.batch===row.batch&&prev.name===row.name&&prev.mine===row.mine&&(openingRead.current===undefined||(prev.seq<=openingRead.current)===(row.seq<=openingRead.current))&&image(row)&&image(prev)&&(prev.album?.length??1)<5){
   (prev.album??=[{...prev}]).push(row);prev.readSeq=Math.max(prev.readSeq??prev.seq,row.seq);albumIds.set(row.id,prev.id);
  }else display.push({...row});
 }
 const [arrival,setArrival]=useState<{id:string;origin?:JumpOrigin}>();
 const request=useRef(0);
 const showTimeline=!!(rows.length>0||m.older||!m.waiting&&!m.decryptFailed);
 const leaving=useRef<Animation|undefined>(undefined);
 useEffect(()=>{
  const el=scroll.current;
  const cancel=()=>{request.current++;leaving.current?.cancel()};
  el?.addEventListener('covo-latest',cancel);
  el?.addEventListener('wheel',cancel,{passive:true});
  el?.addEventListener('pointerdown',cancel);
  return ()=>{cancel();el?.removeEventListener('covo-latest',cancel);el?.removeEventListener('wheel',cancel);el?.removeEventListener('pointerdown',cancel)};
 },[showTimeline]);
 const jump=async(id:string,source?:string)=>{
  const origin=source?{id:albumIds.get(source)??source}:timeline.current?.capture();
  leaving.current?.cancel();
  const ticket=++request.current;
  setArrival(undefined);
  if(byId.has(id)){timeline.current?.jump(albumIds.get(id)??id,false,origin);return}
  if(!m.history)return;
  const viewport=scroll.current;
  const travel=leaving.current=leaveTimeline(viewport?.querySelector('.covo-timeline')??null,-1);
  const [ok]=await Promise.all([m.history.seek(id).catch(()=>false),travel?.finished.catch(()=>{})]);
  travel?.cancel();
  if(ticket!==request.current||abort.current.signal.aborted)return;
  if(ok)setArrival({id,origin});
  else warn('投稿が削除されたか、取得できませんでした。');
 };
 useLayoutEffect(()=>{
  if(!arrival)return;
  if(byId.has(arrival.id))timeline.current?.jump(albumIds.get(arrival.id)??arrival.id,true,arrival.origin);
  else warn('この端末では投稿を表示できません。');
  setArrival(undefined);
 },[arrival]);
 const byId=new Map(rows.map(r=>[r.id,r]));
 const target=reply?byId.get(reply):undefined;
 const batch={...attachmentDraft,qualityLocked:m.waiting,processing:attachmentStatus,notice:''};
 const sendFailed=()=>{
  const message='送信できませんでした。接続と送信状況を確認してください。';
  if(abort.current.signal.aborted)window.dispatchEvent(new CustomEvent('next-send-failed',{detail:{uid:m.uid,message}}));
  else warn(message);
 };
 const enqueue=(work:()=>Promise<void>)=>{
  const lifetime=abort.current;
  queue.current=queue.current.then(async()=>{
   if(lifetime.signal.aborted){sendFailed();return}
   await work();
  });
 };
 function sendText(body:string,parent?:Row,stamp=false,onSent?:()=>void){
  if(!m.send||!body)return;
  const send=m.send,id=crypto.randomUUID();
  if(onSent)submittedDrafts.current.set(id,onSent);
  setOutgoing(current=>[...current,{id,body,reply:parent?.id,pending:true,seq:0,mine:true,name:m.selfName??'自分',read:[],likes:[]}]);
  const payload=m.direct&&parent?encodeSecureMessageAction({type:'reply',target:parent.id,text:body}):body;
  enqueue(async()=>{
   let ok=false;
   try{ok=await send(payload,[],parent?.id,id)===true}catch{}
   setOutgoing(current=>current.filter(row=>row.id!==id));
   if(ok){onSent?.();submittedDrafts.current.delete(id)}
   else{
    if(abort.current.signal.aborted)sendFailed();
    else setFailed(items=>[...items,{id,body,reply:parent?.id,stamp}]);
   }
  });
 }
 function chooseSticker(value:string){
  if(value===sticker)sendSticker();
  else setSticker(value);
  focusChatComposer(input.current);
 }
 function sendSticker(){
  if(!sticker||m.locked||busy)return;
  warn('');sendText(sticker,undefined,true);setSticker(undefined);
  if(!matchMedia('(any-pointer: coarse)').matches)focusChatComposer(input.current);
 }
 function waitingAttachmentDraft(){
  if(busy||!m.waitingFiles?.length)return null;
  return <section aria-label="再開を待っている添付" className="covo-draft-attachments w-full min-w-0">
   <p role="status" className="text-xs text-[var(--dc-text-secondary)]">{m.attachmentWarning||'送信ボタンを押すと添付の送信を再開します。'}</p>
   {m.waitingFiles.map((file,index)=><div className="covo-thread-attachment-retry" key={index}>
    <span className="min-w-0 flex-1 truncate">{file.name}</span>
    <button type="button" className="covo-icon" aria-label={file.name+' の送信を取り消す'} onClick={file.remove}><X size={14}/></button>
   </div>)}
  </section>;
 }
 function stickerDraft(){
  return sticker&&<div className="covo-sticker-draft w-full">
   <button type="button" aria-label="選んだスタンプを送信" onClick={sendSticker} disabled={disabled||m.waiting}>
    {scope?<ServerExpressionText scope={scope} text={sticker}/>:<ChatEmojiText text={sticker}/>}
   </button>
   <button type="button" className="covo-icon" aria-label="スタンプを外す" onClick={()=>setSticker(undefined)}><X size={16}/></button>
  </div>;
 }
 function submit(){
  if(paused||policy?.attachment&&(files.length||m.waiting)||!m.send||hold.current||m.locked||reply&&!target)return;
  const send=m.send,body=draft.trim(),selected=sticker;
  if(!body&&!files.length&&!selected&&!m.waiting)return;
  const clearSentDraft=beginDraftSend();
  warn('');signalDraftInput(true);answer(undefined);setSticker(undefined);
  if(!matchMedia('(any-pointer: coarse)').matches)focusChatComposer(input.current);
  if(!files.length&&!m.waiting){
   sendText(body,target,false,clearSentDraft);
   if(selected)sendText(selected,body?undefined:target,true);
   return;
  }
  hold.current=true;setBusy(true);setTransfer(files.map(()=>0));setAttachmentNotice('');setAttachmentError('');
  enqueue(async()=>{
   const out:File[]=[];
   let usedOriginal=m.waiting&&fallbackPending.current;
   const signal=abort.current.signal;
   const progress=(position:number,total:number,percent=20)=>{
    setAttachmentStatus(`ファイルを送信中 ${position}/${total}`);
    setTransfer(values=>values.map((v,i)=>i===position-1?Math.max(v,percent):v));
   };
   try{
    for(const [index,entry] of files.entries()){
     let item=prepared.current.get(entry.id);
     if(!item||item.original!==original){
      if(!original&&attachmentMediaKind(entry.file))setAttachmentStatus(`圧縮中 ${index+1}/${files.length}`);
      item=await prepareAttachmentMedia(entry.file,original,signal,fraction=>{
       if(!signal.aborted)setTransfer(values=>values.map((v,i)=>i===index?Math.max(v,Math.round(fraction*15)):v));
      });
      prepared.current.set(entry.id,item);
     }
     signal.throwIfAborted();
     usedOriginal||=item.fallback;
     out.push(item.file);
     setTransfer(values=>values.map((v,i)=>i===index?15:v));
    }
    if(out.length)progress(1,out.length);
    const result=await send(body,out,target?.id,undefined,progress);
    fallbackPending.current=result==='pending'&&usedOriginal;
    if(result===true||result==='pending'||result==='attachments-sent'){
     attachmentDraft.clear(result!=='pending');prepared.current.clear();
    }
    if(result===true){
     clearSentDraft();
     if(usedOriginal)notifyOriginal();
     if(selected)sendText(selected,undefined,true);
    }else{
     setDraft(body);answer(target?.id);setSticker(selected);
     if(usedOriginal&&result==='attachments-sent')notifyOriginal();
     if(result!=='pending')warn(result==='attachments-sent'?'添付は送信済みです。本文の送信状況を確認してください。':'送信できませんでした。接続を確認してください。');
    }
   }catch{
    if(signal.aborted){sendFailed();return}
    setDraft(body);answer(target?.id);setSticker(selected);sendFailed();
   }
   finally{hold.current=false;setBusy(false);setTransfer([]);setAttachmentStatus('')}
  });
 }
 async function retract(r:Row){
  if(!r.remove||editing.current.has(r.id))return;
  editing.current.add(r.id);
  setRetracted(current=>new Set(current).add(r.id));
  const ok=await r.remove().catch(()=>false);
  editing.current.delete(r.id);
  setRetracted(current=>{const next=new Set(current);next.delete(r.id);return next});
  if(!ok)warn('送信を取り消せませんでした。');
 }
 const disabled=busy||m.locked||draftLoading||!!paused;
 const canAttach=!policy?.attachment&&!!m.send&&!disabled&&!m.waiting;
 const [fileDrag,setFileDrag]=useState(false);
 const fileDragDepth=useRef(0);
 const clearFileDrag=()=>{fileDragDepth.current=0;setFileDrag(false)};
 useEffect(()=>{if(!canAttach)clearFileDrag()},[canAttach]);
 const isFileDrag=(data:DataTransfer)=>Array.from(data.types).includes('Files');
 const threadView=useRef<HTMLElement>(null);
 useLayoutEffect(()=>{
  const view=threadView.current;
  if(!view)return;
  const paste=(event:ClipboardEvent)=>{
   if(!(event.target instanceof Element)||!event.target.closest('.covo-composer'))return;
   const data=event.clipboardData;
   if(!data)return;
   const files=Array.from(data.files);
   if(!files.length)for(const entry of Array.from(data.items)){
    const file=entry.kind==='file'?entry.getAsFile():null;
    if(file)files.push(file);
   }
   if(!files.length)return;
   event.preventDefault();event.stopPropagation();
   if(canAttach)batch.add(files);
  };
  view.addEventListener('paste',paste,true);
  return ()=>view.removeEventListener('paste',paste,true);
 },[canAttach,batch.add]);
 const dateHeader=useThreadDay(scroll,JSON.stringify([m.uid,m.room]));
 const avatarSize=Math.round(prefs.fontSize*32/15);
 const swipe=useSwipeReply(id=>{answer(id);focusChatComposer(input.current)},!!m.send&&!disabled);
 function authorFor(row:Row){
  if(m.direct&&!row.mine&&peerProfile)return peerProfile;
  const id=row.mine?m.uid:row.actor??row.name;
  return {...profile(row.name,id),...m.profiles?.[id]};
 }
 const searchAuthor=(row:Row)=>m.direct?authorFor(row).displayName:row.name;
 function renderRow(r:Row,tile=false,grouped=false):React.ReactElement{
    const reacts=new Map<string,Set<string>>();
    reactionChoices.forEach((emoji,i)=>{
     const users=new Set((r.masks??[]).filter(([,mask])=>mask&(1<<i)).map(([who])=>who));
     const next=reacting.get(r.id+'/'+i);
     if(next===true)users.add(m.me);
     if(next===false)users.delete(m.me);
     if(users.size)reacts.set(emoji,users);
    });
    const react=async(emoji:string)=>{
     if(m.direct?policy?.dmReaction:policy?.reaction)return;
     const i=reactionChoices.findIndex(e=>e===emoji),key=r.id+'/'+i;
     if(i<0||!r.react||editing.current.has(key))return;
     const on=!reacts.get(emoji)?.has(m.me);
     editing.current.add(key);
     setReacting(current=>new Map(current).set(key,on));
     const ok=await r.react(1<<i,on).catch(()=>false);
     editing.current.delete(key);
     setReacting(current=>{const next=new Map(current);next.delete(key);return next});
     if(!ok)warn('リアクションを更新できませんでした。');
    };
    const parent=r.reply?byId.get(r.reply):undefined;
    const parentAuthor=parent&&authorFor(parent);
    const expression=parent&&parseExpressionToken(parent.body);
    const stamp=expression&&expressionKind(expression.slot)==='sticker';
    const quote=r.reply&&<SecureReplyLink author={parentAuthor?.displayName}
     authorColor={!m.direct&&parentAuthor?displayRoleColor(m.nameColors?.[parentAuthor.id]):undefined} removing={retracted.has(r.reply)}
     preview={parent&&isIgnored(parent)?'無視したユーザーのメッセージ':parent?.open?'添付ファイル':stamp?'スタンプ':parent?.body.replace(/\s+/g,' ').slice(0,180)}
     icon={stamp?<Sticker size={13} aria-hidden="true"/>:undefined}
     avatar={parentAuthor&&<AvatarWithStatus user={parentAuthor} size={16} showStatus={false}/>}
     label="返信元を表示" jump={parent||m.history&&!retracted.has(r.reply)?()=>jump(r.reply!,r.id):undefined}/>;
    const author=authorFor(r);
    const authorId=r.mine?m.uid:r.actor??(m.direct?m.peer?.uid:undefined);
    const roleColor=authorId&&!m.direct?m.nameColors?.[authorId]:undefined;
    const nameColor=displayRoleColor(roleColor);
    const bubbles=prefs.appSettings.bubbleMessageMode;
    const displayName=m.direct?author.displayName:r.name;
    const ignored=isIgnored(r);
    const image=!ignored&&!!r.open&&attachmentPreviewType(r.body)?.kind==='image';
    const visual=image||!!r.open&&attachmentPreviewType(r.body)?.kind==='video';
    const showProfile=(event:React.MouseEvent<HTMLButtonElement>)=>{
     event.currentTarget.dispatchEvent(new CustomEvent('covo-thread-profile',{bubbles:true,composed:true,
      detail:{uid:authorId,rect:event.currentTarget.getBoundingClientRect()}}));
    };
    const avatar=<AvatarWithStatus user={author} size={avatarSize} showStatus={false}/>;
    const avatarControl=authorId?<button type="button" className="covo-thread-profile-trigger" aria-label={author.displayName+'のプロフィールを表示'} onClick={showProfile}>{avatar}</button>:avatar;
    const heading=<header className="covo-message-heading">
     {authorId?<button type="button" className="covo-message-author covo-thread-author-trigger text-sm font-semibold" style={{color:nameColor}} onClick={showProfile}><ChatEmojiText text={displayName} inline/></button>
      :<span className="covo-message-author text-sm font-semibold"><ChatEmojiText text={displayName} inline/></span>}
     {!bubbles&&!r.pending&&!!r.posted&&<time>{messageTime(r.posted)}</time>}
    </header>;
    if(r.album&&!bubbles)return <div data-mine={r.mine} className="covo-message">
     <span className="covo-thread-avatar">{avatarControl}</span>
     <div className="min-w-0 flex-1">{heading}<div className="covo-attachment-album">{r.album.map(file=>renderRow(file,true))}</div></div>
    </div>;
    if(r.album)return <div className="min-w-0">
     {m.direct&&!r.mine?<div data-dm="" data-mine="false" className="covo-message">
      {avatarControl}
      <div className="min-w-0 flex-1 covo-attachment-album">{r.album.map(file=>renderRow(file,true))}</div>
     </div>:<>
      {(!m.direct||prefs.appSettings.bubbleMessageMode)&&<p className="text-sm font-semibold" style={{color:nameColor}}><ChatEmojiText text={displayName} inline/></p>}
      <div className="covo-attachment-album">{r.album.map(file=>renderRow(file,true))}</div>
     </>}
    </div>;
    const content=()=>r.uploading?<span className="covo-thread-attachment-pending">{r.uploading}</span>
     :r.open&&attachmentPreviewType(r.body)?.kind!=='image'?<AttachmentFile key={r.id} row={r} bubbles={bubbles}
       cached={()=>imageCache.get(r.id,false)} position={()=>imageCache.position(r.id)} remember={n=>imageCache.remember(r.id,n)}
       read={(signal,progress)=>imageCache.read(r.id,false,inner=>r.open!(AbortSignal.any([inner,signal]),progress))}
       poster={r.thumbnail?async()=>imageCache.get(r.id,true)??imageCache.read(r.id,true,signal=>r.thumbnail!(signal)):undefined}/>
     :r.open?<Media key={r.id} row={r} queuePreview={queuePreview} imageCache={imageCache}/>
     :<SafeTextLinks message linkCard={ignored||r.pending||policy?.attachment||policy?.fileGet?undefined:m.linkCard} text={r.body}
      renderText={text=>scope?<ServerExpressionText scope={scope} text={text}/>:<ChatEmojiText text={text}/>}/>;
    return <article data-thread-row="" data-grouped={grouped||undefined} data-reply-id={!r.pending&&m.send?r.id:undefined} data-mine={r.mine} data-dm={m.direct?'':undefined} key={r.id} id={'next-'+r.id} tabIndex={-1} className="covo-message min-w-0" style={tile?{padding:0,margin:0}:undefined}>
     {tile?<span hidden/>:<span className="covo-thread-avatar">{avatarControl}</span>}
     {quote&&<div className="covo-thread-quote">{quote}</div>}
     <div className="min-w-0 flex-1" style={tile?{width:"100%",maxWidth:"100%"}:undefined}>
      {(!m.direct||!bubbles)&&!tile&&!grouped&&heading}
      <div className="covo-receipted-content" data-image-preview={visual||undefined}>
       <MessageContent row={r} observer={m.observer} image={visual}>
        {ignored?<IgnoredMessage>{content}</IgnoredMessage>:content()}
       </MessageContent>
       <div className="covo-thread-meta">
        {!r.pending&&r.mine&&<ReadReceipt readers={r.read} profiles={profiles} group={!m.direct}/>}
        {r.pending?<span role="status">送信中</span>:!!r.posted&&(bubbles?<time>{messageTime(r.posted)}</time>:grouped&&<time className="sr-only">{messageTime(r.posted)}</time>)}
       </div>
      </div>
      <SecureReactions reactions={reacts} uid={m.me} busy={!r.react||disabled} toggle={react}/>
     </div>
     <span className="covo-swipe-reply" aria-hidden="true"><CornerUpLeft size={21}/></span>
     {!r.pending&&(m.send||r.remove||r.open)&&<SecureMessageControls reactionPaused={m.direct?policy?.dmReaction:policy?.reaction} busy={busy||m.locked||draftLoading} direct={m.direct} readOnly={!m.send} pinned={!!r.pinned} onPin={(m.direct?policy?.dmPins:policy?.pins)?undefined:r.pin}
      attachmentRemoval={r.open?'storage':undefined} onRetract={!removePaused&&r.remove?()=>void retract(r):undefined}
      onReply={()=>{answer(r.id);focusChatComposer(input.current)}} onReact={react}/>}
    </article>;
 }
 const peerProfile=m.peer?{...profile(m.peer.name,m.peer.uid),...m.peer.profile}:undefined;
 const destination=m.direct?(m.peer?.profile?.displayName?.trim()||m.title||m.peer?.name):m.title;
 const profiles=Object.fromEntries(rows.flatMap(r=>r.read).map(n=>[n,n===m.peer?.uid&&peerProfile?peerProfile:profile(n)]));
 return <div {...attributes(prefs)} className="covo-app-shell covo-thread-surface dc-theme-surface flex flex-col min-w-0" style={{...attributes(prefs).style,height:'100%'}}
  data-server-thread={!m.direct||undefined} data-bubbles={prefs.appSettings.bubbleMessageMode||undefined} data-compact-messages={prefs.appSettings.compactMessageMode||undefined}>
  <main ref={threadView} className="relative covo-surface covo-view flex min-h-0 min-w-0 flex-1 flex-col text-[var(--dc-text-primary)]"
   onDragEnter={event=>{
    if(!isFileDrag(event.dataTransfer))return;
    event.preventDefault();
    if(canAttach){fileDragDepth.current++;setFileDrag(true)}
   }}
   onDragOver={event=>{
    if(!isFileDrag(event.dataTransfer))return;
    event.preventDefault();
    event.dataTransfer.dropEffect=canAttach?'copy':'none';
   }}
   onDragLeave={()=>{
    if(fileDragDepth.current>0&&--fileDragDepth.current===0)setFileDrag(false);
   }}
   onDrop={event=>{
    const files=Array.from(event.dataTransfer.files);
    if(!files.length&&!isFileDrag(event.dataTransfer)){
     if(Array.from(event.dataTransfer.types).some(type=>type==='text/uri-list'||type==='text/html'))event.preventDefault();
     return;
    }
    event.preventDefault();clearFileDrag();
    if(canAttach&&files.length)batch.add(files);
   }}>
   {fileDrag&&canAttach&&<div className="covo-file-drop" aria-hidden="true">
    <span><Paperclip size={18}/>ここにドロップして添付</span>
   </div>}
  {m.manage&&scope&&kind&&<dialog ref={editor} onClose={()=>edit(undefined)} aria-label="サーバーの絵文字とスタンプ" className="covo-section m-auto w-full max-w-xl max-h-[85dvh] overflow-auto text-[var(--dc-text-primary)]">
    <div className="flex gap-2 mb-3"><button className="covo-secondary" aria-pressed={kind==='emoji'} onClick={()=>edit('emoji')}>絵文字</button><button className="covo-secondary" aria-pressed={kind==='sticker'} onClick={()=>edit('sticker')}>スタンプ</button>
    <button className="covo-icon ml-auto" aria-label="閉じる" onClick={()=>editor.current?.close()}><X size={18}/></button></div>
    <ServerExpressionsSettings scope={scope} key={kind} kind={kind} canCreate={!policy?.art&&!!((m.rights??3)&1)} canManage={!policy?.art&&!!((m.rights??3)&2)}/>
  </dialog>}
  <header className="covo-chat-header covo-channel-head flex h-12 shrink-0 items-center gap-2 px-3 md:px-4">
   <button type="button" className="covo-icon" aria-label="フレンドに戻る" onClick={()=>m.nav?.('フレンドに戻る')}><ArrowLeft size={m.direct?21:18}/></button>
   {m.direct?<AtSign size={19} className="shrink-0 text-[var(--dc-text-muted)]"/>:<Hash size={19} className="shrink-0 text-[var(--dc-text-muted)]"/>}
   <h1 className="min-w-0 flex-1 truncate text-[15px] font-bold">{m.title??'一般'}</h1>
   {m.decryptFailed&&<DecryptionNotice direct={m.direct}/>} 
   {m.archive&&!m.locked&&<LegacyHistoryView source={m.archive}/>}
   {m.backup&&<button type="button" className="covo-icon" aria-label="履歴のバックアップ" onClick={m.backup}><Archive size={18}/></button>}
   {!m.direct&&!m.send&&<span className="covo-chip">閲覧のみ</span>}
   {!m.direct&&<button className="covo-icon" aria-label="メンバー管理" onClick={()=>m.nav?.('メンバー管理')}><Settings2 size={18}/></button>}
   {m.manage&&<button disabled={policy?.art||policy?.artRead} className="covo-icon" aria-label="サーバーの絵文字とスタンプ" onClick={()=>edit("emoji")}><SmilePlus size={18}/></button>}
   {(m.direct||m.loadPins&&!policy?.pinList)&&<SecurePins pins={rows.filter(r=>r.pinned).reverse().map(r=>({id:r.id,label:r.name+' · '+r.body}))}
    load={m.loadPins} canJump={id=>byId.has(id)||!!m.history} jump={jump}/>}
   {!m.direct&&<button type="button" aria-label="メンバーリストを表示または非表示" className="covo-icon" aria-expanded={profileShown} onClick={e=>e.currentTarget.dispatchEvent(new CustomEvent('covo-members',{bubbles:true,composed:true}))}><Users size={20}/></button>}
   {m.direct&&m.peer&&<button type="button" className="covo-icon" aria-label="プロフィール表示を切り替える" aria-expanded={profileShown}
    onClick={event=>event.currentTarget.dispatchEvent(new CustomEvent('covo-dm-profile',{bubbles:true,composed:true,detail:event.currentTarget}))}><Users size={18}/></button>}
   {searchDock?createPortal(<SecureMessageSearch docked history={m.history} messages={rows} messageText={searchText} author={searchAuthor} authorProfile={authorFor} jump={jump}/>,searchDock):
    <SecureMessageSearch history={m.history} messages={rows} messageText={searchText} author={searchAuthor} authorProfile={authorFor} jump={jump}/>}
  </header>
  <div className="relative min-h-0 flex-1"><div ref={scroll} {...swipe} tabIndex={-1} role="log" className={m.direct?"covo-history covo-message-list flex h-full w-full flex-col overflow-y-auto p-4":"covo-history h-full overflow-y-auto px-4 py-5 sm:px-7"}>
   <List {...(m.direct?{}:{className:"covo-message-list flex flex-col"})}>
   {showTimeline&&<ChatTimeline key={timelineTab} lines={display} older={m.older} historyComplete={!m.waiting&&!m.decryptFailed&&!m.retry} scroll={scroll} handle={timeline} prefix="next-" initialReadThrough={openingRead.current} roomKey={JSON.stringify([m.uid,m.room])} own={r=>r.mine} render={(r,index)=>{
    const before=display[index-1],after=display[index+1];
    const day=messageDay(r.posted);
    const same=(other:Row|undefined)=>!!other&&!!r.posted&&messageDay(other.posted)===day&&other.mine===r.mine&&
     (m.direct||(other.actor??other.name)===(r.actor??r.name))&&!other.album&&!r.album&&messageTime(other.posted)===messageTime(r.posted);
    const ownContinuation=r.mine&&after?.mine&&!!day&&messageDay(after.posted)===day&&Math.abs((after.posted??0)-(r.posted??0))<=300;
    const continuation=!after?.reply&&!after?.gap&&(ownContinuation?'own':same(after)?'peer':undefined);
    return <div className="covo-thread-entry" data-continuation={continuation||undefined} data-message-day={day||undefined}>
     {r.gap&&<HistoryGap key={r.gap.cursor} page={r.gap}/>}
     {day&&day!==messageDay(before?.posted)&&<div className="covo-day-divider"><span>{dayLabel(day)}</span></div>}
     {renderRow(r,false,same(before)&&!r.reply&&!r.gap)}
    </div>;
   }}/> }
   </List>
   {sending&&<div className="cf-sending">{files.map(({file,id},i)=>transfer[i]<100&&<Outgoing key={id} file={file} percent={transfer[i]}/>)}</div>}
   {attachmentNotice&&<div className="cf-notice" role="status">{attachmentNotice}</div>}
  </div><ThreadScrollbar viewport={scroll} hasTimeline={showTimeline}/><div className="covo-scroll-day-track" aria-hidden="true"><div className="covo-scroll-day" ref={dateHeader}><span /></div></div></div>
  {typing&&<div className="covo-thread-typing" role="status"><span aria-hidden="true"><i/><i/><i/></span><b>{typing}</b></div>}
  {m.recoveryNote&&<p className="mx-4 my-3 text-sm text-[var(--dc-text-secondary)]" role="status">{m.recoveryNote}</p>}
  {m.retry&&<button type="button" className="covo-secondary self-start mx-4 my-2" onClick={m.retry}>もう一度確認</button>}
  {attachmentError&&(m.direct?<p role="alert" className="px-4 py-2 text-sm">{attachmentError}</p>:
   <div className="covo-feedback mx-4 sm:mx-6"><p role="alert">{attachmentError}</p></div>)}
  {m.send&&firstFailed&&<div className="covo-feedback mx-4 sm:mx-6">
   <p role="status">送信できませんでした。接続と送信状況を確認してください。</p>
   <p className="truncate">{firstFailed.stamp?'スタンプ':firstFailed.body}</p>
   <button type="button" className="covo-secondary" disabled={disabled||!!draft||!!sticker||!!reply||!!files.length||m.waiting}
    onClick={()=>{
     if(firstFailed.stamp)setSticker(firstFailed.body);
     else setDraft(firstFailed.body);
     answer(firstFailed.reply);
     submittedDrafts.current.delete(firstFailed.id);
     setFailed(items=>items.slice(1));
     focusChatComposer(input.current);
    }}>入力欄に戻す</button>
   <button type="button" className="covo-secondary" onClick={()=>{
    submittedDrafts.current.get(firstFailed.id)?.();
    submittedDrafts.current.delete(firstFailed.id);
    setFailed(items=>items.slice(1));
   }}>破棄</button>
  </div>}
  {!!unavailable.length&&<div role="status" className="covo-feedback mx-4 my-2 text-sm">{unavailable.join('・')}はメンテナンス中です。</div>}
  {m.send&&draftStorageFailed&&<p role="status" className="covo-feedback">下書きをこの端末に保存できません。入力中の文章を確認してください。</p>}
  {m.send&&<form className="relative covo-composer mx-4 my-4 flex flex-wrap items-end gap-1 sm:mx-6" onSubmit={e=>{e.preventDefault();void submit()}}>
   {reply&&<SecureReplyDraft name={target?.name} cancel={()=>answer(undefined)}/>}
   {stickerDraft()}
   {waitingAttachmentDraft()}
   <AttachmentBatchDraft draft={batch} disabled={disabled}/>
   <AttachmentBatchPicker draft={batch} disabled={disabled||m.waiting||!!policy?.attachment}/>
   <EmojiComposer expressionScope={scope} ref={input} setValue={editDraft} rows={1} enterKeyHint={prefs.appSettings.enterToSend?"send":"enter"} aria-label={m.direct?'メッセージ':'一般のメッセージ'} className="covo-field covo-message-input min-w-0 flex-1" maxLength={reply||files.length?1900:2000}
    onKeyDown={e=>submitOnComposerEnter(e,prefs.appSettings.enterToSend||!!sticker)} value={draft} onChange={e=>editDraft(e.target.value)} disabled={disabled} placeholder={destination ? `${destination} にメッセージ` : 'メッセージを入力'}/>
   <ChatEmojiPicker expressionScope={scope} disabled={disabled} onSticker={chooseSticker} selectedSticker={sticker??null} onEmoji={value=>!!input.current&&insertChatEmoji(input.current,value)}/>
   <button type="submit" className="covo-primary covo-send" aria-label="送信" disabled={disabled||(!files.length&&!draft.trim()&&!sticker&&!m.waiting)||!!reply&&!target}><SendHorizontal size={19} fill="currentColor" aria-hidden="true"/></button>
  </form>}
  </main>
 </div>
}
// A linked stylesheet is detached with its tab. Keep one immutable sheet per
// desktop release, so returning to any parked thread needs no CSS load event.
let desktopStyles:{href:string,sheet:CSSStyleSheet}|undefined;
function useDesktopStyles(shadow:ShadowRoot,link:HTMLLinkElement){
 if(!('adoptedStyleSheets' in shadow))return false;
 try{
  if(desktopStyles?.href!==link.href){
   if(!link.sheet)return false;
   const rules=Array.from(link.sheet.cssRules);
   if(!rules.length||rules.some(rule=>rule.type===CSSRule.IMPORT_RULE))return false;
   const sheet=new CSSStyleSheet();
   sheet.replaceSync(rules.map(rule=>rule.cssText).join('\n'));
   if(sheet.cssRules.length!==rules.length)return false;
   desktopStyles={href:link.href,sheet};
  }
  shadow.adoptedStyleSheets=[desktopStyles.sheet];
  link.remove();
  return true;
 }catch{return false}
}
export function renderThread(log:HTMLElement,m:Model){
 let existing=log as HTMLElement & {viewport?:()=>Element|null,renderThread?:(model:Model)=>void};
 if(existing.renderThread)return existing.renderThread(m);
 // Reattach only after the transport has authorized the room and supplied its new model.
 const scope=(model:Model)=>JSON.stringify([model.uid,model.room,!!model.direct,model.direct?model.epoch:model.viewScope,model.locked]);
 if(!m.locked&&resumeTab(scope(m),log))return (log as typeof existing).renderThread?.(m);
 const host=document.createElement('div');
 host.style.cssText='height:100%;flex:1;min-height:0;position:relative;min-width:0';
 log.hidden=true;log.style.display='none';log.removeAttribute('role');log.after(host);
 const shadow=host.attachShadow({mode:'open'}),link=document.createElement('link'),el=document.createElement('div');
 const loader=document.createElement("div");
 loader.style.cssText="position:absolute;inset:0;background:var(--dc-bg-canvas,#2b2d31);color:var(--dc-text-secondary,#b9bbc1)";
 host.dataset.timelinePending="";
 const placeholder=createRoot(loader);
 const prefs=load(m.uid).appSettings;
 placeholder.render(<ChatLoading bubbles={prefs.bubbleMessageMode} compact={prefs.compactMessageMode} readOnly={!m.send}/>);
 let styled=false,mounted=false;
 const reveal=()=>{if(styled&&mounted){el.style.visibility="";delete host.dataset.timelinePending;placeholder.render(null);loader.hidden=true}};
 const painted=()=>{mounted=true;reveal();if(host.isConnected&&styled)finishTabPreview(owner)};
 el.style.cssText="height:100%;visibility:hidden";
 let latest=m;
 link.onload=()=>{if(!host.isConnected)return;useDesktopStyles(shadow,link);styled=true;existing.renderThread?.(latest)};
 link.onerror=()=>{
  delete host.dataset.timelinePending;
  placeholder.render(<div role="alert" style={{padding:16}}>画面を読み込めませんでした。<button type="button" onClick={()=>location.reload()}>再読み込み</button></div>);
 };
 link.rel="stylesheet";link.href=releaseAsset('/account.css');
 styled=useDesktopStyles(shadow,link);
 if(!styled)shadow.append(link);
 shadow.append(el,loader);
 const panel=log.closest('article')!,list=panel.children[1];
 host.dataset.timeline='true';
 const nav=(name:string)=>name==='フレンドに戻る'&&!panel.dispatchEvent(new Event('covo-back',{bubbles:true,cancelable:true}))?undefined:Array.from(list.querySelectorAll('button')).find(b=>b.textContent===name)?.click();
 const root=createRoot(el);
 const detachScrollbars=attachQuietScrollbars(shadow);
 let owner=activeTabId(),top=0;
 let token=inDesktop()?previewToken(m.uid):undefined;
 shadow.addEventListener('scroll',event=>{
  if(host.isConnected&&host.clientHeight&&event.target instanceof HTMLElement&&event.target.matches('[role=log]'))top=event.target.scrollTop;
 },true);
 let cacheScope=scope(m),imageCache=createImagePreviewCache(cacheScope);
 const preview=()=>({surface:el.querySelector<HTMLElement>('.covo-thread-surface'),top,token,
  source:(id:string)=>imageCache.url(id,true)??imageCache.url(id,false),
  image:(id:string)=>imageCache.get(id,true)??imageCache.get(id,false)});

 const dispose=()=>{imageCache.release();cleanup.disconnect();detachScrollbars();root.unmount();placeholder.unmount()};
 const paint=(model:Model,hidden=false)=>{
  if(scope(model)!==cacheScope){
   const [uid,room,,,locked]=JSON.parse(cacheScope);
   imageCache.release(uid!==model.uid||room===model.room||!!locked||!!model.locked);
   cacheScope=scope(model);imageCache=createImagePreviewCache(cacheScope);
  }
  const thread=<Thread imageCache={imageCache} key={cacheScope} m={{...model,nav}} painted={painted}/>;
  root.render(<Activity mode={hidden?'hidden':'visible'}>{thread}</Activity>);
 };
 const cleanup=new MutationObserver(()=>{
  if(host.isConnected)return;
  cleanup.disconnect();
  delete existing.viewport;delete existing.renderThread;
  if(!mounted||latest.locked||!panel.isConnected||
     !parkTab(owner,scope(latest),attach,dispose,preview)){dispose();return}
  // Detached trees retain component state. Activity disconnects their effects.
  paint(latest,true);
 });
 function attach(next:HTMLElement){
  if(mounted){
   // Only the link fallback needs to wait for styles again.
   styled=shadow.adoptedStyleSheets?.length>0;
   el.dataset.resumed='';
   const viewport=el.querySelector<HTMLElement>('[role=log]');
   if(viewport)viewport.dataset.resumeTop=String(top);
  }
  existing=next;
  existing.hidden=true;existing.style.display='none';existing.removeAttribute('role');
  if(host.previousSibling!==next)next.after(host);
  if(mounted&&link.sheet)styled=true;
  cleanup.observe(document.body,{subtree:true,childList:true});
  existing.viewport=()=>shadow.querySelector('[role="log"]');
  // A resumed tab may have paged beyond the server's newest window.
  // Seek once through the authorized history API before replacing its virtual rows.
  let restore=mounted?positionFor((inDesktop()?owner:'')+'/covo.read.v1.'+JSON.stringify([latest.uid,latest.room])):undefined;
  let seeking=false;
  existing.renderThread=model=>{
   latest=model;
   token=previewToken(model.uid);
   owner=timelineOwner((model.direct?'dm:':'c:')+model.room);
   if(restore&&!model.locked&&model.history&&!model.rows.some(row=>row.id===restore?.id)){
    if(seeking)return;
    seeking=true;
    const id=restore.id;
    void Promise.resolve().then(()=>model.history!.seek(id)).catch(()=>false).then(()=>{
     if(existing!==next||!host.isConnected||!restore)return;
     restore=undefined;
     if(styled)paint(latest);
    });
    return;
   }
   restore=undefined;
   if(styled)paint(model);
  };
 }
 attach(log);
 (log as typeof existing).renderThread?.(m);
}
