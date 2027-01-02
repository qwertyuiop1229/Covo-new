import {encodeFile,openFile,openThumb,fileInfo} from './media-file.mjs';
import {attachmentMediaKind,createAttachmentThumbnail} from '../src/utils/attachmentMedia.ts';
const max=48*1024*1024;
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const imageType=name=>({__proto__:null,png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'})[name.split('.').pop().toLowerCase()];
function preview(root,blob,name){
 const type=imageType(name);
 const url=URL.createObjectURL(blob.slice(0,blob.size,type??'application/octet-stream'));
 if(type){
  const image=document.createElement('img');
  image.style.cssText='display:block;max-width:100%;max-height:32dvh;object-fit:contain;border-radius:12px';
  image.alt=name;image.src=url;root.append(image);
 }
 const link=document.createElement('a');link.download=name;link.href=url;link.textContent='保存する';link.onclick=e=>e.stopPropagation();root.append(link);
 const observer=new MutationObserver(()=>{
  if(!link.isConnected){URL.revokeObjectURL(url);observer.disconnect()}
 });
 observer.observe(document.body,{childList:true,subtree:true});
}
// The vault encrypts the manifest and commits it atomically with already
// encrypted file parts. The application serializes updates across tabs.
export async function attachmentPicker(s,hint,action){
 const input=document.createElement('input'),tray=document.createElement('div');
 const rich=!!s.input.closest('article')?.renderThread;
 if(rich){s.input.form.style.display='none';s.input.removeAttribute('aria-label');s.input.form.querySelector('button').textContent=''}
 input.type=rich?'hidden':'file';input.multiple=true;input.hidden=true;input.setAttribute('aria-label','添付ファイル');
 tray.style.cssText='display:flex;gap:8px;overflow-x:auto;max-width:100%';
 const warning=document.createElement('p');
 warning.setAttribute('aria-live','polite');warning.hidden=true;
 s.warn=text=>{s.attachmentWarning=text;warning.textContent=text;warning.hidden=rich||!text};
 const form=s.input.form;form.before(warning,tray,input);
 const button=document.createElement('button');button.type='button';button.textContent='＋';button.onclick=()=>input.click();form.append(button);button.setAttribute('aria-label','ファイルを添付');
 button.style.cssText='width:40px;flex:none';form.prepend(button);s.input.style.minWidth='0';
 const queue='outgoing/'+s.room;
 let token;
 s.checkpoint=async parts=>{
  const stored=await s.local.get(queue);
  if((stored?.token??null)!==(token??null))throw Error('changed tab');
  if(!s.files.length){await s.local.save(queue,null,null);token=null;return}
  token=crypto.randomUUID();
  const files=s.files.map(({attempt,attemptId,next,post,data,index})=>({attempt,attemptId,next,post,index,text:data.text}));
  await s.local.save(queue,{token,files,epoch:s.epoch},parts);
 };
 s.files=[];s.input.hasFiles=()=>s.files.length>0;
 function draw(){
  if(!s.files.length)s.warn('');
  tray.replaceChildren();button.disabled=!!token||s.files.length>=5;s.input.required=!s.files.length;
  tray.hidden=rich;
  tray.style.display=rich?'none':'flex';
  if(rich)return;
  for(const entry of s.files){
   const row=document.createElement('div');row.style.cssText='flex:0 0 120px;font-size:12px;overflow-wrap:anywhere;margin:6px 0';row.textContent=entry.file.name;
   tray.append(row);
   if(!rich&&imageType(entry.file.name)&&entry.file instanceof Blob)preview(row,entry.file,entry.file.name);
   action(row,token?'送信待ちから外す':'外す',async()=>{
    if(!s.files.includes(entry))return;
    s.files.splice(s.files.indexOf(entry),1);
    if(token)await s.checkpoint();
    draw();
   });
  }
 }
 input.onchange=()=>{
  const list=Array.from(input.files);input.value='';
  if(list.length+s.files.length>5||list.some(f=>!f.size||f.size>max)){hint.textContent='一度に5件まで、1件あたり48 MiBまでのファイルを選んでください。';return}
  s.files.push(...list.map(file=>({file})));draw();
 };
 s.draw=draw;
 const stored=await s.local.get(queue);
 if(stored){
  token=stored.token;
  if(stored.epoch!==s.epoch){
   await s.checkpoint();
   hint.textContent='参加状況が変わったため添付の再送を停止しました。';
   return;
  }
  const parts=await s.local.parts(queue);
  s.files=stored.files.map(f=>({...f,resumePart:!!f.post,data:{text:f.text,parts:parts[f.index],preview:parts.previews?.[f.index]},
   file:{name:fileInfo(f.text).meta[0].name}}));
  s.warn('送信途中の添付があります。確認して送信を押すと続きから再開します。');
  draw();
 }
}
export async function upload(s,call,publish,live){
 if(!s.files.length)return;
 s.warn?.('');
 const chunks=[],batch=crypto.randomUUID(),signal=AbortSignal.timeout(5000);
 // Keep the original array of parts readable by earlier clients after a reload.
 chunks.previews=[];
 for(const [i,f] of s.files.entries()){
  f.index=i;
  if(!f.data){
   const thumbnail=await createAttachmentThumbnail(f.file,signal,seconds=>{f.duration=seconds}).catch(()=>undefined);
   if(!live())throw Error('removed');
   if(attachmentMediaKind(f.file)==='video')f.previewBlob=thumbnail;
   f.data=await encodeFile(s.room,i,f.file,thumbnail,batch,f.duration);
  }
  chunks.push(f.data.parts);
  if(f.data.preview)chunks.previews[i]=f.data.preview;
 }
 await s.checkpoint(chunks);s.draw();
 const total=s.files.length;
 while(s.files.length){
  const f=s.files[0];
  const progress=percent=>s.attachmentProgress?.(total-s.files.length+1,total,percent);
  progress(25);

  if(!f.post){await publish(f.data.text,f);await s.checkpoint()}
  if(!live()||!s.lines.some(x=>x.id===f.post.id))throw Error('removed');
  for(let i=f.next??0;i<f.data.parts.length;i++){
   const part=f.data.parts[i];
   const fields={room:s.room,epoch:s.epoch,id:f.post.id,part:i,digest:await digest(part)};
   const ready=f.resumePart&&(await call('file',{cmd:'status',...fields})).ready===true;
   if(!live())throw Error('removed');
   // A lost response can leave the part committed remotely and unconfirmed here.
   f.resumePart=true;
   if(!ready)await call('file',{cmd:'put',...fields},undefined,part);
   f.next=i+1;progress(30+Math.round(65*f.next/f.data.parts.length));await s.checkpoint();
   f.resumePart=false;
  }
  if(f.data.preview&&live()){
   const part=f.data.preview;
   const hash=await digest(part);
   await call('file',{cmd:'put',room:s.room,epoch:s.epoch,id:f.post.id,part:-1,digest:hash},AbortSignal.timeout(5000),part).catch(()=>{});
  }
  if(f.file instanceof Blob){
   // An edge can briefly miss freshly written KV objects. Reuse the
   // sender's file once the original upload has been confirmed.
   const recent=s.recentAttachments??=new Map();
   recent.set(f.post.id,{file:f.file,preview:f.previewBlob,epoch:s.epoch,until:Date.now()+300000});
   let bytes=[...recent.values()].reduce((total,entry)=>total+entry.file.size,0);
   for(const [id,entry] of recent){
    if(bytes<=max&&entry.until>Date.now()&&entry.epoch===s.epoch)break;
    recent.delete(id);bytes-=entry.file.size;
   }
  }
  progress(100);s.lastFile=f.post.id;s.files.shift();await s.checkpoint();s.draw();
 }
}
export function attachmentView(item,l,s,call,live){
 const info=fileInfo(l.payload);
 if(!info)return;
 const button=document.createElement('button'),panel=document.createElement('div');
 button.type='button';button.textContent='プレビュー';item.append(button,panel);
 button.onclick=async e=>{
  e.stopPropagation();
  if(panel.childNodes.length){panel.replaceChildren();button.textContent='プレビュー';return}
  button.disabled=true;button.textContent='開いています…';
  try{
   const parts=[];
   for(let i=0;i<info.meta.length;i++)parts.push(await call('file',{cmd:'get',room:s.room,epoch:s.epoch,id:l.id,part:i}));
   const blob=await openFile(s.room,l.payload,parts);
   if(!live()||!panel.isConnected)return;
   preview(panel,blob,l.body);button.textContent='閉じる';
  }catch{button.textContent='開けませんでした。再試行'}
  finally{button.disabled=false}
 };
}

const downloadsInProgress=new WeakMap();
async function readAttachmentPart(call,fields,signal){
 for(const wait of [0,1000,2500,6000]){
  signal.throwIfAborted();
  if(wait)await new Promise((resolve,reject)=>{
   const done=()=>{signal.removeEventListener('abort',abort);resolve()};
   const timer=setTimeout(done,wait);
   function abort(){clearTimeout(timer);reject(signal.reason)}
   signal.addEventListener('abort',abort,{once:true});
  });
  try{return await call('file',{cmd:'get',...fields,availability:true},signal)}
  catch(error){if(error.message!=='attachment-pending'||wait===6000)throw error}
 }
}

function recentAttachment(s,id){
 const entry=s.recentAttachments?.get(id);
 if(entry&&entry.epoch===s.epoch&&entry.until>Date.now())return entry.file;
 s.recentAttachments?.delete(id);
}
// Parse encrypted file metadata once per rendered row, including album entries.
export function attachmentFields(s,line,call,valid,payload=line.payload){
 const info=payload?fileInfo(payload):undefined;
 const uploading=uploadingAttachment(s,line.id);
 if(!info)return {uploading};
 const source={payload,id:line.id};
 return {batch:info.batch,duration:info.duration,bytes:info.total,uploading,
  open:downloadFor(s,source,call,valid,false,info),
  thumbnail:info.thumb?downloadFor(s,source,call,valid,true,info):undefined};
}
export function downloadFor(s,line,call,valid,small=false,info=fileInfo(line.payload)){
 if(!info||small&&!info.thumb)return;
 if(small&&recentAttachment(s,line.id)&&!s.recentAttachments.get(line.id).preview)return;
 const epoch=s.epoch;
 const key=JSON.stringify([epoch,line.id,info.token,small]);
 return async(signal,onProgress)=>{
  const check=()=>{if(!valid()||s.epoch!==epoch||!s.lines.some(row=>row.id===line.id))throw Error('membership')};
  signal?.throwIfAborted();
  check();
  const original=recentAttachment(s,line.id);
  const local=small?(original&&s.recentAttachments.get(line.id).preview):original;
  if(local)return local;
  let downloads=downloadsInProgress.get(s);
  if(!downloads)downloadsInProgress.set(s,downloads=new Map());
  let job=downloads.get(key);
  if(!job){
   const controller=new AbortController();
   const run={controller,users:0,result:null,listeners:new Set(),fraction:0};
   downloads.set(key,run);
   run.result=(async()=>{
    if(small){
     const timeout=setTimeout(()=>controller.abort(new DOMException('Request timeout','TimeoutError')),5000);
     try{
      const bytes=await call('file',{cmd:'get',room:s.room,epoch,id:line.id,part:-1,availability:true},controller.signal);
      controller.signal.throwIfAborted();
      check();
      return bytes?openThumb(s.room,line.payload,bytes):undefined;
     }finally{clearTimeout(timeout)}
    }
    const parts=[];
    let completed=0;
    const onBytes=n=>{
     const fraction=Math.min(.99,(completed+n)/(info.total+16*info.meta.length));
     if(fraction<=run.fraction)return;
     run.fraction=fraction;
     for(const listener of run.listeners)listener(fraction);
    };
    for(let i=0;i<info.meta.length;i++){
     controller.signal.throwIfAborted();
     check();
     const timeout=setTimeout(()=>controller.abort(new DOMException('Request timeout','TimeoutError')),90000);
     try{parts.push(await readAttachmentPart(call,{room:s.room,epoch,id:line.id,part:i,onBytes},controller.signal));completed+=parts[i].byteLength}
     finally{clearTimeout(timeout)}
    }
    controller.signal.throwIfAborted();
    check();
    return openFile(s.room,line.payload,parts);
   })().finally(()=>{if(downloads.get(key)===run)downloads.delete(key)});
   job=run;
  }
  job.users++;
  if(onProgress){job.listeners.add(onProgress);onProgress(job.fraction)}
  let released=false;
  const release=()=>{
   if(released)return;
   released=true;
   job.listeners.delete(onProgress);
   if(--job.users===0&&downloads.get(key)===job){
    downloads.delete(key);
    job.controller.abort();
   }
  };
  signal?.addEventListener('abort',release,{once:true});
  try{
   const blob=await job.result;
   signal?.throwIfAborted();
   check();
   return blob;
  }finally{
   signal?.removeEventListener('abort',release);
   release();
  }
 };
}
export function attachmentPending(s,valid,run){
 const files=s.files??[];
 return {
  attachmentWarning:s.attachmentWarning,
  waiting:files.length>0,
  waitingFiles:files.map(entry=>({name:entry.file.name,remove:()=>run(async()=>{
   if(!valid()||!s.files.includes(entry))return;
   s.files.splice(s.files.indexOf(entry),1);
   await s.checkpoint();
   s.draw();
   s.repaint?.();
  })}))
 };
}
export function uploadingAttachment(s,id){
 if(s.files?.some(f=>(f.post?.id??f.attempt?.id??f.attemptId)===id))
  return s.attachmentWarning?'添付の送信待ち':'添付を送信中';
}
export function sender(s,valid,run,refresh){
 const input=s.input,epoch=s.epoch,since=s.since;
 return async(body,files,reply,id,attachmentStatus)=>{
  let success=false,hadAttachments=false;
  await run(async()=>{
   if(!valid()||!input.isConnected||input!==s.input||s.since!==since||input.disabled)return;
   if((files.length||s.files.length)&&s.epoch!==epoch)return;
   if(reply&&!s.lines.some(l=>l.id===reply))return;
   if(files.length){
    if(s.files.length||files.length>5||files.some(f=>!f.size||f.size>48*1024*1024))return;
    s.files=files.map(file=>({file}));
   }
   s.reply=reply;s.replyExpired=false;
   hadAttachments=s.files.length>0;
   if(typeof attachmentStatus==='function')s.attachmentProgress=attachmentStatus;
   try{await input.publish(body,id);success=!id||s.lines.some(line=>line.id===id)}
   finally{delete s.attachmentProgress;if(valid())refresh()}
  });
  if(success||!hadAttachments||attachmentStatus!==true&&typeof attachmentStatus!=='function')return success;
  return s.files.length?'pending':'attachments-sent';
 }
}
