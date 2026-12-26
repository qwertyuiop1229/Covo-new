import {relay,until} from './socket.mjs';
import {seed,client,channel} from './fixture.mjs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
const c=await Promise.all(['a','b','c'].map(client)),room='policy/general';
await relay(c,[room],true,async({open,store,command})=>{
 await seed(store,c,room);
 const m=await channel(room,c);
 const peers=await Promise.all(c.map((_,i)=>open(i,room)));
 // Extra sockets force the 180ms coalescing path. Multiple tabs share one identity.
 for(let i=0;i<7;i++)peers.push(await open(0,room));
 const post=await m.send(0,'test');
 peers[0].send(post);
 await until(()=>peers.every(p=>p.events.length===1),'warm');
 const receipt=async i=>c[i].event(room,'read',post.id,'',undefined,2);
 const [b,d]=await Promise.all([receipt(1),receipt(2)]);
 peers[1].send(b);peers[2].send(d);
 await pause(35);
 // Invalidate the cached snapshot directly, before the DO receives any notification.
 await store.run("UPDATE users SET cutoff=100 WHERE uid='b'");
 await until(()=>peers[0].reads.has(post.id),'other receipt');
 assert.deepEqual([...peers[0].reads.get(post.id)],['c']);
 await until(()=>peers[1].blocked,'denied');
 const rows=await store.run('SELECT actor FROM events WHERE target=?',post.id);
 assert.deepEqual(rows.map(r=>JSON.parse(r.actor)),[['c']]);
 const second=await m.send(0,'withdraw');
 peers[0].send(second);
 await until(()=>peers[2].events.length===2,'sent');
 peers[2].send(await c[2].event(room,'read',second.id,'',undefined,2));
 peers[0].send(await c[0].event(room,'remove',second.id,'',undefined,2));
 await until(()=>peers[2].events.at(-1)?.kind==='remove','withdrawn');
 await pause(300);
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE target=? AND kind='read'",second.id))[0].n,0);
 console.log('cached policy change during pending reads and withdrawal before flush passed');
});
