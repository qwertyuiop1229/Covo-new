import {encode,decode} from '../../src/crypto/deviceKeys.ts';
const utf8=new TextEncoder();
const keyFor=code=>crypto.subtle.importKey('raw',decode(code),'AES-GCM',false,['encrypt','decrypt']);
const aad=(room,uid,id,actor)=>utf8.encode(JSON.stringify(['Covo history v1',room,uid,id,actor]));
export async function zip(bytes,stream){
 const reader=new Blob([bytes]).stream().pipeThrough(stream).getReader();
 const parts=[];let total=0;
 for(;;){
  const {done,value}=await reader.read();
  if(done)break;
  if((total+=value.length)>12000){await reader.cancel();throw Error('archive')}
  parts.push(value);
 }
 return new Uint8Array(await new Blob(parts).arrayBuffer());
}
export function archiveFor(local,call,uid){
 const slot=room=>'history/'+room;
 async function enable(room){
  let state=await local.get(slot(room));
  if(!state){
   state={code:encode(crypto.getRandomValues(new Uint8Array(32)).buffer),saved:[],lines:[]};
   await local.save(slot(room),state);
  }
  return state.code;
 }
 async function save(room,peer,lines){
  const state=await local.get(slot(room));
  if(!state)return;
  const recent=lines.slice(-200).filter(l=>l.id);
  const saved=new Set(state.saved);
  const missing=recent.filter(l=>!saved.has(l.id));
  if(!missing.length)return;
  const key=await keyFor(state.code);
  let items=[],size=0;
  const flush=async()=>{
   await call('archive',{room,items});
   for(const i of items)saved.add(i.id);
   state.saved=recent.filter(l=>saved.has(l.id)).map(l=>l.id);
   await local.save(slot(room),state);
   items=[];size=0;
  };
  // Work backwards: do not upload ciphertext D1 would evict in this very batch.
  const tail=[];
  let budget=262144;
  for(let n=missing.length-1;n>=0;n--){
   const {id,mine,body}=missing[n];
   let raw=utf8.encode(body),format=0;
   if(raw.length>=160&&typeof CompressionStream!=='undefined'&&typeof DecompressionStream!=='undefined'){
    const small=await zip(raw,new CompressionStream('gzip'));
    if(small.length<raw.length){format=1;raw=small}
   }
   const iv=crypto.getRandomValues(new Uint8Array(12));
   const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(room,uid,id,mine?uid:peer)},key,new Uint8Array([format,...raw]));
   const data=encode(new Uint8Array([...iv,...new Uint8Array(cipher)]).buffer);
   if(data.length>budget){
    // The server only accepts newer sequence numbers, even after a retraction.
    for(let i=0;i<=n;i++)saved.add(missing[i].id);
    break;
   }
   budget-=data.length;
   tail.push({id,data});
  }
  for(const {id,data} of tail.reverse()){
   if(size+data.length+100>80000)await flush();
   items.push({id,data});size+=data.length+100;
  }
  if(items.length)await flush();
 }
 async function restore(room,code,automatic=false){
  const saved=await local.get(slot(room));
  if(!code&&!saved)return [];
  if(code){
   code=code.trim();
   if(!/^[\w-]{43}$/.test(code)||encode(decode(code).buffer)!==code)throw Error('code');
  }
  const state=!code||saved?.code===code?saved:{code,lines:[]};
  const key=await keyFor(state.code);
  let before=state.before;
  for(let i=0;i<60;i++){
   const {page,ids}=await call('restore',{room,before});
   if(!ids.length){
    if(code&&!automatic)throw Error('empty');
    if(automatic&&code)await local.save(slot(room),{code,lines:[],saved:[]});
    return [];
   }
   const keep=new Set(ids);
   state.lines=(state.lines??[]).filter(l=>keep.has(l.id));
   for(const {id,actor,data,seq} of page){
    const bytes=decode(data);
    const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12),additionalData:aad(room,uid,id,actor)},key,bytes.slice(12)).catch(()=>{throw Error('code')}));
    const raw=plain[0]===1?await zip(plain.slice(1),new DecompressionStream('gzip')):plain.slice(1);
    const body=new TextDecoder('utf-8',{fatal:true}).decode(raw);
    if(!body.length||body.length>2000)throw Error('archive');
    state.lines.push({id,body,mine:actor===uid});before=seq;
   }
   const byId=new Map(state.lines.map(l=>[l.id,l]));
   state.lines=ids.map(id=>byId.get(id)).filter(Boolean);
   const done=state.lines.length===ids.length;
   state.before=done?0:!page.length?undefined:before;
   if(done)state.saved=state.lines.map(line=>line.id);
   await local.save(slot(room),state);
   if(done)return state.lines.slice().reverse();
   before=state.before;
  }
  throw Error('archive');
 }
 return {enable,save,restore};
}
