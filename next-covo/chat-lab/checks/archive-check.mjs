import {client,seed,channel} from '../fixture.mjs';
import {relay,until} from '../socket.mjs';
import assert from 'node:assert/strict';
const c=await Promise.all(['a','b','c'].map(client)),room='long/general';
await relay(c,[room],true,async({open,command,store})=>{
 await seed(store,c,room);
 const group=await channel(room,c),post=await group.send(0,'original');
 await store.write(c[0].session,post);
 const first=await c[1].event(room,'read',post.id,'',undefined,2);
 await store.run("INSERT INTO events VALUES(2,?, 'batch:',?,2,'read',?,'',1)",room,'["b"]',post.id);
 // Deliberate eight-character ID collision; c has NOT read the real target.
 await store.run("INSERT INTO events VALUES(3,?, 'batch:',?,2,'read',?,'',1)",room,'["c"]',post.id.slice(0,8)+crypto.randomUUID().slice(8));
 for(let n=0;n<120;n++)await store.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<1000)
 INSERT INTO events SELECT i+?,?,'batch:','["b"]',2,'read',lower(hex(randomblob(16))),'',1 FROM series`,3+n*1000,room);
 const count=(await store.run('SELECT count(*) n FROM receipt_pages WHERE room=?',room))[0].n;
 const peers=await Promise.all(c.map((_,i)=>open(i,room,120003)));
 await command(room,'metrics');
 peers[1].send(first);peers[2].send(await c[2].event(room,'read',post.id,'',undefined,2));
 await until(()=>peers.every(p=>p.reads.has(post.id)),'cold');
 const metrics=await command(room,'metrics');
 assert.deepEqual([...peers[0].reads.get(post.id)],['c']);
 console.log({priorPages:count,...metrics});
 assert.ok(metrics.reads<count/2);
 const rows=await store.run("SELECT actor FROM events WHERE target=?",post.id);
 assert.equal(rows.length,2);
 console.log('120000 unrelated read events, first and last receipt exactly once');
});
