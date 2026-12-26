import {relay,until} from './socket.mjs';
import {client,seed,channel} from './fixture.mjs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const clients=[],room='spaced/text',results=[];
for(let i=0;i<20;i++)clients.push(await client('u'+i));
const m=await channel(room,clients);
for(const windowMs of [180,280]){
 await relay(clients,[room],true,async({open,command,store})=>{
  await seed(store,clients,room);
  const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
  const total=()=>peers.reduce((n,p)=>n+p.stats().rx+p.stats().tx,0);
  for(const gap of [0,40,40,40,250]){
   const post=await m.send(0,'short');
   const reads=await Promise.all(clients.slice(1).map(c=>c.event(room,'read',post.id,'',undefined,19)));
   await command(room,'metrics');const start=total();
   peers[0].send(post);await until(()=>peers.every(p=>p.events.at(-1)?.id===post.id),'post');
   const t=performance.now();
   for(let i=0;i<19;i++){
    if(gap)await pause(Math.max(0,t+i*gap-performance.now()));
    peers[i+1].send(reads[i]);
   }
   await until(()=>peers.every(p=>p.reads.get(post.id)?.size===19),'wave');
   assert.ok(peers.every(p=>p.errors.length===0));
   const row={windowMs,gap,ms:Math.round(performance.now()-t),bytes:total()-start,...await command(room,'metrics')};
   console.log(row);results.push(row);
  }
 },windowMs);
}
writeFileSync('waves-40i.json',JSON.stringify(results,null,2)+'\n');
