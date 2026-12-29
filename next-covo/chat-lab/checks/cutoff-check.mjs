import {relay,until} from '../socket.mjs';
import {seed,client,channel} from '../fixture.mjs';
import assert from 'node:assert/strict';
const clients=await Promise.all(['owner','other'].map(client));
const [a,b]=clients,rooms=['primary/general','secondary/general'];
await relay(clients,rooms,true,async({open,store,command})=>{
 const models=[];
 for(const room of rooms){
  await seed(store,clients,room);
  models.push(await channel(room,clients));
 }
 const delays=[],loss=[],commit=[];
 for(let i=0;i<30;i++){
  // Test-only reset between independent attempts.
  await store.run('UPDATE users SET cutoff=0 WHERE uid=?',a.session.uid);
  const sockets=await Promise.all(rooms.flatMap(r=>[open(0,r,i*2),open(1,r,i*2)]));
  for(const [j,m] of models.entries()){
   const event=await m.send(0,'warm');
   sockets[2*j].send(event);
   await until(()=>sockets[2*j+1].events.some(e=>e.id===event.id),'warm');
  }
  if(i%2===0)await command(rooms[i%2],'stallClose');
  const start=performance.now();
  await command(rooms[i%2],'logout',{uid:a.session.uid});
  commit.push(performance.now()-start);
  await until(()=>sockets[0].blocked&&sockets[2].blocked,'cutoff notification');
  loss.push(performance.now()-start);
  for(const [j,m] of models.entries()){
   const room=rooms[j],revoked=sockets[2*j],peer=sockets[2*j+1];
   await assert.rejects(store.pull(a.session,room),/denied/);
   await assert.rejects(store.write(a.session,await m.send(0,'deny')),/denied/);
   await assert.rejects(open(0,room));
   const event=await m.send(1,'after');
   peer.send(event);
   await until(()=>peer.acks.has(event.id),'still usable');
   assert.ok(!revoked.events.some(e=>e.id===event.id));
   peer.ws.close();
  }
  await until(()=>sockets.every(p=>p.ws.readyState===3),'cutoff close');
  delays.push(performance.now()-start);
 }
 console.log({maxCommandMs:Math.ceil(Math.max(...commit)),maxBlockedMs:Math.ceil(Math.max(...loss)),missingClose:15});
 console.log('30 cutoffs across two rooms passed, max full verification ms',Math.ceil(Math.max(...delays)));
});
