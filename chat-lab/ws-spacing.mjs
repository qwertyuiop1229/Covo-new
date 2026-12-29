import {relay,until} from './socket.mjs';
import {client,seed,channel} from './fixture.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const clients=[],room='spaced/text',results=[];
for(let i=0;i<20;i++)clients.push(await client('u'+i));
const m=await channel(room,clients);
const frames=[];
for(const size of [19,5,1]){
 const post=await m.send(0,'short');
 const reads=await Promise.all(clients.slice(1).map(c=>c.event(room,'read',post.id,'',undefined,19)));
 frames.push({size,post,reads});
}
for(const batch of [false,true]){
 await relay(clients,[room],batch,async({open,command,store})=>{
  await seed(store,clients,room);
  const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
  const total=()=>peers.reduce((n,p)=>n+p.stats().rx+p.stats().tx,0);
  for(const {size,post,reads} of frames){
   await command(room,'metrics');const start=total();
   peers[0].send(post);await until(()=>peers.every(p=>p.events.at(-1)?.id===post.id),'post');
   for(let i=0;i<19;i+=size){
    const end=Math.min(19,i+size);
    for(let j=i;j<end;j++)peers[j+1].send(reads[j]);
    await until(()=>peers.every(p=>p.reads.get(post.id)?.size===end),'wave');
   }
   assert.ok(peers.every(p=>p.errors.length===0));
   const metrics=await command(room,'metrics');
   const row={batch,waves:Math.ceil(19/size),bytes:total()-start,...metrics};
   console.log(JSON.stringify(row));results.push(row);
  }
 });
}
writeFileSync('spacing-40h.json',JSON.stringify(results,null,2)+'\n');
