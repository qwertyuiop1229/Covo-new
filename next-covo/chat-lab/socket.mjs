import {expiring} from './expiry-scope.mjs';
import {build} from 'esbuild';
import WebSocket from 'ws';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {isolated} from './fixture.mjs';
export async function relay(clients,rooms,batch,fn,windowMs=280){
 const sessions=clients.map(c=>({token:crypto.randomUUID(),session:c.session}));
 const control=crypto.randomUUID();
 const script=(await build({entryPoints:['relay.mjs'],format:'esm',bundle:true,write:false,minify:false})).outputFiles[0].text;
 await isolated(async(store,mf)=>{
  const base=await mf.ready;
  assert.equal(base.hostname,'127.0.0.1');
  const url=room=>new URL('/?room='+encodeURIComponent(room),base);
  const command=async(room,op,args={})=>{
   const r=await fetch(url(room),{method:'POST',headers:{Authorization:control},body:JSON.stringify({op,...args})});
   assert.equal(r.status,200);return r.json();
  };
  const all=[];
  async function open(i,room,after=0,compact=true){
   const dest=url(room);dest.protocol='ws:';if(compact)dest.searchParams.set('format','2');dest.searchParams.set('after',after);
   const ws=new WebSocket(dest,{headers:{Authorization:sessions[i]?.token??'invalid'},perMessageDeflate:false});
   all.push(ws);
   const events=[],acks=new Set(),reads=new Map(),errors=[];
   const stats=()=>({tx:ws._socket.bytesWritten,rx:ws._socket.bytesRead});
   const result={ws,events,acks,reads,errors,after,stats,send:e=>ws.send(JSON.stringify(e)),ready:false};
   ws.on('message',data=>{
    const msg=JSON.parse(data);
    if(msg.accessLost){
      result.blocked=true;result.ready=false;
      events.length=0;reads.clear();acks.clear();
      // Node test client can abort transport even if close response stalls.
      ws.terminate();return;
    }
    if(result.blocked)return;
    if(msg.expired){
     const ids=new Set(events.filter(e=>msg.expired.includes(e.seq)).map(e=>e.id));
     for(const id of ids)reads.delete(id);
     for(let i=events.length-1;i>=0;i--)if(ids.has(events[i].id)||events[i].kind==='reaction'&&ids.has(events[i].target))events.splice(i,1);
    }
    if(msg.error)errors.push(msg.error);
    if(msg.ack)acks.add(msg.ack);
    if(msg.events){
     for(const raw of msg.events){
      const entry=Array.isArray(raw)&&raw.length===5?
       {seq:raw[0],id:raw[1],actor:raw[2],epoch:raw[3],wire:raw[4],kind:'post',target:''}:raw;
      const seq=Array.isArray(entry)?entry[0]:entry.seq;
      assert.ok(seq>result.after);
      result.after=seq;
      if(Array.isArray(entry)){
       const [,id,actors]=entry;
       if(!reads.has(id))reads.set(id,new Set());
       for(const actor of actors)reads.get(id).add(actor);
      }else{
       if(entry.kind==='remove'){
        reads.delete(entry.target);
        if(expiring(room))for(let i=events.length-1;i>=0;i--)
         if(events[i].id===entry.target||events[i].target===entry.target&&events[i].kind==='reaction')events.splice(i,1);
       }
       if(expiring(room)&&entry.kind==='post'&&!entry.wire)continue;
       events.push(entry);
      }
     }
     if(msg.more)ws.send('next');else result.ready=true;
    }
   });
   await once(ws,'open');
   await until(()=>result.ready,'connection');
   return result;
  }
  try{await fn({open,command,store,connection:(i,room)=>({url:url(room).href.replace('http:', 'ws:'),token:sessions[i].token,session:sessions[i].session,room})})}finally{
   for(const ws of all)if(ws.readyState===1)ws.close();
   await pause(60);
  }
 },{script,bindings:{CONTROL:control,OWNER:clients[0].session,SESSIONS:sessions,ROOMS:rooms,BATCH:batch,WINDOW_MS:windowMs},
 durableObjects:{HUB:{className:'Hub',useSQLite:true}}});
}
export async function until(test,label){
 const end=performance.now()+10000;
 while(!test()){if(performance.now()>end)throw Error(label+' timeout');await pause(2)}
}

// Lab client. Resume is driven by online/visibility events. No outbox replay.
// Merge the last applied cursor only, never assume an in-flight frame arrived.
export function resumable(open,index,room){
 let current,pending,blocked=false;
 function resume(){
  if(blocked||current?.blocked)return Promise.reject(Error('revoked'));
  if(pending)return pending;
  if(current?.ws.readyState===1)return Promise.resolve(current);
  pending=open(index,room,current?.after??0).then(next=>{
   current=next;
   next.ws.once('close',code=>{
    if((code===1008||next.blocked) && current===next){
     blocked=true;
     next.events.length=0;next.reads.clear();next.acks.clear();
    }
   });
   return next;
  }).finally(()=>{pending=null});
  return pending;
 }
 return {resume};
}
