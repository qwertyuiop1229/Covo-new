import {isolated} from './fixture.mjs';
import {install,maintain,week} from './expiry.mjs';
import assert from 'node:assert/strict';
const room='expiry/race';
await isolated(async s=>{
 await assert.rejects(install(s,'old/channel'),/legacy/);
 await s.run("INSERT INTO rooms VALUES(?,NULL,1,0)",room);
 await install(s,room);
 await s.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<103)
 INSERT INTO events SELECT i,?,printf('%036d',i),'a',1,'post','','wire',0,1,0 FROM series`,room);
 const db=s.db;
 const competing={run:s.run.bind(s),db:{prepare:q=>db.prepare(q),batch:async ops=>{
  await s.run("UPDATE rooms SET frozen=1 WHERE id=?",room);
  return db.batch(ops);
 }}};
 await assert.rejects(maintain(competing,room,week+1),/malformed JSON/);
 assert.equal((await s.run("SELECT count(*) n FROM events WHERE wire=''"))[0].n,0);
 assert.equal(await maintain(s,room,week+1),false);
 await s.run("UPDATE rooms SET frozen=0 WHERE id=?",room);
 s.reset();
 const calls=Array.from({length:60},()=>maintain(s,room,week+1));
 assert.equal(new Set(calls).size,1);
 const [result]=await Promise.all(calls);
 assert.equal(result.expired,3);
 assert.equal((await s.run('SELECT version FROM maintenance'))[0].version,1);
 console.log('frozen batch rolled back, 60 concurrent starts coalesced',s.reads,s.writes);
});
