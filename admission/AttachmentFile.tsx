import {saveFile,useTransfer,type Progress} from './Transfer';
import {MediaPlayer,useApplePlayer} from './MediaPlayer';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Download,FileArchive,FileText,File as FileIcon,Music,LoaderCircle,X,Minus,Plus,ChevronLeft,ChevronRight} from 'lucide-react';
import {attachmentPreviewType,readAttachmentText,ATTACHMENT_TEXT_LIMIT} from '../src/utils/attachmentPreview';

type Source={body:string,duration?:number,bytes?:number,open?:(signal?:AbortSignal,progress?:Progress)=>Promise<Blob>,thumbnail?:(signal?:AbortSignal)=>Promise<Blob>};
const size=(n:number)=>n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(2)+' MB';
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
type Props={row:Source,bubbles:boolean,poster?:()=>Promise<Blob|undefined>,cached?:()=>Blob|undefined,
 read?:(signal:AbortSignal,progress:Progress)=>Promise<Blob|undefined>,position?:()=>number,remember?:(n:number)=>void};
export function AttachmentFile({row,bubbles,poster:fetchPoster,cached,read,position,remember}:Props){
 const name=row.body,format=attachmentPreviewType(name),kind=/\.pdf$/i.test(name)?'pdf':format?.kind;
 const transfer=useTransfer(name);
 const apple=useApplePlayer(),isVideo=kind==='video';
 const [blob,setBlob]=useState<Blob>(),[poster,setPoster]=useState<Blob>(),[busy,wait]=useState(false);
 const [error,fail]=useState(''),[opened,show]=useState(false),[broken,markBroken]=useState(false);
 const root=useRef<HTMLDivElement>(null),request=useRef<AbortController|null>(null);
 const saveRequested=useRef(false);
 const auto=useRef(false),offset=useRef(position?.()??0);
 const url=useSource(blob),cover=useSource(poster);
 const source=useRef({row,read,fetchPoster});
 useLayoutEffect(()=>{source.current={row,read,fetchPoster}});
 async function open(save=false,background=false){
  if(!source.current.row.open)return;
  if(request.current){
   if(save&&!saveRequested.current){saveRequested.current=true;transfer.start()}
   return;
  }
  saveRequested.current=save;
  const controller=request.current=new AbortController();
  let success=false;
  if(!background)transfer.start();
  wait(true);fail('');
  try{
   const {row,read}=source.current;
   const report=(n:number)=>{if(!background||saveRequested.current)transfer.update(n)};
   const file=blob??cached?.()??await (read?read(controller.signal,report):row.open!(controller.signal,report));
   if(controller.signal.aborted||!file)return;
   if(!blob)setBlob(file.slice(0,file.size,format&&'mime' in format?format.mime:'application/octet-stream'));
   if(saveRequested.current){
    saveFile(file,name);
   }else{
    auto.current=!background;
    if(!background)show(true);
   }
   success=true;
  }catch{if(!controller.signal.aborted)fail('取得できませんでした。もう一度お試しください。')}
  finally{if(request.current===controller){if(!background||saveRequested.current)transfer.finish(success);saveRequested.current=false;request.current=null;wait(false)}}
 }
 useEffect(()=>{
  if(!isVideo||blob||!root.current)return;
  let timer=0,active=true,attempt=0;
  async function preview(){
   if(!active||request.current)return;
   // Native controls require a real media URL. Older small clips have no separate cover.
   if(apple||cached?.()){void open(false,true);return}
   const loader=source.current.fetchPoster;
   if(loader){
    const b=await loader().catch(()=>undefined);
    if(!active)return;
    if(b){setPoster(b);return}
    if(++attempt<3){timer=window.setTimeout(preview,attempt*1600);return}
   }
   if(row.bytes&&row.bytes<=2*1024*1024)void open(false,true);
  }
  const observer=new IntersectionObserver(entries=>{
   clearTimeout(timer);
   if(entries.some(x=>x.isIntersecting)&&!poster)timer=window.setTimeout(preview,160);
  });
  observer.observe(root.current);
  return ()=>{active=false;observer.disconnect();clearTimeout(timer)};
 },[isVideo,blob,!!fetchPoster,poster]);
 useLayoutEffect(()=>{
  wait(false);
  return ()=>{auto.current=false;request.current?.abort();request.current=null};
 },[]);
 const unsupported=()=>{fail('この端末では再生できません。保存して開いてください。');markBroken(true)};
 const download=<button type="button" className="cf-save" data-file-download="" hidden={apple} disabled={busy&&!apple} aria-label={'保存する '+name} onClick={()=>void open(true)}><Download size={19}/></button>;
 const label=kind?'プレビュー '+name:'ダウンロード '+name;
 const Icon=kind==='audio'?Music:kind?FileText:/\.(zip|7z|rar|gz)$/i.test(name)?FileArchive:FileIcon;
 return <div className="cf-file" data-apple={apple} ref={root} data-bubble={bubbles} aria-busy={busy}>
  {apple&&isVideo&&!broken&&download}
  {isVideo&&!broken?<MediaPlayer video name={name} src={url} cover={cover} progress={transfer.overlay} loading={busy} playOnLoad={auto.current}
   position={offset.current} remember={n=>{offset.current=n;remember?.(n)}} download={download} load={()=>void open()} unsupported={unsupported}/>:<>
   <div className="cf-card"><button type="button" aria-label={broken?name:label} disabled={busy} onClick={()=>void open(!kind||broken)}>
    <span><Icon size={25}/></span>
    <div><strong dir="auto" title={name}>{name}</strong><small>{row.bytes?size(row.bytes):''}</small></div>
   </button>{download}{transfer.overlay}</div>
   {opened&&url&&kind==='audio'&&!broken&&<MediaPlayer video={false} src={url} name={name} cover="" loading={busy} playOnLoad={auto.current}
    download={null} load={()=>void open()} position={offset.current} remember={n=>{offset.current=n;remember?.(n)}} unsupported={unsupported}/>}
   {opened&&blob&&(kind==='pdf'||kind==='text')&&<DocumentView blob={blob} name={name} pdf={kind==='pdf'} close={()=>show(false)}/>}
  </>}
  {error&&<p role="alert">{error}{apple&&isVideo&&!broken&&<button type="button" onClick={()=>void open(false,true)}>再試行</button>}</p>}
 </div>
}
