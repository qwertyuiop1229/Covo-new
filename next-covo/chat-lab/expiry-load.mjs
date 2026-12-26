import {isolated} from './fixture.mjs';
import {install,maintain,week} from './expiry.mjs';
import assert from 'node:assert/strict';
const live=process.argv.includes('--live');
let broadcastBytes=0;
const rooms=['expiry/a','expiry/b','expiry/c'];
await isolated(async s=>{
 if(live)s.expired=(_,list)=>{broadcastBytes+=60*Buffer.byteLength(JSON.stringify({expired:list.map(e=>e.seq)}))};
 for(const room of rooms){
 await s.run("INSERT INTO rooms VALUES(?,NULL,1,0)",room);
 await install(s,room);
 for(let i=0;i<64;i++)await s.run(`WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<300),
 p AS (SELECT n+?1 AS id FROM series), off(k) AS (VALUES(0),(1),(2),(3)),
 numbered AS (SELECT id,k,row_number() OVER(ORDER BY id,k)+?2 AS seq FROM p CROSS JOIN off
 WHERE k<=CASE WHEN id%10=0 AND ${live?0:1} THEN 3 WHEN id%2=1 THEN 1 ELSE 2 END)
 INSERT INTO events SELECT seq,?4,CASE WHEN k=0 THEN unhex(printf('%08x123443218123%012d',id,id)) ELSE 'batch:' END,
 CASE WHEN k=0 THEN 'a' ELSE '["b"]' END,1,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
 CASE WHEN k=0 THEN '' ELSE printf('%08x-1234-4321-8123-%012d',id,id) END,CASE WHEN k=0 THEN 'wire' ELSE '' END,k>0,?3,k=0 AND id%50=1 FROM numbered`,i*300,i*(live?750:780),week+Math.floor(i/8)*86400000,room);
 }
 s.reset();
 for(const room of rooms){
  let n=0,r,expired=0;
  do{r=await maintain(s,room,2*week);expired+=r.expired;n++}while(r.more);
  assert.equal(expired,2352);
  console.log(room,n,expired);
 }
 const totals=[s.reads,s.writes];
 const [{n}]=await s.run("SELECT count(*) n FROM events WHERE typeof(raw_id)='blob' AND wire='' AND length(raw_id)=16 AND wire=''");
 assert.equal(n,7056);
 console.log('cleanup 8 days 3 rooms',...totals,broadcastBytes);
});