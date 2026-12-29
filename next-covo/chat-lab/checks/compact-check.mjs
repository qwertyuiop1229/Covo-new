import {client,seed,channel} from '../fixture.mjs';
import {relay,until} from '../socket.mjs';
import assert from 'node:assert/strict';
const clients=await Promise.all(['a','b'].map(client)),room='compat/general';
await relay(clients,[room],true,async({store,open})=>{
 await seed(store,clients,room);
 const model=await channel(room,clients);
 const a=await open(0,room),legacy=await open(1,room,0,false),modern=await open(1,room);
 const l=legacy.stats().rx,n=modern.stats().rx;
 const items=[];
 for(let i=0;i<60;i++){
  const text='text '+i,packet=await model.send(0,text);
  items.push(packet);
  a.send(packet);
  await until(()=>[legacy,modern].every(p=>p.events.length===i+1),'delivery');
  assert.equal(await model.read(1,legacy.events[i]),text);
 }
 assert.deepEqual(legacy.events,modern.events);
 const stats={legacy:legacy.stats().rx-l,compact:modern.stats().rx-n};
 assert.ok(stats.compact<stats.legacy);
 const [row]=await store.run("SELECT count(*) n FROM events WHERE typeof(wire)='blob'");
 assert.equal(row.n,60);
 await store.run('UPDATE events SET wire=? WHERE seq=1',items[0].wire);
 for(let i=0;i<2;i++)assert.equal(await store.write(clients[0].session,items[i]),i+1);
 const again=await open(1,room);
 assert.deepEqual(again.events,legacy.events);
 const del=await clients[0].event(room,'remove',items[1].id);
 a.send(del);await until(()=>modern.events.length===61,'removal');
 const after=await open(1,room,0,false);
 assert.equal(after.events[1].wire,'');
 console.log('60 posts, mixed text and binary, replay, removal, bytes',stats);
});
