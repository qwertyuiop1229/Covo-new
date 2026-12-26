import {readFileSync,writeFileSync} from 'node:fs';
import {isolated,seed} from './fixture.mjs';
import {install,week,maintain} from './expiry.mjs';
import assert from 'node:assert/strict';
const results=JSON.parse(readFileSync('hour-40k4.json','utf8'));
const summary={};
const clients=Array.from({length:60},(_,i)=>({session:{uid:'u'+i%30,device:'dev'+i,pub:'pub'+i,at:100}}));
const day=86400000;
const n=results.reduce((sum,r)=>sum+r.count,0);
assert.ok(results.every(r=>r.ms>=3600000&&r.talk.sockets===60));
for(const [label,fn] of Object.entries({
 conversation:r=>r.talk,opening:r=>r.setup,reconnect:r=>r.reopen
}))summary[label]={reads:results.reduce((sum,r)=>sum+fn(r).reads,0),writes:results.reduce((sum,r)=>sum+fn(r).writes,0)};
summary.count=n;
summary.bytes=results.reduce((sum,r)=>sum+r.initial+r.sent+r.reopenBytes,0);
summary.frames=n*59;
await isolated(async s=>{
 const totals=label=>{summary[label]={reads:s.reads,writes:s.writes};s.reset()};
 const clock=Date.now();
 let notice=0;
 s.expired=(_,rows)=>{notice+=60*Buffer.byteLength(JSON.stringify({expired:rows.map(e=>e.seq)}))};
 for(const [i,{room}] of results.entries()){
  await seed(s,clients.slice(0,30),room,59);
  if(!i)for(const {session:c} of clients.slice(30))await s.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',c.device,c.uid,c.pub);
  await s.run('INSERT INTO servers VALUES(?,?,0)',room,'u0');
  await s.run('UPDATE rooms SET server=? WHERE id=?',room,room);
  await install(s,room);
 }
 async function populate(d){
  for(const {count,room} of results){
   const events=count*2+Math.floor(count/2);
   await s.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<?1),
   combinations AS (SELECT i,k,printf('%08x-1234-4321-8123-%012d',i,i+?2) mid FROM series CROSS JOIN
    (SELECT 0 k UNION ALL SELECT 1 UNION ALL SELECT 2) WHERE k<2 OR i%2=0)
   INSERT INTO events SELECT row_number() OVER(ORDER BY i,k)+?3,?4,CASE WHEN k=0 THEN mid ELSE 'batch:' END,
   CASE WHEN k=0 THEN 'u0' ELSE '["u1"]' END,59,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
   CASE WHEN k=0 THEN '' ELSE mid END,CASE WHEN k=0 THEN 'sample' ELSE '' END,k>0,?5,k=0 AND i%50=1 FROM combinations`,
   count,d*count,d*events,room,clock+day*d);
  }
 }
 s.reset();
 for(const {room} of results)for(const c of clients){
  await s.pull(c.session,room);await maintain(s,room,clock);
 }
 totals('openingAfter');
 await populate(0);
 s.reset();
 for(const {room,count} of results){
  const head=count*2+Math.floor(count/2);
  for(const c of clients){
   assert.equal((await s.pull(c.session,room,head)).length,0);
   assert.equal(await maintain(s,room,clock+3600000),false);
  }
 }
 totals('reconnectAfter');
 for(let i=1;i<8;i++)await populate(i);
 s.reset();
 let expired=0;
 for(const {room,count} of results){
  let r,removed=0;
  do{
   r=await maintain(s,room,clock+week);
   removed+=r.expired;
  }while(r.more);
  assert.equal(removed,count-Math.ceil(count/50));
  expired+=removed;
 }
 totals('sweep');
 summary.expired=expired;summary.noticeBytes=notice;
 for(const [name,parts] of Object.entries({actual:['opening','conversation','reconnect'],withSweep:['opening','conversation','reconnect','sweep'],afterModel:['openingAfter','conversation','reconnectAfter','sweep']})){
  summary[name]=Object.fromEntries(['reads','writes'].map(k=>[k,parts.reduce((sum,p)=>sum+summary[p][k],0)]));
 }
 console.log(summary);
 writeFileSync('hour-40k4-report.json',JSON.stringify(summary,null,2));
});
