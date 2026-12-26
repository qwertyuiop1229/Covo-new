import {isolated,seed,client,channel} from './fixture.mjs';
import {receipts} from './relay.mjs';
import {install} from './expiry.mjs';
import assert from 'node:assert/strict';
await isolated(async s=>{
 const a=await client('a'),b=await client('b'),cs=[a,b],room='expiry/test';
 await seed(s,cs,room);await install(s,room);
 const m=await channel(room,cs);
 for(let i=0;i<35;i++){
 const p=await m.send(0,'hello');const seq=await s.write(a.session,p);
 await s.shared(cs.map(c=>c.session),room,seq-1);
 const items=[{session:b.session,event:await b.event(room,'read',p.id)}];
 assert.ok(await receipts(s,room,items));
 const [r]=await s.shared([a.session],room,seq);
 assert.equal(r[0].seq,seq+1);assert.equal((await s.pull(a.session,room,seq))[0].target,p.id);
 s.readers.clear();assert.ok(!await receipts(s,room,items));
 }
 const first=await s.pull(a.session,room);
 const last=await s.pull(a.session,room,first.at(-1).seq);
 const all=first.concat(last);
 assert.equal(all.length,70);assert.equal(new Set(all.map(e=>e.seq)).size,70);
 const id=first[0].id;
 await s.write(a.session,await a.event(room,'remove',id));
 assert.ok(!(await s.pull(b.session,room)).some(r=>r.target===id&&r.kind==='read'));
 await s.role(a.session,room,'b','ban');
 await assert.rejects(s.pull(b.session,room));
 assert.deepEqual(await s.shared([b.session],room),[null]);
 console.log('35 posts and receipts, pagination, withdrawal and ban OK')
})
