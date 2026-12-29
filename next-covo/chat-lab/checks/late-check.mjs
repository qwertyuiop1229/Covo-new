import {relay,until} from '../socket.mjs';
import {seed,client,channel} from '../fixture.mjs';
import assert from 'node:assert/strict';
const clients=await Promise.all(['owner','b','c'].map(client));
const [a,b,c]=clients,room='delayed/general';
await relay(clients,[room],true,async({open,store,command})=>{
 await seed(store,clients,room);
 const m=await channel(room,clients);
 const first=await m.send(0,'first');
 await store.write(a.session,first);
 // Populate a long tail of unrelated synthetic SQL rows outside metering.
 for(let i=0;i<12;i++)await store.run(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1000)
 INSERT INTO events(room,raw_id,actor,seq,epoch,kind,target,wire)
 SELECT ?,'test-'||(?+x),'owner',1+?+x,2,'post','','fixture' FROM n`,room,i*1000,i*1000);
 const peers=await Promise.all(clients.map((_,i)=>open(i,room,12001)));
 const r1=await b.event(room,'read',first.id,'',undefined,2);
 const r2=await c.event(room,'read',first.id,'',undefined,2);
 await command(room,'metrics');
 peers[1].send(r1);
 await until(()=>peers.every(p=>p.reads.get(first.id)?.size===1),'late read');
 console.log('late after 12000',await command(room,'metrics'));
 await command(room,'cold');
 peers[1].send(r1);peers[2].send(r2);
 await until(()=>peers.every(p=>p.reads.get(first.id)?.size===2),'restart');
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE target=?",first.id))[0].n,2);
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE actor=?",JSON.stringify(['b'])))[0].n,1);
 console.log('cold + duplicate coalesced',await command(room,'metrics'));
 // Place the existing receipts inside a completed lookup page.
 for(let i=12004;i<=12032;i++)await store.run("INSERT INTO events(room,raw_id,actor,seq,epoch,kind,target,wire) VALUES(?,?,'owner',?,2,'post','','fixture')",room,'more-'+i,i);
 await command(room,'cold');
 const resumed=await open(1,room,12032);
 await command(room,'metrics');
 resumed.send(r1);
 const marker=await m.send(1,'barrier');
 resumed.send(marker);
 await until(()=>resumed.acks.has(marker.id),'marker');
 await new Promise(r=>setTimeout(r,150));
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE target=?",first.id))[0].n,2);
 assert.deepEqual(resumed.errors,[]);
 const metrics=await command(room,'metrics');
 assert.ok(metrics.reads<1000);
 console.log('packed read deduplication',metrics);
 const del=await a.event(room,'remove',first.id,'',undefined,2);
 peers[0].send(del);
 await until(()=>peers.every(p=>!p.reads.has(first.id)),'remove');
 const gone=await open(1,room,12001);
 assert.equal(gone.reads.size,0);
 console.log('delayed receipt after deletion hidden');
});
