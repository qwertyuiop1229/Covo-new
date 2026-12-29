import {isolated} from './fixture.mjs';
import {install,maintain,week} from './expiry.mjs';
import assert from 'node:assert/strict';
const room='expiry/general';
await isolated(async s=>{
 await s.run("INSERT INTO rooms VALUES('expiry/general',NULL,1,0)");
 await install(s,room);
 for(let i=0;i<24;i++)await s.run(`WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<300),
 p AS (SELECT n+?1 AS id FROM series), off(k) AS (VALUES(0),(1),(2),(3)),
 numbered AS (SELECT id,k,row_number() OVER(ORDER BY id,k)+?2 AS seq FROM p CROSS JOIN off
 WHERE k<=CASE WHEN id%10=0 THEN 3 WHEN id%2=1 THEN 1 ELSE 2 END)
 INSERT INTO events SELECT seq,'expiry/general',CASE WHEN k=0 THEN printf('%08x%028d',id,id) ELSE 'batch:' END,
 CASE WHEN k=0 THEN 'a' ELSE '["b"]' END,1,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
 CASE WHEN k=0 THEN '' ELSE printf('%08x%028d',id,id) END,CASE WHEN k=0 THEN 'wire' ELSE '' END,k>0,?3,k=0 AND id%50=1 FROM numbered`,i*300,i*780,week);
 for(const t of [2*week,3*week]){
  s.reset();
  let expired=0,related=0,r;
  do{
   r=await maintain(s,room,t);
   expired+=r.expired;related+=r.related;
  }while(r.more);
  console.log({expired,related,reads:s.reads,writes:s.writes});
  assert.equal(expired,t===2*week?6958:0);
  assert.equal(await maintain(s,room,t),false);
  for(const table of ['receipt_pages','receipt_blocks']){
   assert.equal((await s.run("SELECT count(*) n FROM "+table+" WHERE instr(items,'00000002')"))[0].n,0);
   assert.ok((await s.run("SELECT count(*) n FROM "+table+" WHERE instr(items,'00000001')"))[0].n);
  }
 }
});
