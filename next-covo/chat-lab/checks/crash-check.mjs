import {fork} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {relay,until} from '../socket.mjs';
import {client,seed,channel,dm} from '../fixture.mjs';
import {setTimeout as pause} from 'node:timers/promises';
const clients=await Promise.all(['alice','bob','carol'].map(client));
const [a,b]=clients;
const room='isolated/crash',pair='dm/ab';
const dir=mkdtempSync(join(tmpdir(),'covo-40f-'));
const key=randomBytes(32).toString('base64');
let child,latest;
async function stop(){
 if(!child)return;
 if(child.exitCode===null&&child.signalCode===null){
  const exit=once(child,'exit');child.kill('SIGKILL');await exit;
 }
 child=null;latest=null;
}
async function wait(state,cond=()=>true){
 await until(()=>latest?.state===state&&cond(latest),state);
}
try{
 await relay(clients,[room,pair],true,async({connection,open,command,store})=>{
  const start=async (where=room,state='ready')=>{
   await stop();
   child=fork(new URL('../device-child.mjs',import.meta.url),[],{execArgv:['--no-warnings']});
   child.on('message',m=>{latest=m});
   child.send({connect:{...connection(1,where),key,file:join(dir,'local.db')}});
   await wait(state);
  };
  const arm=async stop=>{child.send({stop});await wait('armed')};
  await seed(store,clients,room);
  await seed(store,[a,b],pair);
  const m=await channel(room,clients);
  const alice=await open(0,room),watch=await open(2,room);
  await start();
  for(const when of ['before','during','after']){
   await arm(when);
   const e=await m.send(0,'receive '+when);
   alice.send(e);await wait(when);
   await start();
   assert.equal(latest.posts.filter(id=>id===e.id).length,1);
   await m.read(1,alice.events.find(row=>row.id===e.id));
   const read=await b.event(room,'read',e.id,'',undefined,2);
   if(when==='before'){
    child.send({event:read,hold:true});await wait('held');
   }else{
    await arm(when);child.send({event:read});await wait(when);
   }
   await start();
   await wait('ready',r=>!r.out.length&&r.seen.some(x=>x.target===e.id));
   await until(()=>alice.reads.get(e.id)?.has('bob'),'visible receipt');
   await command(room,'cold');
   const twin=await open(1,room);
   twin.send(read);await pause(100);twin.ws.close();
   assert.equal((await store.run('SELECT count(*) n FROM events WHERE target=?',e.id))[0].n,1);
  }
  console.log('SIGKILL: incoming frame, SQLite transaction, committed cursor and read replay passed');
  const lost=await m.send(0,'lost flush');
  alice.send(lost);
  await wait('ready',r=>r.posts.includes(lost.id));
  await m.read(1,alice.events.find(x=>x.id===lost.id));
  const receipt=await b.event(room,'read',lost.id,'',undefined,2);
  await command(room,'dropRead');
  child.send({event:receipt});
  await wait('offline');
  assert.equal(alice.reads.has(lost.id),false);
  await start();
  await wait('ready',r=>!r.out.length&&r.seen.some(x=>x.target===lost.id));
  assert.equal((await store.run('SELECT count(*) n FROM events WHERE target=?',lost.id))[0].n,1);
  console.log('connection lost before receipt flush: recovered once');
  const text=await m.send(1,'manual');
  child.send({event:text,hold:true});await wait('held');
  await stop();
  await command(room,'busy');
  await start(room,'offline');
  await start();
  assert.deepEqual(latest.out,[text.id]);assert.ok(!alice.events.some(e=>e.id===text.id));
  await arm('before');
  child.send({retry:text.id});await wait('before');
  await start();
  assert.equal(latest.out.length,0);
  assert.equal(alice.events.filter(e=>e.id===text.id).length,1);
  await stop();
  const direct=await dm(pair,[a,b]),peer=await open(0,pair);
  await start(pair);
  assert.deepEqual(latest.posts,[]);
  const envelope=await direct.send(1,'dm');
  await arm('during');child.send({event:envelope});await wait('during');
  await start(pair);
  assert.deepEqual(latest.posts,[envelope.id]);assert.deepEqual(latest.out,[]);
  assert.equal(await direct.read(0,peer.events[0]),'dm');
  console.log('SIGKILL: no automatic text replay, lost ACK, DM recovery and scope separation passed');
  // Lose the socket with unsent text and a receipt. Membership is revoked
  // while offline. A fresh process must not send anything or expose history.
  await start();
  const final=await m.send(0,'last');
  alice.send(final);await wait('ready',s=>s.posts.includes(final.id));
  const removedRead=await b.event(room,'read',final.id,'',undefined,2);
  child.send({event:removedRead,hold:true});await wait('held');
  await stop();
  const removal=await a.event(room,'remove',final.id,'',undefined,2);
  alice.send(removal);await until(()=>alice.acks.has(removal.id),'remove while offline');
  await start();
  assert.ok(!latest.posts.includes(final.id));
  assert.ok(!latest.seen.some(e=>e.target===final.id));
  assert.deepEqual(latest.out,[]);
  const last=await m.send(0,'pending removal of device');
  alice.send(last);await wait('ready',s=>s.posts.includes(last.id));
  console.log('withdrawn while offline: no restored content or queued receipt');
  const late=await b.event(room,'read',last.id,'',undefined,2);
  const unsent=await m.send(1,'never deliver');
  child.send({event:late,hold:true});await wait('held');
  latest=null;child.send({event:unsent,hold:true});await wait('held');
  await stop();
  await command(room,'revoke',{device:b.session.device});
  await start(room,'blocked');
  await start(pair,'blocked');
  assert.equal((await store.run('SELECT count(*) n FROM events WHERE id=? OR target=?',unsent.id,last.id))[0].n,0);
  assert.equal(watch.events.some(e=>e.id===unsent.id),false);
  await stop();
  console.log('offline revocation across rooms prevented journal replay');
 });
}finally{await stop();await pause(100);rmSync(dir,{recursive:true,force:true})}
