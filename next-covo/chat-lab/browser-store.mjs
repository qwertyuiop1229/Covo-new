import {showRejoin} from './rejoin-screen.mjs';
import {ready,writeJob,discard,stage,pendingUploads,continueUpload} from './transfers.mjs';
import {prepareAlbum,renderAlbum} from './album.mjs';
import {label,entries,fileInfo} from './media-file.mjs';
import {pruneAlerts,pruneUrls,browserAssets} from './browser-assets.mjs';
import {expiring} from './expiry-scope.mjs';
import {searchDecryptedMessages} from '../../src/utils/messageSearch.ts';
// Local lab. The harness supplies authenticated pull/write and provisioned state.

import {loadOlm,encryptOlm,decryptOlm,prekeysOf} from '../../src/crypto/olmDm.ts';
import {encryptMlsMessage,receiveMlsEvent} from '../../src/crypto/mlsGroup.ts';

const db=await ready;
const utf=new TextEncoder();
function algorithm(scope,rev,iv){
 return {name:'AES-GCM',iv,additionalData:utf.encode(JSON.stringify([scope,rev]))};
}
async function seal(scope,key,rev,state){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=await crypto.subtle.encrypt(algorithm(scope,rev,iv),key,utf.encode(JSON.stringify(state)));
 return {key,rev,iv,data};
}
async function update(scope,fn,abort=false){
 const row=await db.get('vault',scope);
 if(!row)throw Error('unavailable');
 const {key,rev,iv,data}=row;
 const state=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(algorithm(scope,rev,iv),key,data)));
 const result=await fn(state);
 if(!result.change)return result.value;
 const next=await seal(scope,key,rev+1,state);
 const tx=db.transaction(result.album?['vault','jobs','parts']:['vault'],'readwrite',{durability:'strict'});
 const current=await tx.objectStore('vault').get(scope);
 if(current?.rev!==rev||String(current.iv)!==String(iv))throw Error('conflict');
 if(result.album)try{await writeJob(tx,scope,result.value.id,0,result.album)}
 catch(e){try{tx.abort()}catch{}await tx.done.catch(()=>{});throw e}
 await tx.objectStore('vault').put(next,scope);
 if(abort)tx.abort();
 await tx.done;
 return result.value;
}
async function sync(scope,abort=false,until=Infinity){
 if(!navigator.onLine)throw Error("offline");
 const [uid,device,room]=JSON.parse(scope);
 const removed=new Set();
 const result=await update(scope,async s=>{
  const before=s.after;
  const expired=s.pending?.attachment&&s.pending.expires<=Date.now();
  if(expired)delete s.pending;
  const prior=expiring(room)?s.lines.map(x=>x.seq):[];
  for(;;){
   let rows=await window.labPull(scope,s.after,s.group?.epoch);
   if(rows===null){await deny(scope)}
   if(!Array.isArray(rows))throw Error('offline');
   rows=rows.filter(e=>e.seq<=until);
   for(const e of rows){
    if(e.seq<=s.after)throw Error('sequence');
    if(e.kind==='remove')s.lines=s.lines.filter(x=>x.id!==e.target);
    if(e.kind==='post'){
     if(!e.wire&&e.id===s.pending?.id)delete s.pending;
     let text;
     const multi=room.startsWith('dm/multi/')&&e.wire?JSON.parse(e.wire):null;
     if(e.actor===uid&&(multi?.device??e.source??device)===device){
      if(e.id===s.pending?.id){
       if(e.wire&&e.wire!==s.pending.wire)throw Error('collision');
       if(e.wire)text=s.pending.text;
       delete s.pending;
      }
     }else if(e.wire){
      if(s.peer){
       await loadOlm();
       const msg=JSON.parse(e.wire);
       if(msg.id!==e.id||msg.recipient!==uid||msg.sender!==e.actor)throw Error('binding');
       const r=decryptOlm(s.account,s.session,s.peer,room,msg);
       s.account=r.account;s.session=r.session;text=r.text;
      }else{
       const r=await receiveMlsEvent(room,s.state,s.group.roster,{...e,wire:multi?multi.mls:e.wire,kind:'message',author:e.actor,authorDevice:multi?.device});
       s.state=r.state;text=r.line.text;
      }
     }
     if(text!==undefined)s.lines.push({id:e.id,text,seq:e.seq});
    }
    s.after=e.seq;
   }
   if(!expiring(room)&&s.lines.length>200)s.lines=s.lines.slice(-200);
   if(rows.length<50)break;
  }
  let pruned=false;
  if(expiring(room)){
   const allowed=await window.labValidate(scope,s.lines.map(x=>[x.seq,x.id]));
   if(allowed===null){await deny(scope)}
   if(!Array.isArray(allowed))throw Error('offline');
   const live=new Map(allowed);
   const count=s.lines.length;
   s.lines=s.lines.filter(x=>live.has(x.seq)).filter((x,i,lines)=>i>=lines.length-200||live.get(x.seq));
   pruned=count!==s.lines.length;
   const kept=new Set(s.lines.map(x=>x.seq));
   for(const seq of prior)if(!kept.has(seq))removed.add(seq);
  }
  return {change:expired||pruned||s.after!==before,value:{after:s.after,seqs:s.lines.map(x=>x.seq),albums:s.lines.map(x=>{const a=entries(x.text);return a.length>1||a.length&&fileInfo(a[0]).thumb?a.length:0}),texts:s.lines.map(x=>label(x.text)),pending:!!s.pending}};
 },abort);
 if(expiring(room))await pruneAlerts(scope,new Set(result.seqs));
 if(removed.size){
  const notice={scope,seqs:[...removed]};
  invalidate(notice);bus.postMessage(notice);
 }
 return result;
}
async function prepare(scope,text,album,retryId){
 const [uid,,room]=JSON.parse(scope);
 await sync(scope);
 return update(scope,async s=>{
  if(retryId){
   if(s.pending?.id!==retryId)throw Error('changed');
   text=s.pending.text;
  }else if(s.pending)throw Error('pending');
  const id=retryId??crypto.randomUUID();
  let wire;
  if(s.peer){
   await loadOlm();
   const r=encryptOlm(s.account,s.session,s.peer,s.session?undefined:prekeysOf(s.peer)[0],room,
    {version:1,id,sender:uid,recipient:s.peer.device.uid},text);
   s.session=r.session;wire=JSON.stringify(r.message);
  }else{
   const r=await encryptMlsMessage(room,s.state,s.group,id,uid,text);
   s.state=r.state;wire=room.startsWith('dm/multi/')?JSON.stringify({device:JSON.parse(scope)[1],mls:r.wire}):r.wire;
  }
  s.pending={id,wire,text,epoch:s.group?.epoch,...(retryId&&s.pending.attachment?{attachment:true,expires:s.pending.expires}:{}),...(album?{attachment:true,expires:Date.now()+259200000}:{})};
  return {change:true,album,value:{id,wire,...(s.group?{epoch:s.group.epoch}:{})}};
 });
}
// Every tab for the same browser-side session shares a single ratchet.
function exclusive(scope,fn){
 return navigator.locks.request('covo-send:'+scope,fn);
}
// Offline and suspended pages must not keep displaying a stale transcript.
let generation=0,viewing=null;
const bus=new BroadcastChannel('covo-lab-prune');
async function deny(scope){
 const notice={scope,blocked:true};
 invalidate(notice);bus.postMessage(notice);
 await pruneAlerts(scope,new Set());
 await db.delete('vault',scope);throw Error('denied');
}
function invalidate({scope,seqs,blocked}){
 void discard(scope,blocked?null:seqs).catch(()=>{});
 pruneUrls(scope,blocked?null:seqs);
 if(blocked&&viewing?.scope===scope)return hide();
 if(viewing?.scope!==scope||!Array.isArray(seqs))return;
 const gone=new Set(seqs);
 for(const row of viewing.rows)if(gone.has(row.seq)){viewing.observer?.unobserve(row.element);row.element?.remove()}
 viewing.rows=viewing.rows.filter(row=>!gone.has(row.seq));
 if(viewing.rows.length) viewing.rows[0].element.firstChild.textContent=viewing.rows[0].text;
 else document.body.replaceChildren();
}
bus.onmessage=e=>invalidate(e.data);
function hide(){
 const mounted=!!viewing;
 viewing?.observer?.disconnect();generation++;viewing=null;pruneUrls();
 if(mounted)document.body.replaceChildren();
}
for(const event of ['offline','pagehide','pageshow'])window.addEventListener(event,hide);
document.addEventListener('visibilitychange',hide);
window.lab={
 showRejoin,prepareAlbum,stage,pendingUploads,
 queueAlbum(scope,album){
  return exclusive(scope,async()=>{
   if(!entries(album.text).length||entries(album.text).length!==album.slots.length)throw Error('album');
   await discard(scope,[]);
   return (await prepare(scope,album.text,album)).id;
  });
 },
 async finishAlbum(scope,id,transport){
  await exclusive(scope,async()=>{
   const key=JSON.stringify([scope,id]);
   const job=await db.get('jobs',key);
   if(!job||job.seq)return;
   if(job.expires<=Date.now())throw Error('expired');
   await sync(scope);
   let packet=await update(scope,s=>({value:s.pending?.id===id&&s.pending.attachment?
    {id,wire:s.pending.wire,epoch:s.pending.epoch,changed:s.pending.epoch!==s.group?.epoch}:null}));
    if(packet?.changed)packet=await prepare(scope,null,null,id);
   if(packet){
    if(!navigator.onLine||document.hidden)throw Error('interrupted');
    await window.labWrite(scope,packet);
    await sync(scope);
   }
   const seq=await update(scope,s=>({value:s.lines.find(l=>l.id===id)?.seq}));
   if(!seq)throw Error('post unavailable');
   const tx=db.transaction('jobs','readwrite',{durability:'strict'});
   const current=await tx.store.get(key);
   if(current)await tx.store.put({...current,seq},key);
   await tx.done;
  });
  return this.resumeAlbum(scope,id,transport);
 },
 resumeAlbum(scope,id,transport){return continueUpload(scope,id,transport,job=>exclusive(scope,async()=>{
  const r=await sync(scope);
  return r.seqs.includes(job.seq)&&await update(scope,s=>({value:s.lines.some(l=>l.seq===job.seq&&l.id===id)}));
 }))},
 ...browserAssets(exclusive,sync,()=>generation,(scope,seq)=>update(scope,s=>({value:s.lines.find(l=>l.seq===seq)}))),
 async receive(scope,frame){
  if(frame.accessLost)return exclusive(scope,()=>deny(scope));
  if(!frame.expired&&!frame.events?.some(e=>e.kind==='remove'))return;
  // An invalidation is a hint only. Recheck authority instead of trusting frame data.
  return exclusive(scope,async()=>{
   try{await sync(scope)}catch(e){
    if(viewing?.scope===scope)hide();
    throw e;
   }
  });
 },
 async view(scope,transport){
  hide();
  const ticket=generation;
  if(!navigator.onLine||document.hidden)throw Error('offline');
  const result=await exclusive(scope,()=>sync(scope));
  if(ticket!==generation||document.hidden||!navigator.onLine)throw Error('interrupted');
  viewing={scope,rows:result.texts.map((text,i)=>({text,seq:result.seqs[i]}))};
  document.body.textContent='';
  for(const [i,row] of viewing.rows.entries()){
   if(ticket!==generation)break;
   row.element=document.createElement('div');
   row.element.append(document.createTextNode((i?'\n':'')+row.text));
   document.body.append(row.element);
  }
  if(transport){
   const jobs=await pendingUploads(scope);
   if(ticket!==generation)return;
   for(const job of jobs){
    if(job.seq&&!result.seqs.includes(job.seq))continue;
    const bar=document.createElement('aside'),action=document.createElement('button'),hint=document.createElement('span');
    bar.style.cssText='display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px;border-radius:14px;background:light-dark(#edf1ff,#262b39);color-scheme:light dark;color:light-dark(#20232d,#f2f4fa);font:14px system-ui';
    hint.setAttribute('role','status');hint.textContent='送信途中の画像が'+job.count+'枚あります';
    action.type='button';action.textContent='送信を再開';
    action.style.cssText='border:none;min-height:44px;padding:0 16px;border-radius:11px;color:white;background:#505ad6;font:inherit;cursor:pointer';
    action.onclick=async()=>{
     if(ticket!==generation||!bar.isConnected||action.disabled)return;
     action.disabled=true;hint.textContent='送信しています…';
     try{
      await this.finishAlbum(scope,job.id,transport);
      if(ticket!==generation)return;
      bar.remove();
      await this.view(scope,transport);
     }catch{
      if(ticket!==generation)return;
      action.disabled=false;hint.textContent='送信できませんでした。接続と投稿できる状態かを確認してください。';
     }
    };
    bar.append(hint,action);document.body.prepend(bar);
   }
  }
  // Start decoding only once an album approaches the viewport.
  const pending=new WeakMap();
  const observer=new IntersectionObserver(items=>{
   for(const {target,isIntersecting} of items)if(isIntersecting){
    observer.unobserve(target);
    const start=pending.get(target);pending.delete(target);
    if(ticket===generation&&target.isConnected)start?.();
   }
  },{rootMargin:'80px'});
  viewing.observer=observer;
  for(const [i,row] of viewing.rows.entries()){
   if(!result.albums[i])continue;
   row.element.style.minHeight='160px';
   pending.set(row.element,()=>renderAlbum(row.element,result.albums[i],(slot,small)=>this.openAttachment(scope,row.seq,slot,small)));
   observer.observe(row.element);
  }
 },
 async joinApproved(scope){
  return exclusive(scope,async()=>{
   const existing=await db.getKey('vault',scope);
   const epoch=existing?await update(scope,s=>({value:s.group.epoch})):null;
   const next=await window.joinLab(scope,epoch);
   if(next){
    if(!existing)await this.provision(scope,next.state,next.after);
    else for(const step of next.steps){
     await sync(scope,false,step.after);
     await update(scope,s=>{
     const next=step;
     if(next.state.group.epoch<=s.group.epoch||next.after<s.after)throw Error('stale');
     Object.assign(s,next.state,{after:next.after});return {change:true};
    });
    }
   }
   await sync(scope);
   return update(scope,s=>({value:s.pending&&!s.pending.attachment?{id:s.pending.id,text:s.pending.text}:null}));
  });
 },
 confirmSend(scope,id){
  return exclusive(scope,async()=>{
   await sync(scope);
   const p=await update(scope,s=>({value:s.pending?.id===id&&!s.pending.attachment?{...s.pending,current:s.group.epoch}:null}));
   if(!p)return;
   const packet=p.epoch===p.current?p:await prepare(scope,null,null,id);
   await window.labWrite(scope,{id,wire:packet.wire,epoch:packet.epoch});
   if((await sync(scope)).pending)throw Error('unconfirmed');
  });
 },
 async provision(scope,state,after=0){
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const row=await seal(scope,key,0,{...state,lines:[],after});
  const tx=db.transaction('vault','readwrite',{durability:'strict'});
  await tx.store.add(row,scope);await tx.done;
 }, 
 async installed(scope,expected,after){
  return update(scope,s=>{
   if(s.group.epoch!==expected||s.after!==after)throw Error('wrong generation');
   return {value:s.group.roster.map(m=>m.device).sort()};
  });
 },
 async snapshotBytes(scope){
  const {iv,data}=await db.get('vault',scope);
  return Array.from(new Uint8Array([...iv,...new Uint8Array(data)]));
 },
 async identity(){
  let keys=await db.get('vault','identity');
  if(!keys){
   keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
   await db.add('vault',keys,'identity');
  }
  return Array.from(new Uint8Array(await crypto.subtle.exportKey('spki',keys.publicKey)));
 },
 async sign(bytes){
  const {privateKey}=await db.get('vault','identity');
  return Array.from(new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new Uint8Array(bytes))));
 },
 search:(scope,query)=>exclusive(scope,async()=>{
  const {texts}=await sync(scope);
  return searchDecryptedMessages(texts.map(text=>({text})),query).map(row=>row.text);
 }),
 sync:(scope,...args)=>exclusive(scope,()=>sync(scope,...args)),
 prepare:(scope,text)=>exclusive(scope,()=>prepare(scope,text)),
 send(scope,text){
  return exclusive(scope,async()=>{
   const packet=await prepare(scope,text);
   await window.labWrite(scope,packet);
   const result=await sync(scope);
   if(result.pending)throw Error('unconfirmed');
   return packet.id;
  });
 },
 retry(scope){return exclusive(scope,async()=>{
  await sync(scope);
  return update(scope,s=>({value:s.pending&&!s.pending.attachment&&{id:s.pending.id,wire:s.pending.wire}}));
 })},
 async inspect(scope,needle){
  const row=await db.get('vault',scope);
  return row?{encrypted:!row.key.extractable&&!new TextDecoder().decode(row.data).includes(needle),rev:row.rev}:null;
 },
 async tamper(scope){
  const row=await db.get('vault',scope);
  new Uint8Array(row.data)[0]^=1;
  await db.put('vault',row,scope);
 }
};
