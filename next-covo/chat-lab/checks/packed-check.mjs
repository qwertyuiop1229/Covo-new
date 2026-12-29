import assert from 'node:assert/strict';
import {isolated,seed,channel,dm,client} from '../fixture.mjs';
import {install,week,maintain} from '../expiry.mjs';
import {Store} from '../store.mjs';
const [a,b]=await Promise.all(['a','b'].map(client));
await isolated(async store=>{
 for(const room of ['expiry/marker','dm/expiry/marker','dm/multi/expiry/marker']){
  await seed(store,[a,b],room);
  await install(store,room);
  const m=await (room.startsWith('dm/expiry/')?dm:channel)(room,[a,b]);
  const rows=[];
  for(let i=0;i<103;i++){
   const p=await m.send(0,'line '+i);
   rows.push(p);await store.write(a.session,p);
  }
  const deletion=await a.event(room,'remove',rows[1].id);
  const seq=await store.write(a.session,deletion);
  assert.equal(await store.write(a.session,deletion),seq);
  const time=Date.now()+week+5000;
  assert.equal((await maintain(store,room,time)).expired,2);
  const cold=new Store(store.db);
  const markers=await cold.run("SELECT seq,lower(hex(raw_id)) AS raw,length(raw_id) AS n FROM events WHERE room=? AND typeof(raw_id)='blob' AND wire='' ORDER BY seq",room);
  assert.equal(markers.length,3);
  for(const p of markers){
   assert.equal(p.n,16);
   assert.equal(p.raw,rows[p.seq-1].id.replaceAll('-',''));
  }
  const sync=await cold.pull(b.session,room);
  const pages=await cold.shared([a.session,b.session],room);
  for(const list of [sync,...pages]){
   assert.deepEqual(list.slice(0,3).map(p=>p.id),rows.slice(0,3).map(p=>p.id));
   assert.ok(list.slice(0,3).every(p=>p.wire===''&&!p.actor));
  }
  await Promise.all(Array.from({length:60},(_,i)=>assert.rejects(cold.write(a.session,rows[i%3]),/denied/)));
  for(const p of rows.slice(0,3)){
   for(const kind of ['read','remove'])await assert.rejects(cold.write(a.session,await a.event(room,kind,p.id)),/denied/);
   const retry=await a.event(room,'post',p.id,rows.at(-1).wire,rows.at(-1).id);
   await assert.rejects(cold.write(a.session,retry),/denied/);
  }
  assert.equal(await cold.write(a.session,rows[3]),4);
  assert.equal((await cold.run('SELECT count(*) n FROM events WHERE room=?',room))[0].n,104);
  console.log(room,'UUID verified bit for bit, exact retries and 60 concurrent replays checked');
 }
});
