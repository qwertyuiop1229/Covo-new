import assert from 'node:assert/strict';
import {relay,until} from '../socket.mjs';
import {client,seed,channel} from '../fixture.mjs';
import {endpoint} from '../multi.mjs';
const room='dm/multi/test',clients=await Promise.all(['a','b','a','b'].map(client));
await relay(clients,[room],true,async({open,command,store})=>{
 await seed(store,clients.slice(0,2),room,3);
 for(const {session:s} of clients.slice(2))await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
 const model=await channel(room,clients);
 const devices=clients.map((c,i)=>endpoint(room,c,model.snapshot(i)));
 const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
 const expected=new Map();
 const delivered=devices.map(()=>new Map());
 async function collect(i,records){
  for(const e of records){
   const entry=expected.get(e.id);
   assert.ok(entry&&!delivered[i].has(e.id));
   const value=entry.i===i?entry.text:await devices[i].read(e);
   assert.equal(value,entry.text);
   delivered[i].set(e.id,value);
  }
 }
 await command(room,'metrics');
 for(let r=0;r<5;r++){
  const packets=await Promise.all(devices.map(async(d,i)=>{
   const text='round '+r+' client '+i;
   const e=await d.send(text);expected.set(e.id,{i,text});
   return e;
  }));
  packets.forEach((e,i)=>peers[i].send(e));
  await until(()=>peers.every((p,i)=>p.events.length===expected.size&&p.acks.has(packets[i].id)),'concurrent');
  for(const [i,p] of peers.entries()){
   assert.deepEqual(p.events.map(e=>e.id),peers[0].events.map(e=>e.id));
   assert.deepEqual(p.errors,[]);
   await collect(i,p.events.slice(-4));
  }
 }
 console.log('4 concurrent endpoints x5, 20 unique events, 60 successful decryptions',await command(room,'metrics'));
 const last=peers[3].after;
 peers[3].ws.terminate();
 for(let i=0;i<104;i++){
  const text='catchup '+i,j=i%3,e=await devices[j].send(text);
  expected.set(e.id,{i:j,text});peers[j].send(e);
  await until(()=>peers.slice(0,3).every(p=>p.events.at(-1)?.id===e.id),'live');
  for(let k=0;k<3;k++)await collect(k,peers[k].events.slice(-1));
 }
 peers[3]=await open(3,room,last);
 assert.equal(peers[3].events.length,104);
 await collect(3,peers[3].events);
 for(const d of delivered)assert.deepEqual([...d],[...delivered[0]]);
 const reply=await devices[3].send('reply');
 peers[3].send(reply);peers[3].send(reply);
 await until(()=>peers.every(p=>p.events.at(-1)?.id===reply.id),'reply');
 for(let j=0;j<3;j++)assert.equal(await devices[j].read(peers[j].events.at(-1)),'reply');
 await assert.rejects(store.write(clients[1].session,await clients[1].event(room,'post','',reply.wire,reply.id,3)),/device MLS/);
 assert.equal((await store.run('SELECT count(*) n FROM events'))[0].n,125);
 console.log('104 catchup, post-resume reply, forged device and duplicate rejected');
});
