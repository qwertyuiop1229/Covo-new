import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Download,FileArchive,FileText,File as FileIcon,Music,Play,LoaderCircle,X,Minus,Plus,ChevronLeft,ChevronRight} from 'lucide-react';
import {attachmentPreviewType,readAttachmentText,ATTACHMENT_TEXT_LIMIT} from '../src/utils/attachmentPreview';

type Source={body:string,duration?:number,bytes?:number,open?:(signal?:AbortSignal)=>Promise<Blob>,thumbnail?:(signal?:AbortSignal)=>Promise<Blob>};
const size=(n:number)=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(2)+' MB';
const clock=(n:number)=>Math.floor(n/60)+':'+String(Math.floor(n%60)).padStart(2,'0');
function useSource(blob?:Blob){
 const [url,set]=useState('');
 useLayoutEffect(()=>{
  const address=blob?URL.createObjectURL(blob):'';
  set(address);
  return ()=>{if(address)URL.revokeObjectURL(address)};
 },[blob]);
 return url;
}
export function Outgoing({file,percent}:{file:File,percent:number}){
 const kind=attachmentPreviewType(file.name)?.kind;
 const url=useSource(kind==='image'||kind==='video'?file:undefined);
 return <div className="cf-out" data-media={!!url} role="progressbar" aria-label={'送信中 '+file.name} aria-valuenow={percent||undefined}>
  {url?kind==='video'?<video muted playsInline preload="auto" src={url}/>:<img src={url} alt=""/>:<span>{file.name}</span>}
  <div><svg width="58" height="58" viewBox="0 0 60 60" data-wait={!percent}>
   <circle cx="30" cy="30" r="26" opacity=".3"/><circle cx="30" cy="30" r="26" pathLength="100" strokeDasharray={(percent||24)+' 100'}/>
  </svg><b>{percent?percent+'%':'…'}</b></div>
 </div>
}

