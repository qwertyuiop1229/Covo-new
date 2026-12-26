import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import {relay,until} from './socket.mjs';
import {client,seed,dm,channel} from './fixture.mjs';
const log=[],clients=[];
for(let i=0;i<30;i++)clients.push(await client('u'+i));
const cases=[['dm/pair',2],['two/chat',2],['ten/chat',10],['twenty/chat',20],['thirty/chat',30]];
const median=values=>{const ordered=[...values].sort((a,b)=>a-b);return (ordered[1]+ordered[2])/2};
const sum=peers=>peers.reduce((n,p)=>n+p.stats().rx+p.stats().tx,0);
for(const [room,n] of cases){
 const members=clients.slice(0,n);
 const m=await (room.startsWith('dm/')?dm:channel)(room,members);
 const steps=[];
 for(let j=0;j<4;j++){
  const i=j%2,post=await m.send(i,'短文'+j);
  const readers=members.map((_,k)=>k).filter(k=>k!==i);
  const receipts=await Promise.all(readers.map(k=>members[k].event(room,'read',post.id,'',undefined,n-1)));
  for(const k of readers)assert.equal(await m.read(k,{...post,actor:members[i].session.uid,seq:n+j}),'短文'+j);
  steps.push({i,post,readers,receipts});
 }
 for(const batch of [false,true]){
  await relay(members,[room],batch,async({open,command,store})=>{
   await seed(store,members,room);
   const peers=await Promise.all(members.map((_,i)=>open(i,room)));
   const setup=await command(room,'metrics'),start=sum(peers);
   await pause(200);assert.equal(sum(peers),start);
   const delivery=[],seen=[];
   for(const {i,post,readers,receipts} of steps){
    const t=performance.now();
    peers[i].send(post);
    await until(()=>peers.every(p=>p.events.at(-1)?.id===post.id),'message');
    delivery.push(performance.now()-t);
    readers.forEach((k,j)=>peers[k].send(receipts[j]));
    await until(()=>peers.every(p=>p.reads.get(post.id)?.size===n-1),'reads');
    seen.push(performance.now()-t);
    for(const p of peers)assert.deepEqual(p.errors,[]);
   }
   const bytes=sum(peers)-start;
   const metrics=await command(room,'metrics');
   const result={room,n,batch,posts:4,bytes,openingBytes:start,setup,metrics,
    delivery:median(delivery),seen:median(seen),deliverySamples:delivery,seenSamples:seen};
   console.log(room,batch,bytes,metrics.reads,metrics.writes,result.delivery.toFixed(1),result.seen.toFixed(1));
   log.push(result);
  });
 }
}
writeFileSync('ws-results.json',JSON.stringify(log,null,2)+'\n');
