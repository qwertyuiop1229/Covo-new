import {openDB} from 'idb';
import {resumeUpload} from './media-file.mjs';
// Share the transaction with the encrypted ratchet; store only opaque parts.
export const ready=openDB('covo-40g',2,{upgrade(db){
 for(const name of ['vault','jobs','parts','download'])if(!db.objectStoreNames.contains(name))db.createObjectStore(name);
}});
const prefix=(scope,id)=>JSON.stringify([scope,id]);
const ttl=3*86400000;
async function drop(tx,key){
 const job=await tx.objectStore('jobs').get(key);
 if(job)for(let i=0;i<job.count;i++)await tx.objectStore('parts').delete([key,i]);
 await tx.objectStore('jobs').delete(key);
}
export async function discard(scope,seqs){
 const db=await ready;
 const tx=db.transaction(['jobs','parts','download'],'readwrite');
 const matches=x=>x.expires<=Date.now()||x.scope===scope&&(!seqs||seqs.includes(x.seq));
 const saved=await tx.objectStore('download').get('last');
 if(saved&&matches(saved))await tx.objectStore('download').delete('last');
 for(const job of await tx.objectStore('jobs').getAll())if(matches(job))await drop(tx,job.key);
 await tx.done;
}
export async function savePrefix(scope,seq,tag,raw,expires){
 const db=await ready;
 await db.put('download',{scope,seq,tag,raw,expires:Math.min(expires,Date.now()+ttl)},'last');
}
export async function getPrefix(tag){
 const db=await ready;
 const data=await db.get('download','last');
 if(data?.tag===tag&&data.expires>Date.now())return data;
}
export async function forgetPrefix(tag){
 const tx=(await ready).transaction('download','readwrite');
 if((await tx.store.get('last'))?.tag===tag)await tx.store.delete('last');
 await tx.done;
}
export async function stage(scope,id,seq,album){
 await discard(scope,[]);
 const tx=(await ready).transaction(['jobs','parts'],'readwrite',{durability:'strict'});
 await writeJob(tx,scope,id,seq,album);await tx.done;
}
export async function writeJob(tx,scope,id,seq,{slots,previews=[]}){
 if(!Number.isSafeInteger(seq)||seq<0||!slots.length||slots.length>5||slots.some((parts,i)=>
   !parts.length||parts.length>2||parts.some(p=>!(p instanceof ArrayBuffer)||p.byteLength>25165840)||
   previews[i]&&(!(previews[i] instanceof ArrayBuffer)||previews[i].byteLength>32784)))throw Error('invalid transfer');
 const key=prefix(scope,id);
 const jobs=tx.objectStore('jobs');
 if(await jobs.get(key))throw Error('duplicate job')
 const bytes=[...slots.flat(),...previews].reduce((n,p)=>n+(p?.byteLength??0),0);
 if((await jobs.getAll()).reduce((n,j)=>n+j.bytes,bytes)>256*1024**2)throw Error('queue full');
 await jobs.add({key,scope,id,seq,bytes,count:slots.length,expires:Date.now()+ttl},key);
 for(const [i,parts] of slots.entries())await tx.objectStore('parts').add({parts,preview:previews[i]},[key,i]);
}
export async function pendingUploads(scope){
 await discard(scope,[]);
 return (await (await ready).getAll('jobs')).filter(j=>j.scope===scope);
}
export async function continueUpload(scope,id,transport,check){
 const key=prefix(scope,id);
 return navigator.locks.request('upload-'+key,async()=>{
  const db=await ready,job=await db.get('jobs',key);
  if(!job)return;
  if(!job.seq)throw Error('post unconfirmed');
  if(job.expires<=Date.now()||!await check(job)){
   await discard(scope,[job.seq]);throw Error('unavailable');
  }
  for(let i=0;i<job.count;i++){
   if(!await db.get('jobs',key))throw Error('cancelled');
   const item=await db.get('parts',[key,i]);
   if(!item)continue;
   if(!navigator.onLine||document.hidden)throw Error('interrupted');
   await resumeUpload(transport,null,JSON.parse(scope)[2],id,i,item.parts,item.preview);
   await db.delete('parts',[key,i]);
  }
  await db.delete('jobs',key);
 });
}
