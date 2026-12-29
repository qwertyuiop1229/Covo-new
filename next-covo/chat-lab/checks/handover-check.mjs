import {fork} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {isolated,client,channel,seed} from '../fixture.mjs';
import {confirmDevice,sealEndpoint,restoreEndpoint,advance} from '../handover.mjs';
import {approve} from '../swap.mjs';
import {endpoint} from '../multi.mjs';
import {encryptMlsMessage,receiveMlsEvent} from '../../../src/crypto/mlsGroup.ts';
const dir=mkdtempSync(join(tmpdir(),'lab-swap-'));
let child;
function start(file){
 child=fork(new URL('../handover-child.mjs',import.meta.url),[join(dir,file)],{serialization:'advanced',execArgv:['--no-warnings']});
}
async function step(op,label,packet){
 const wait=once(child,'message');
 child.send({op,packet});
 const [msg]=await wait;
 assert.equal(msg.label,label);return msg.packet;
}
async function kill(){
 if(!child)return;
 const exit=once(child,'exit');child.kill('SIGKILL');await exit;child=null;
}
try{
 const [peer,pc,old,next]=await Promise.all(['p','u','u','u'].map(client));
 const clients=[peer,pc,next];
 const keys=await Promise.all(clients.map(()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])));
 for(const conflict of [false,'revoke','ban','cutoff','block','history'])await isolated(async store=>{
  const id=crypto.randomUUID(),rooms=[],packages=[],oldPosts=[];
  const names=['dm/multi/test','server/general'];
  for(const name of names)await seed(store,[peer,pc],name,2);
  await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',old.session.device,old.session.uid,old.session.pub);
  for(const room of names){
   const model=await channel(room,[peer,pc,old]);
   oldPosts.push(room.startsWith('dm/')?await endpoint(room,old,model.snapshot(2)).send('stale'):await model.send(2,'stale'));
   await model.replace(2,next);
   const packets=await Promise.all(clients.map((c,i)=>sealEndpoint(keys[i],id,room,c.session.device,model.snapshot(i))));
   rooms.push({room,before:2,after:0,leaves:packets.map(({device,hash})=>({device,hash}))});
   packages.push(packets);
  }
  const revision=(await store.run('SELECT rev FROM policy'))[0].rev;
  const request=await approve(pc,old,next,revision,{id,rooms});
  const packet={request,packages},bad=structuredClone(packet);
  bad.packages[0][0].bytes[13]^=1;
  await assert.rejects(advance(store,bad),/integrity/);
  const launch=()=>start(id);
  launch();await step('prepare','writing',packet);await kill();
  launch();await step('resume','empty');await store.pull(old.session,names[0]);
  await step('prepare','writing',packet);await step('commit','durable');await kill();
  launch();assert.equal(await advance(store,await step('resume','swap')),'frozen');await kill();
  for(const [i,room] of names.entries()){
   await assert.rejects(store.pull(old.session,room),/denied/);
   await assert.rejects(store.write(old.session,oldPosts[i]),/denied/);
   assert.equal((await store.run('SELECT frozen FROM rooms WHERE id=?',room))[0].frozen,1);
  }
  launch();assert.equal(await advance(store,await step('resume','swap')),'frozen');
  const pending=await step('publish','activate');
  const snapshots=await Promise.all(rooms.map((step,i)=>Promise.all(keys.map((key,j)=>restoreEndpoint(key,id,step,pending.packages[i][j])))));
  await assert.rejects(restoreEndpoint(keys[0],id,rooms[0],pending.packages[0][2]));
  await assert.rejects(advance(store,pending,true),/unconfirmed/);
  await assert.rejects(confirmDevice(next,keys[0],pending));
  const confirmation=await confirmDevice(next,keys[2],pending);
  const damaged=confirmation.slice(0);new Uint8Array(damaged)[0]^=1;
  await assert.rejects(advance(store,pending,true,damaged),/unconfirmed/);
  if(conflict){
   if(conflict==='revoke')await store.run('UPDATE devices SET revoked=1 WHERE id=?',next.session.device);
   if(conflict==='ban')await store.run("UPDATE members SET role='ban' WHERE uid='u' AND room=?",names[1]);
   if(conflict==='cutoff')await store.run("UPDATE users SET cutoff=100 WHERE uid='u'");
   if(conflict==='block')await store.run("INSERT INTO blocks VALUES('p','u')");
   if(conflict==='history')await store.run("UPDATE members SET since=2 WHERE uid='u' AND room=?",names[1]);
   await assert.rejects(advance(store,pending,true,confirmation),/stale rotation/);
   assert.equal((await store.run('SELECT count(*) n FROM rooms WHERE frozen=1'))[0].n,2);
   await kill();console.log(conflict,'mid-swap: both rooms frozen');return;
  }
  assert.equal(await advance(store,pending,true,confirmation),'done');await kill();
  launch();assert.equal(await advance(store,await step('resume','swap')),'done');
  assert.equal(await advance(store,await step('publish','activate'),true),'done');await kill();
  assert.equal((await store.run('SELECT count(*) n FROM rooms WHERE epoch=4 AND frozen=0'))[0].n,2);
  const devices=clients.map((c,j)=>endpoint(names[0],c,snapshots[0][j]));
  for(const [i,d] of devices.entries()){
   const msg=await d.send('fresh '+i);
   const seq=await store.write(clients[i].session,msg);
   for(const [j,receiver] of devices.entries())if(j!==i){
    const [event]=await store.pull(clients[j].session,names[0],seq-1);
    assert.equal(await receiver.read(event),'fresh '+i);
   }
  }
  const {state,group}=snapshots[1][2],msgId=crypto.randomUUID();
  const result=await encryptMlsMessage(names[1],state,group,msgId,'u','new server post');
  await store.write(next.session,await next.event(names[1],'post','',result.wire,msgId,4));
  const [event]=await store.pull(peer.session,names[1]);
  const decoded=await receiveMlsEvent(names[1],snapshots[1][0].state,group.roster,{...event,kind:'message',author:'u',authorDevice:next.session.device});
  assert.equal(decoded.line.text,'new server post');
  console.log('4 crash points, tamper, wrong key, retry, rotated DM and server OK');
 });
}finally{await kill();rmSync(dir,{recursive:true,force:true})}
