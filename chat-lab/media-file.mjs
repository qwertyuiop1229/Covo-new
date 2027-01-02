import {encryptAttachment,decryptAttachment,cleanAttachmentName} from '../src/crypto/dmAttachment.ts';
import {ATTACHMENT_PREVIEW_MAX_BYTES,ATTACHMENT_TAG_BYTES,CHAT_ATTACHMENT_MAX_BYTES,CHAT_ATTACHMENT_BATCH} from '../src/security/attachmentLimits.ts';
const chunk=24*1024*1024;
const prefix='COVO-LAB-FILE/2\n';
const domain=(room,slot,token,total,i)=>JSON.stringify(['lab-parts',room,slot,token,total,i]);
export async function encodeFile(room,slot,file,thumbnail,batch,duration){
 if(!Number.isInteger(slot)||slot<0||slot>=CHAT_ATTACHMENT_BATCH||!file.size||file.size>CHAT_ATTACHMENT_MAX_BYTES)
  throw Error('file size or slot');
 const token=crypto.randomUUID(),parts=[],meta=[];
 for(let offset=0;offset<file.size;offset+=chunk){
  const {ciphertext,metadata}=await encryptAttachment(domain(room,slot,token,file.size,parts.length),
   new File([file.slice(offset,offset+chunk)],file.name));
  parts.push(ciphertext);
  meta.push({bytes:metadata.bytes,iv:metadata.iv,key:metadata.key});
  if(!offset)meta[0].name=metadata.name;
 }
 let thumb,preview;
 if(thumbnail&&thumbnail.size>0&&thumbnail.size<=ATTACHMENT_PREVIEW_MAX_BYTES&&thumbnail.size<file.size){
  const x=await encryptAttachment(domain(room,slot,token,file.size,'preview'),new File([thumbnail],'preview.webp'));
  thumb=x.metadata;preview=x.ciphertext;
 }
 return {parts,preview,text:prefix+JSON.stringify({batch,token,total:file.size,slot,meta,thumb,duration:duration?Math.ceil(duration):undefined})};
}
export function fileInfo(text){
 if(!text.startsWith(prefix))return;
 try{
  const f=JSON.parse(text.slice(prefix.length));
  if(!Number.isSafeInteger(f.total)||f.total<1||f.total>CHAT_ATTACHMENT_MAX_BYTES||
     !Number.isInteger(f.slot)||f.slot<0||f.slot>=CHAT_ATTACHMENT_BATCH||
     !Array.isArray(f.meta)||f.meta.length!==Math.ceil(f.total/chunk)||
     typeof f.token!=='string'||typeof f.meta[0].name!=='string'||
     f.meta.some((m,i)=>m.bytes!==Math.min(chunk,f.total-i*chunk)))return;
  f.meta[0].name=cleanAttachmentName(f.meta[0].name);
  return f;
 }catch{return}
}
const album='COVO-LAB-ALBUM/1\n';
export function albumText(files){
 if(!files.length||files.length>5||files.some((t,i)=>fileInfo(t)?.slot!==i))throw Error('album');
 return album+JSON.stringify(files);
}
export function entries(text){
 if(!text.startsWith(album))return fileInfo(text)?[text]:[];
 try{const arr=JSON.parse(text.slice(album.length));if(albumText(arr)===text)return arr}catch{}
 return [];
}
export const label=text=>text.startsWith(album)?entries(text).map(t=>fileInfo(t).meta[0].name).join(' · ')||'添付を開けません':text.startsWith(prefix)?fileInfo(text)?.meta[0].name??'添付を開けません':text;
export async function openThumb(room,text,bytes){
 const f=fileInfo(text);
 if(!f?.thumb||bytes.byteLength>ATTACHMENT_PREVIEW_MAX_BYTES+ATTACHMENT_TAG_BYTES)throw Error('invalid preview');
 return new Blob([await decryptAttachment(domain(room,f.slot,f.token,f.total,'preview'),f.thumb,bytes)],{type:'image/webp'});
}
export async function openFile(room,text,parts){
 const f=fileInfo(text);
 if(!f||parts.length!==f.meta.length)throw Error('incomplete');
 const output=[];
 for(const [i,m] of f.meta.entries()){
  output.push(await decryptAttachment(domain(room,f.slot,f.token,f.total,i),m,parts[i]));
 }
 return new Blob(output);
}
export async function resumeUpload(media,s,room,id,slot,parts,preview){
 if(![1,2].includes(parts.length))throw Error('invalid part count');
 const status=await media.progress(s,room,id,slot);
 if(status.done)return;
 if(parts.length===1)return media.upload(s,room,id,slot,parts[0],preview);
 let digest;
 if(status.offset){
  digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',parts[0])),b=>b.toString(16).padStart(2,'0')).join('');
  if(status.digest!==digest)throw Error('different prefix');
 }else digest=await media.putPart(s,room,id,slot,0,parts[0],null,preview);
 await media.putPart(s,room,id,slot,1,parts[1],digest);
}
