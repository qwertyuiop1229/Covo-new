import {client,seed,channel,dm,isolated} from './fixture.mjs';
import {relay,until} from './socket.mjs';
import {install,resume,week,pin,pinData} from './expiry.mjs';
import {approve} from './swap.mjs';
import {advance,sealEndpoint,confirmDevice,restoreVisible} from './handover.mjs';
import {endpoint} from './multi.mjs';
import assert from 'node:assert/strict';
const [a,b,old,next]=await Promise.all(['a','b','b','b'].map(client));
for(const room of ['dm/expiry/test','dm/multi/expiry/test','expiry/test']){
 await relay([a,b],[room],true,async({store,open,command})=>{
  await seed(store,[a,b],room);await install(store,room);
  const m=await (room.startsWith('dm/expiry/')?dm:channel)(room,[a,b]);
  const peers=await Promise.all([open(0,room),open(1,room)]);
  const posts=[];
  for(let i=0;i<105;i++){
   let e=await m.send(0,'text '+i);
   if(i===104)e=await a.event(room,'post',posts[1].id,e.wire,e.id);
   posts.push(e);peers[0].send(e);
   await until(()=>peers.every(p=>p.events.at(-1)?.id===e.id),'post');
   assert.equal(await m.read(1,peers[1].events.at(-1)),'text '+i);
  }
  const target=posts[0].id;
  await pin(store,a.session,room,target,true,0,await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},a.key,pinData(a.session,room,target,true,0)));
  peers[1].send(await b.event(room,'read',posts[3].id));
  await until(()=>peers.every(p=>p.reads.has(posts[3].id)),'read');
  peers[0].send(await a.event(room,'remove',posts[2].id));
  await until(()=>peers.every(p=>p.events.at(-1)?.kind==='remove'),'remove');
  await store.run('UPDATE events SET posted=posted-? WHERE posted>0',week+1);
  await store.run('UPDATE maintenance SET due=0');
  await command(room,'metrics');
  peers[1].ws.send('resume');
  await until(()=>peers.every(p=>!p.events.some(x=>x.id===posts[3].id)),'expiry');
  for(const p of peers){
   assert.deepEqual(p.events.filter(e=>e.kind==='post').map(e=>e.id),posts.filter((_,i)=>i<2||i>=5).map(e=>e.id));
   assert.equal(p.reads.size,0);
  }
  console.log(room,'live cleanup',await command(room,'metrics'));
  const e=await m.send(1,'after');
  peers[1].send(e);
  await until(()=>peers[0].events.at(-1)?.id===e.id,'reply');
  assert.equal(await m.read(0,peers[0].events.at(-1)),'after');
  await assert.rejects(store.write(a.session,posts[3]),/denied/);
 });
}
await isolated(async store=>{
 const room='dm/multi/expiry/handover',id=crypto.randomUUID();
 await seed(store,[a,b],room,2);await install(store,room);
 await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',old.session.device,'b',old.session.pub);
 const m=await channel(room,[a,b,old]),lines=[];
 for(let i=0;i<103;i++){
  const e=await m.send(0,'old '+i);
  const seq=await store.write(a.session,e);
  lines.push({seq,id:e.id,text:await m.read(1,{...e,seq,actor:'a'})});
 }
 await store.write(a.session,await a.event(room,'remove',lines[1].id,'',undefined,2));
 await store.run('UPDATE events SET posted=posted-? WHERE posted>0',week+1);
 await m.replace(2,next);
 const clients=[a,b,next];
 const keys=await Promise.all(clients.map(()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])));
 const packets=await Promise.all(clients.map((c,i)=>sealEndpoint(keys[i],id,room,c.session.device,{...m.snapshot(i),lines:i===2?lines:[]})));
 const step={room,before:2,after:104,leaves:packets.map(({device,hash})=>({device,hash}))};
 const request=await approve(b,old,next,(await store.run('SELECT rev FROM policy'))[0].rev,{id,rooms:[step]});
 const data={request,packages:[packets]};
 assert.equal(await advance(store,data),'frozen');
 const restore=()=>restoreVisible(store,next.session,keys[2],id,step,packets[2]);
 await assert.rejects(restore(),/snapshot/);
 await advance(store,data,true,await confirmDevice(next,keys[2],data));
 const snapshot=await restore();
 assert.deepEqual(snapshot.lines.map(l=>l.id),lines.slice(3).map(l=>l.id));
 await assert.rejects(store.pull(old.session,room),/denied/);
 const device=endpoint(room,next,snapshot);
 const e=await device.send('new');
 const seq=await store.write(next.session,e);
 assert.equal(await m.read(0,{...e,seq,actor:'b'}),'new');
 await store.write(a.session,await a.event(room,'remove',lines[3].id,'',undefined,4));
 assert.equal((await restore()).lines.length,99);
 await store.run("INSERT INTO blocks VALUES('a','b')");
 await assert.rejects(restore(),/denied/);
 console.log('swap, frozen, expired, repeated restore after withdrawal, new send, block passed');
});

await isolated(async store=>{
 const room='expiry/join';
 await seed(store,[a,b],room,2);await install(store,room);
 await store.run("UPDATE members SET since=2 WHERE uid='b'");
 await store.run(`INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES
 (1,?1,'prior','a',1,'post','','before'),(2,?1,'child','a',2,'post','prior','after')`,room);
 for(const data of [await store.pull(b.session,room), (await store.shared([b.session],room))[0]]){
  assert.equal(data.length,1);
  assert.equal(data[0].target,'');
 }
 assert.equal((await store.shared([a.session],room))[0][1].target,'prior');
 await store.run("UPDATE rooms SET frozen=1");
 await assert.rejects(store.pull(a.session,room),/denied/);
 assert.deepEqual(await store.shared([a.session,b.session],room),[null,null]);
 console.log('pre-join parent hidden, freeze closed');
});
