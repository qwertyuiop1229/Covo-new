import assert from 'node:assert/strict';
import {relay,until} from '../socket.mjs';
import {seed,client,channel,dm} from '../fixture.mjs';
import {approve,swap} from '../swap.mjs';
const [peer,pc,phone,newPhone,newPC,rival]=await Promise.all(['other','me','me','me','me','me'].map(client));
const room='test/chat',pair='dm/test';
await relay([peer,pc,phone,newPhone,newPC,rival],[room,pair],true,async({open,store,command})=>{
 await seed(store,[peer,pc],room,2);
 await seed(store,[peer,pc],pair);
 await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',phone.session.device,'me',phone.session.pub);
 const group=await channel(room,[peer,pc,phone]);
 const sockets=await Promise.all([0,1,2].map(i=>open(i,room)));
 const revision=async()=>(await store.run('SELECT rev FROM policy'))[0].rev;
 let direct=await dm(pair,[peer,phone]);
 for(const [idx,keeper,old,next,n] of [[2,pc,phone,newPhone,3],[1,newPhone,pc,newPC,4]]){
  const prior=await revision();
  const stale=await group.send(idx,'stale');
  const oldDm=await direct.send(0,'previous');
  const proof=await approve(keeper,old,next,prior);
  await assert.rejects(swap(store,{...proof,old:keeper.session.device}),/proof/);
  await assert.rejects(swap(store,await approve(keeper,old,peer,prior)),/identity/);
  // Force a UNIQUE collision after UPDATE. The entire trigger must roll back.
  await assert.rejects(swap(store,await approve(keeper,old,{...next,session:{...next.session,device:peer.session.device}},prior)));
  assert.equal(await revision(),prior);
  await store.pull(old.session,room);
  const other=await approve(keeper,old,rival,prior);
  const attempts=await Promise.allSettled([swap(store,proof),swap(store,structuredClone(proof))]);
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);
  await assert.rejects(swap(store,other));
  await assert.rejects(swap(store,proof));
  await command(room,'refresh');
  await until(()=>sockets[idx].blocked,'old blocked');
  await assert.rejects(store.write(old.session,stale),/denied/);
  await assert.rejects(store.pull(old.session,pair),/denied/);
  await assert.rejects(store.write(peer.session,oldDm),/denied/);
  await assert.rejects(store.write(peer.session,await group.send(0,'during rotation')),/denied/);
  const rev=await revision();
  const epoch=await group.replace(idx,next);
  const newDm=await dm(pair,[peer,next],idx===2?2:3);
  // Test harness completes each validated rotation; a stale version cannot thaw.
  const thaw=(name,e,v)=>store.run('UPDATE rooms SET frozen=0,epoch=? WHERE id=? AND frozen=1 AND epoch<? AND (SELECT rev FROM policy)=? RETURNING id',e,name,e,v);
  assert.equal((await thaw(room,epoch,prior)).length,0);
  assert.equal((await thaw(room,epoch,rev)).length,1);
  assert.equal((await thaw(pair,idx===2?2:3,await revision())).length,1);
  await assert.rejects(store.write(peer.session,oldDm),/denied/);
  await assert.rejects(store.write(next.session,stale));
  sockets[idx]=await open(n,room);
  for(const j of [0,1,2]){
   const msg=await group.send(j,'round '+j);
   sockets[j].send(msg);
   await until(()=>sockets.every(p=>p.events.at(-1)?.id===msg.id),'new epoch');
   for(const k of [0,1,2])if(j!==k)assert.equal(await group.read(k,sockets[k].events.at(-1)),'round '+j);
  }
  for(const j of [0,1]){
   const msg=await newDm.send(j,'dm '+j);
   const seq=await store.write([peer,next][j].session,msg);
   const [event]=await store.pull([next,peer][j].session,pair,seq-1);
   assert.equal(await newDm.read(1-j,event),'dm '+j);
  }
  direct=newDm;
  assert.equal((await store.run("SELECT count(*) n FROM devices WHERE uid='me' AND revoked=0"))[0].n,2);
  console.log(idx,'swap, conflict, rollback, revoked, MLS 3 endpoints and new Olm pair OK');
 }
});