type Pdf=import('pdfjs-dist').PDFDocumentProxy;
function DocumentView({blob,name,pdf,close}:{blob:Blob,name:string,pdf:boolean,close:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),canvas=useRef<HTMLCanvasElement>(null);
 const [doc,setDoc]=useState<Pdf>(),[page,turn]=useState(1),[zoom,scale]=useState(100);
 const [text,setText]=useState<ReturnType<typeof readAttachmentText>>(),[error,fail]=useState(false),[busy,wait]=useState(true);
 useLayoutEffect(()=>{dialog.current?.showModal()},[]);
 useEffect(()=>{
  let active=true,task:import('pdfjs-dist').PDFDocumentLoadingTask|undefined;
  (async()=>{
   if(!pdf){
    const value=readAttachmentText(await blob.slice(0,ATTACHMENT_TEXT_LIMIT+1).arrayBuffer());
    if(active){setText(value);wait(false)}
    return;
   }
   const path='/pdf-5.4.624.js';
   const reader:typeof import('pdfjs-dist')=await import(/* @vite-ignore */ path);
   reader.GlobalWorkerOptions.workerSrc='/pdf-worker-5.4.624.js';
   const data=new Uint8Array(await blob.arrayBuffer());
   if(!active)return;
   task=reader.getDocument({data,isEvalSupported:false,useWasm:false,maxImageSize:16777216,enableXfa:false});
   const loaded=await task.promise;
   if(active)setDoc(loaded);
  })().catch(()=>{if(active)fail(true)});
  return ()=>{active=false;void task?.destroy().catch(()=>{})};
 },[blob,pdf]);
 useEffect(()=>{
  if(!doc)return;
  let active=true,render:import('pdfjs-dist').RenderTask|undefined;
  wait(true);
  (async()=>{
   const sheet=await doc.getPage(page),target=canvas.current;
   if(!target||!active)return;
   const {width,height}=sheet.getViewport({scale:1});
   const viewport=sheet.getViewport({scale:Math.min(1550*zoom/100/width,4096/Math.max(width,height),Math.sqrt(8000000/(width*height)))});
   target.width=viewport.width;target.height=viewport.height;
   render=sheet.render({canvas:target,viewport});
   await render.promise;
   if(active){sheet.cleanup();wait(false)}
  })().catch(()=>{if(active)fail(true)});
  return ()=>{active=false;render?.cancel()};
 },[doc,page,zoom]);
 return <dialog className="cf-doc" ref={dialog} aria-label={name} onClose={close}>
  <header><strong dir="auto">{name}</strong>
   {doc&&<div>
    <button aria-label="前のページ" disabled={page<=1} onClick={()=>turn(page-1)}><ChevronLeft/></button>
    {page} / {doc.numPages}
    <button aria-label="次のページ" disabled={page>=doc.numPages} onClick={()=>turn(page+1)}><ChevronRight/></button>
   </div>}
   <div><button disabled={zoom<=50} aria-label="縮小" onClick={()=>scale(zoom-25)}><Minus/></button>
    {zoom}%<button disabled={zoom>=300} aria-label="拡大" onClick={()=>scale(zoom+25)}><Plus/></button>
   </div><button autoFocus aria-label="閉じる" onClick={close}><X/></button>
  </header>
  <section key={page}>
   {error?<p role="alert">表示できません。ファイルを保存して開いてください。</p>:<>
    {busy&&<LoaderCircle className="cf-spin" aria-label="読み込み中"/>}
    {pdf?<canvas ref={canvas} style={{width:zoom+'%',visibility:busy?'hidden':'visible'}}/>:
     <pre style={{fontSize:zoom*.16+'px'}}>{text?.text}{text?.partial&&'\n… 先頭128 KiBのみ表示しています。'}</pre>}
   </>}
  </section>
 </dialog>
}
export function AttachmentFile({row,bubbles,poster:fetchPoster}:{row:Source,bubbles:boolean,poster?:()=>Promise<Blob|undefined>}){
 const name=row.body,format=attachmentPreviewType(name),kind=/\.pdf$/i.test(name)?'pdf':format?.kind;
 const [blob,setBlob]=useState<Blob>(),[poster,setPoster]=useState<Blob>(),[busy,wait]=useState(false);
 const [error,fail]=useState(''),[opened,show]=useState(false),[paused,pause]=useState(true),[duration,time]=useState(typeof row.duration==='number'&&row.duration>0&&row.duration<864000?row.duration:0);
 const [buffering,buffer]=useState(false),[loadingCover,loadCover]=useState(!!fetchPoster);
 const root=useRef<HTMLDivElement>(null),video=useRef<HTMLVideoElement>(null),request=useRef<AbortController|null>(null);
 const url=useSource(blob),cover=useSource(poster),isVideo=kind==='video';
 useEffect(()=>{
  const controller=new AbortController();
  loadCover(!!fetchPoster);
  const observer=new IntersectionObserver(entries=>{
   if(!entries.some(x=>x.isIntersecting))return;
   observer.disconnect();
   if(isVideo&&fetchPoster)void fetchPoster().then(b=>{if(!controller.signal.aborted)setPoster(b)}).catch(()=>{}).finally(()=>{if(!controller.signal.aborted)loadCover(false)});
  });
  if(root.current&&isVideo&&fetchPoster)observer.observe(root.current);
  return ()=>{observer.disconnect();controller.abort()};
 },[!!fetchPoster]);
 useEffect(()=>()=>{request.current?.abort()},[]);
 async function open(save=false){
  if(request.current||!row.open)return;
  const controller=request.current=new AbortController();
  wait(true);if(!save)fail('');
  try{
   const file=blob??await row.open(controller.signal);
   if(controller.signal.aborted)return;
   if(!blob)setBlob(file.slice(0,file.size,format&&'mime' in format?format.mime:'application/octet-stream'));
   if(save){
    const a=document.createElement('a');
    a.href=URL.createObjectURL(file.slice(0,file.size,'application/octet-stream'));a.download=name;
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
   }else{
    show(true);
    if(video.current)void video.current.play().catch(()=>pause(true));
   }
  }catch{if(!controller.signal.aborted)fail('取得できませんでした。もう一度お試しください。')}
  finally{request.current=null;if(!controller.signal.aborted)wait(false)}
 }
 const unsupported=()=>{fail('この端末では再生できません。保存して開いてください。');show(false);buffer(false);pause(true)};
 const download=<button type="button" className="cf-save" disabled={busy} aria-label={'保存する '+name} onClick={()=>void open(true)}><Download size={19}/></button>;
 const label=kind?'プレビュー '+name:'ダウンロード '+name;
 const Icon=kind==='audio'?Music:kind?FileText:/\.(zip|7z|rar|gz)$/i.test(name)?FileArchive:FileIcon;
 return <div className="cf-file" ref={root} data-bubble={bubbles} aria-busy={busy}>
  {isVideo?<div className="cf-film">
   {opened&&url?<video ref={video} controls playsInline autoPlay src={url} poster={cover||undefined} onError={unsupported}
    onLoadedMetadata={e=>time(e.currentTarget.duration)} onPlaying={()=>{pause(false);buffer(false)}} onWaiting={()=>buffer(true)}
    onCanPlay={()=>buffer(false)} onPause={()=>{pause(true);buffer(false)}}/>:cover?<img src={cover} alt=""/>:null}
   <div className="cf-film-title"><strong>{name}</strong>{download}</div>
   {(paused||busy||buffering)&&<button type="button" disabled={busy||buffering} aria-label={label} className="cf-play" onClick={()=>void open()}>
    {busy||buffering||loadingCover&&!opened?<LoaderCircle className="cf-spin"/>:<Play fill="currentColor" strokeWidth={0} size={54}/>}
    {!!duration&&Number.isFinite(duration)&&<span>{clock(duration)}</span>}
   </button>}
  </div>:<>
   <div className="cf-card"><button type="button" aria-label={label} disabled={busy} onClick={()=>void open(!kind)}>
    <span>{busy?<LoaderCircle className="cf-spin"/>:<Icon size={25}/>}</span>
    <div><strong dir="auto" title={name}>{name}</strong><small>{row.bytes?size(row.bytes):''}</small></div>
   </button>{download}</div>
   {opened&&url&&kind==='audio'&&<audio controls autoPlay src={url} onError={unsupported}/>}
   {opened&&blob&&(kind==='pdf'||kind==='text')&&<DocumentView blob={blob} name={name} pdf={kind==='pdf'} close={()=>show(false)}/>}
  </>}
  {error&&<p role="alert">{error}</p>}
 </div>
}
