import {getPrefix,savePrefix,forgetPrefix} from './transfers.mjs';
import {entries,fileInfo,openFile,openThumb} from './media-file.mjs';
const previews=new Map();
const alertTag=async scope=>'lab-'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(scope))),b=>b.toString(16).padStart(2,'0')).join('')+'-';
export async function pruneAlerts(scope,live){
 if(!('Notification' in window)||Notification.permission!=='granted'||!navigator.serviceWorker)return;
 try{
  const registration=await navigator.serviceWorker.getRegistration();
  if(!registration)return;
  const prefix=await alertTag(scope);
  for(const item of await registration.getNotifications())
   if(item.tag.startsWith(prefix)&&!live.has(Number(item.tag.slice(prefix.length))))item.close();
 }catch{/* Alerts cannot gate a protected transcript. */}
}
function revoke(url){
 for(const element of document.querySelectorAll('img,video,audio,source,a')){
  if(element.src===url){
   element.pause?.();element.removeAttribute('src');element.load?.();element.remove();
  }else if(element.href===url)element.removeAttribute('href');
 }
 clearTimeout(previews.get(url)?.timer);
 URL.revokeObjectURL(url);
 previews.delete(url);
}
export function pruneUrls(scope,seqs){
 for(const [url,item] of previews)if(!scope||item.scope===scope&&(!seqs||seqs.includes(item.seq))){
  revoke(url);
 }
}
export function browserAssets(exclusive,sync,generation,line){
 const pending=new Map();
 return {
 openAttachment(scope,seq,index=0,small=false){
  const key=JSON.stringify([scope,seq,index,small,generation()]);
  if(!pending.has(key))pending.set(key,this.load(scope,seq,index,small).finally(()=>pending.delete(key)));
  return pending.get(key);
 },
 async load(scope,seq,index,small){
  const ticket=generation();
  // Cold reads already verify access on both sides of every KV fetch.
  // Recheck before showing a cached preview as well as after decryption.
  const item=await exclusive(scope,()=>line(scope,seq));
  if(!item)throw Error('gone');
  const text=entries(item.text)[index];
  if(!text)throw Error('gone');
  const meta=fileInfo(text);
  const lightweight=!!(small&&meta?.thumb);
  const tag=JSON.stringify([scope,item.id,meta.slot,lightweight]);
  if(!meta)throw Error('invalid metadata');
  if(document.hidden||ticket!==generation())throw Error('interrupted');
  for(const [url,entry] of previews){
   if(entry.scope===scope&&entry.seq===seq&&entry.id===tag){
    if(entry.expires>Date.now()){
     const live=await exclusive(scope,()=>sync(scope));
     if(ticket!==generation()||document.hidden||!live.seqs.includes(seq)||!previews.has(url)||entry.expires<=Date.now())throw Error('gone');
     return url;
    }
    revoke(url);
   }
  }
  const parts=[];
  let expires=Infinity;
  if(lightweight){
   const r=await fetch('/media/'+encodeURIComponent(item.id)+'/'+meta.slot+'/-1',{cache:'no-store'});
   const expiry=Number(r.headers.get('X-Lab-Expires'));
   if(!r.ok||!Number.isSafeInteger(expiry)||expiry<=Date.now())throw Error('gone');
   const thumb=await openThumb(JSON.parse(scope)[2],text,await r.arrayBuffer());
   if(ticket!==generation())throw Error('interrupted');
   return this.preview(scope,seq,thumb,tag,expiry);
  }
  const prefix=meta.meta.length===2?await getPrefix(tag).catch(()=>null):null;
  for(let i=0;i<meta.meta.length;i++){
   if(!i&&prefix?.tag===tag&&prefix.expires>Date.now()){
    parts.push(prefix.raw);expires=prefix.expires;continue;
   }
   const response=await fetch('/media/'+encodeURIComponent(item.id)+'/'+meta.slot+'/'+i,{cache:'no-store'});
   if(!response.ok){if(response.status<500)await forgetPrefix(tag);throw Error('gone')}
   const raw=await response.arrayBuffer();
   if(raw.byteLength!==meta.meta[i].bytes+16)throw Error('incomplete');
   if(ticket!==generation()||document.hidden)throw Error('interrupted');
   expires=Math.min(expires,Number(response.headers.get('X-Lab-Expires')));
   if(!Number.isSafeInteger(expires)||expires<=Date.now())throw Error('gone');
   if(!i&&meta.meta.length===2)await savePrefix(scope,seq,tag,raw,expires).catch(()=>{});
   parts.push(raw);
  }
  if(meta.meta.length===2)await forgetPrefix(tag);
  const blob=await openFile(JSON.parse(scope)[2],text,parts);
  if(ticket!==generation())throw Error('interrupted');
  return this.preview(scope,seq,blob,tag,expires);
 },
 preview(scope,seq,bytes,id,expires){
  const ticket=generation();
  return exclusive(scope,async()=>{
   const result=await sync(scope);
   if(ticket!==generation()||document.hidden||!result.seqs.includes(seq))throw Error('gone');
   if(expires&&expires<=Date.now())throw Error('gone');
   const blob=bytes instanceof Blob?bytes:new Blob([new Uint8Array(bytes)]);
   while(previews.size&&(previews.size>=8||Array.from(previews.values()).reduce((n,p)=>n+p.size,blob.size)>64*1024*1024)){
    const url=previews.keys().next().value;
    revoke(url);
   }
   const url=URL.createObjectURL(blob);
   previews.set(url,{scope,seq,id,expires,size:blob.size});
   if(expires){
    const timer=setTimeout(()=>{if(previews.has(url))revoke(url)},Math.max(0,expires-Date.now()));
    previews.get(url).timer=timer;
   }
   return url;
  });
 },
 alert(scope,seq){
  return exclusive(scope,async()=>{
   if(!(await sync(scope)).seqs.includes(seq))return false;
   const reg=await navigator.serviceWorker.getRegistration();
   if(!reg||Notification.permission!=='granted')return false;
   await reg.showNotification('Covo Lab',{tag:await alertTag(scope)+seq,silent:true});
   return true;
  });
 }
 };
}
