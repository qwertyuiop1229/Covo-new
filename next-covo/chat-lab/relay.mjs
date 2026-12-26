import {maintain} from './expiry.mjs';
import {expiring} from './expiry-scope.mjs';
// LOCAL ONLY. Opaque per-run credentials replace the admission service in this lab.
import {Store,verify} from './store.mjs';
const reject=()=>new Response(null,{status:403});
export default {
 async fetch(req,env){
  const url=new URL(req.url);
  if(!['127.0.0.1','localhost'].includes(url.hostname))return reject();
  const room=url.searchParams.get('room');
  if(!room || !env.ROOMS.includes(room))return reject();
  const hub=r=>env.HUB.get(env.HUB.idFromName(r));
  if(req.headers.get('Authorization')===env.CONTROL){
   const {op}=await req.clone().json();
   const result=await hub(room).fetch(req);
   if(result.ok && ['revoke','logout'].includes(op)){
    // Test registry only. Production must resolve the affected live rooms.
    await Promise.all(env.ROOMS.filter(r=>r!==room).map(async r=>{
     const u=new URL(url);u.searchParams.set('room',r);
     const res=await hub(r).fetch(u.href,{method:'POST',headers:{Authorization:env.CONTROL},body:'{"op":"refresh"}'});
     if(!res.ok)throw Error('refresh');
    }));
   }
   return result;
  }
  return hub(room).fetch(req);
 }
};
function close(ws,stall=false){
 // Hide content immediately, independently of the transport close handshake.
 try{ws.send(JSON.stringify({accessLost:true}))}catch{}
 if(stall)return; // lab fault: simulate missing close frame
 try{ws.close(1008,'access')}catch{}
}
function send(ws,data){try{ws.send(JSON.stringify(data));return true}catch{try{ws.close(1011,'retry')}catch{}return false}}
function pack(e){
 return e.kind==='read'?[e.seq,e.target,e.id.startsWith('batch:')?JSON.parse(e.actor):[e.actor]]:e;
}
// Only already signature-verified reads reach this function. Recheck access
// at commit time, including each device in the batch. Never infer read ranges.
export async function receipts(store,room,items){
 const {target,epoch}=items[0].event;
 
 // A single room DO serializes all batches. On wake or eviction, reconstruct
 // only this message's readers from durable rows before accepting more.
 const cache=store.readers??=new Map();
 let known=cache.get(target);
 if(!known){
  const prior=await store.run(`WITH bounds AS (
    SELECT p.seq AS start, (SELECT max(seq) FROM events WHERE room=p.room) AS stop
    FROM events p WHERE p.room=? AND p.grouped=0 AND p.kind='post' AND p.id=? AND p.wire<>''
   ), candidates(page) AS (
    SELECT r.last_seq FROM bounds b CROSS JOIN receipt_pages r WHERE r.room=?
     AND r.last_seq>max(b.start,b.stop-b.stop%4096)
    UNION
    SELECT j.value FROM bounds b CROSS JOIN receipt_blocks k
     CROSS JOIN json_each(json_extract(k.items,'$."'||?||'"')) j
     WHERE k.room=? AND k.bucket=substr(?,1,1) AND k.last_seq>b.start
   )
   SELECT e.actor FROM bounds b CROSS JOIN events e
    WHERE e.room=? AND e.seq>max(b.start,b.stop-b.stop%64) AND e.grouped=1 AND e.target=?
   UNION ALL
   SELECT e.actor FROM candidates c
    CROSS JOIN receipt_pages r CROSS JOIN json_each(CASE WHEN instr(r.items,?) THEN r.items ELSE '[]' END) j
    CROSS JOIN events e WHERE r.room=? AND r.last_seq=c.page AND substr(j.value,1,8)=?
     AND e.room=r.room AND e.seq=r.last_seq-63+CAST(substr(j.value,9) AS INTEGER) AND e.grouped=1 AND e.target=?`,
   room,target,room,target.slice(0,8),room,target,room,target,target.slice(0,8),room,target.slice(0,8),target);
  if(expiring(room))prior.push(...await store.run(`SELECT json_extract(j.value,'$[3]') actor FROM read_waves w
    CROSS JOIN json_each(CASE WHEN instr(w.items,?1) THEN w.items ELSE '[]' END) j
    WHERE w.room=?2 AND w.page>=(SELECT (seq-1)/32 FROM events WHERE room=?2 AND grouped=0 AND id=?1)
    AND json_extract(j.value,'$[1]')=?1`,target,room));
  known=new Set(prior.flatMap(r=>JSON.parse(r.actor)));
  if(cache.size>=128)cache.delete(cache.keys().next().value);
  cache.set(target,known);
 }
 items=items.filter(i=>!known.has(i.session.uid));
 if(!items.length)return false;
 // Fast path only if every credential still matches the same policy snapshot.
 // Check its revision in the INSERT itself; any mismatch uses live access below.
 const grants=store.grants;
 if(grants?.room===room&&items.every(({session:s})=>{
  const m=grants.active.get(s.device);
  return m&&m.uid===s.uid&&m.pub===s.pub&&s.at>m.cutoff&&!m.frozen&&m.epoch===epoch;
 })){
  const users=JSON.stringify([...new Set(items.map(i=>i.session.uid))]);
  const since=Math.max(...items.map(i=>grants.active.get(i.session.device).since));
  const inserted=expiring(room)?await store.run(`INSERT INTO read_waves(room,page,tail,items)
   SELECT h.room,h.head/32,h.head+1,json_array(json_array(h.head+1,?1,?2,?3))
   FROM room_head h JOIN events p ON p.room=h.room WHERE h.room=?4 AND p.grouped=0 AND p.id=?1 AND p.kind='post' AND p.wire<>''
   AND p.epoch>=?5 AND p.actor NOT IN (SELECT value FROM json_each(?3)) AND (SELECT rev FROM policy WHERE id=1)=?6
   ON CONFLICT(room,page) DO UPDATE SET tail=excluded.tail,items=json_insert(items,'$[#]',json_extract(excluded.items,'$[0]')) RETURNING tail`,
   target,epoch,users,room,since,grants.rev).catch(err=>{cache.delete(target);throw err}):await store.run(`INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire,grouped)
   SELECT (SELECT max(seq)+1 FROM events WHERE room=?),?,'batch:',?,?,'read',?,'',1
   FROM events p WHERE p.room=? AND p.grouped=0 AND p.id=? AND p.kind='post' AND p.wire<>''
    AND p.epoch>=? AND p.actor NOT IN (SELECT value FROM json_each(?))
    AND (SELECT rev FROM policy WHERE id=1)=? RETURNING actor`,
   room,room,users,epoch,target,room,target,since,users,grants.rev).catch(err=>{cache.delete(target);throw err});
  if(inserted.length){
   for(const uid of JSON.parse(users))known.add(uid);
   return true;
  }
 }
 // A batch only appends the newly observed readers. Retrying, even on a
 // second device, must not advance the sequence or return duplicate IDs.
 const rows=await store.run(`WITH fresh AS (
   SELECT DISTINCT a.uid FROM json_each(?) j
   CROSS JOIN access a ON a.device=json_extract(j.value,'$.device') AND a.uid=json_extract(j.value,'$.uid')
   JOIN events p ON p.room=a.room AND p.grouped=0 AND p.id=? AND p.kind='post' AND p.wire<>''
   WHERE a.room=? AND a.frozen=0 AND a.epoch=? AND p.epoch>=a.since AND p.actor<>a.uid
    AND a.pub=json_extract(j.value,'$.pub') AND a.cutoff<json_extract(j.value,'$.at')
 )
 INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire,grouped)
 SELECT (SELECT head+1 FROM room_head WHERE room=?),?,?,json_group_array(uid),?,'read',?,'',1 FROM fresh HAVING count(*)>0
 RETURNING actor`,JSON.stringify(items.map(x=>x.session)),target,room,epoch,
 room,room,'batch:',epoch,target).catch(err=>{cache.delete(target);throw err});
 if(rows.length)for(const actor of JSON.parse(rows[0].actor))known.add(actor);
 return rows.length;
}
export class Hub{
 constructor(ctx,env){
  this.ctx=ctx;this.env=env;this.store=new Store(env.LAB);this.pending=new Map();
  this.store.expired=(room,seqs)=>{
   for(const ws of this.sockets()){
    const a=ws.deserializeAttachment();
    const expired=seqs.filter(e=>e.seq<=a.after&&e.epoch>=a.since).map(e=>e.seq);
    if(a.room===room&&expired.length)send(ws,{expired});
   }
  };
 }
 sockets(){return this.ctx.getWebSockets().filter(ws=>ws.readyState===1)}
 // Hub is scoped to one room. Skip only cleanup, never access checks.
 async sweep(room){
  const now=Date.now();
  if(now<this.nextSweep)return false;
  const work=await maintain(this.store,room,now);
  if(work&&!work.more)this.nextSweep=now+86400000;
  return work;
 }
 async fetch(req){
  return this.ctx.blockConcurrencyWhile(async()=>{
   try{
    const url=new URL(req.url),room=url.searchParams.get('room');
    const token=req.headers.get('Authorization');
    if(token===this.env.CONTROL){
     const {op,uid,device,role}=await req.json();
     const db=this.store;
     if(op==='cold'){
      db.grants=null;db.readers?.clear();return Response.json(true);
     }
     if(op==='dropRead'){this.dropRead=true;return Response.json(true)}
     if(op==='stallClose'){this.stallClose=true;return Response.json(true)}
     if(op==='busy'){this.busyOnce=true;return Response.json(true)}
     if(op==='metrics'){
      const data={reads:db.reads,writes:db.writes,sockets:this.sockets().length};
      db.reset();return Response.json(data);
     }
     if(op==='role')await db.role(this.env.OWNER,room,uid,role);
     else if(op==='revoke')await db.run('UPDATE devices SET revoked=1 WHERE id=?',device);
     else if(op==='logout')await db.run('UPDATE users SET cutoff=100 WHERE uid=?',uid);
     else if(op==='block')await db.run('INSERT INTO blocks VALUES(?,?)',uid,this.env.OWNER.uid);
     else if(op!=='refresh')return reject();
     await this.broadcast(room);
     return Response.json(true);
    }
    const session=this.env.SESSIONS.find(x=>x.token===token)?.session;
    const after=Number(url.searchParams.get('after'));
    if(!session||req.headers.get('Upgrade')!=='websocket')return reject();
    if(this.busyOnce||this.sockets().length>=60){
     this.busyOnce=false;
     return new Response(null,{status:503});
    }
    const page=await this.store.pull(session,room,after);
    if(expiring(room)){
     const result=await this.sweep(room);
     if(result?.expired)page.splice(0,page.length,...await this.store.pull(session,room,after));
    }
    const [client,ws]=Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({session,room,after,since:page.since??1,compact:url.searchParams.get('format')==='2'});
    this.page(ws,page,true);
    return new Response(null,{status:101,webSocket:client});
   }catch(err){return err.message==='denied'?reject():new Response(null,{status:503})}
  });
 }
 page(ws,rows,force=false){
  if(!rows){
   const stall=this.stallClose;this.stallClose=false;
   return close(ws,stall);
  }
  const a=ws.deserializeAttachment();
  if(!force && (!rows.length||a.more))return;
  const more=rows.length===50;
  if(send(ws,{events:rows.map(e=>a.compact&&e.kind==='post'&&!e.target?[e.seq,e.id,e.actor,e.epoch,e.wire]:pack(e)),more})){
   ws.serializeAttachment({...a,after:rows.at(-1)?.seq??a.after,more});
  }
 }
 async broadcast(room){
  const groups=new Map();
  for(const ws of this.sockets()){
   const {after}=ws.deserializeAttachment();
   if(!groups.has(after))groups.set(after,[]);
   groups.get(after).push(ws);
  }
  for(const [after,sockets] of groups){
   const pages=await this.store.shared(sockets.map(ws=>ws.deserializeAttachment().session),room,after);
   sockets.forEach((ws,i)=>this.page(ws,pages[i]));
  }
 }
 async webSocketMessage(ws,raw){
  await this.ctx.blockConcurrencyWhile(async()=>{
   try{
    if(typeof raw!=='string'||raw.length>70000)throw Error();
    const {session,room,after,more}=ws.deserializeAttachment();
    if(raw==='resume'&&expiring(room)){
     await this.store.pull(session,room,after);
     await this.sweep(room);
     await this.broadcast(room);
     return;
    }
    if(raw==='next'&&more)return this.page(ws,await this.store.pull(session,room,after),true);
    const event=JSON.parse(raw);
    if(event.room!==room||more)throw Error();
    if(event.kind==='read'&&this.env.BATCH&&!room.startsWith('dm/')){
     await verify(session,event);
     if(this.sockets().length<=2){
      if(await receipts(this.store,room,[{session,event}]))await this.broadcast(room);
      return;
     }
     // Fault injection: disconnect after acceptance but before durable write.
     if(this.dropRead){
      this.dropRead=false;
      ws.close(1011,'retry');return;
     }
     // Ignore only durable receipts. A second device may still be needed
     // in the pending batch if the first loses its grant before commit.
     if(this.store.readers?.get(event.target)?.has(session.uid))return;
     const k=event.epoch+':'+event.target;
     if(!this.pending.has(k)){
      if(this.pending.size>=64)throw Error();
      this.pending.set(k,new Map());
      this.ctx.waitUntil(this.flush(room,k,this.pending.get(k),this.sockets().length>=10?this.readWindow(room):18));
     }
     const batch=this.pending.get(k);
     batch.set(session.device,{session,event,ws});
     // Finish early when all other users have signed. Never fabricate a receipt.
     // The normal policy check still runs, even for cached membership.
     if(batch.size>=9&&expiring(room)){
      const grants=this.store.grants;
      if(grants?.room===room){
       const n=new Set([...grants.active.values()].map(x=>x.uid)).size;
       if(n>=10&&new Set([...batch.values()].map(x=>x.session.uid)).size>=n-1)
        await this.commitReads(room,k,batch);
      }
     }
     return;
    }
    const seq=await this.store.write(session,event,()=>{
     // Only a new insert has no earlier readers. Never clear on an ACK retry.
     if(!expiring(room)||room.startsWith('dm/'))return;
     const readers=this.store.readers??=new Map();
     if(readers.size>=128)readers.delete(readers.keys().next().value);
     readers.set(event.id,new Set());
    });
    await this.broadcast(room);
    if(event.kind!=='read')send(ws,{ack:event.id,seq});
   }catch{send(ws,{error:'denied'})}
  });
 }
 // Only merge closely staggered receipts in large, new channels.
 readWindow(room){
  const ms=this.env.WINDOW_MS;
  return expiring(room)&&this.sockets().length>=30?Math.max(ms,980):ms;
 }
 async flush(room,k,batch,delay){
  await new Promise(done=>setTimeout(done,delay));
  if(this.pending.get(k)===batch)await this.ctx.blockConcurrencyWhile(()=>this.commitReads(room,k,batch));
 }
 async commitReads(room,k,batch){
  if(this.pending.get(k)!==batch)return;
  const items=[...batch.values()];
  this.pending.delete(k);
  try{
   if(await receipts(this.store,room,items))await this.broadcast(room);
  }catch{for(const {ws} of items)send(ws,{error:'retry'})}
 }
 webSocketClose(ws){try{ws.close()}catch{}}
 webSocketError(ws){close(ws)}
}
