import {readFileSync,writeFileSync} from 'node:fs';
import {isolated,seed} from './fixture.mjs';
import {install,week,maintain,pin,pinData} from './expiry.mjs';
import {encode} from '../../src/crypto/deviceKeys.ts';
import assert from 'node:assert/strict';
const dry=process.argv.includes('--estimate');
const json=f=>JSON.parse(readFileSync(f+'.json','utf8'));
const results=dry?['a','b','c'].map(i=>({room:'expiry/'+i,count:2400})):json('full-40k8');
const summary={};
const clients=Array.from({length:60},(_,i)=>({session:{uid:'u'+i%30,device:'dev'+i,pub:'pub'+i,at:100}}));
const {publicKey,privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const owner=clients[0].session;
owner.pub=encode(await crypto.subtle.exportKey('spki',publicKey));
const day=86400000;
summary.count=results.reduce((sum,r)=>sum+r.count,0);
assert.equal(summary.count,7200);
if(!dry){
 assert.ok(results.every(r=>r.ms>=3600000&&r.talk.sockets===60&&r.reopen.sockets===60&&r.count===2400));
 for(const [label,fn] of Object.entries({conversation:r=>r.talk,opening:r=>r.setup,reconnect:r=>r.reopen}))
  summary[label]=Object.fromEntries(['reads','writes'].map(k=>[k,results.reduce((sum,r)=>sum+fn(r)[k],0)]));
 summary.bytes=results.reduce((sum,r)=>sum+r.initial+r.sent+r.reopenBytes,0);
 summary.frames=summary.count*59;
 const times=rows=>{
  const sorted=rows.sort((a,b)=>a-b);
  return {count:sorted.length,median:sorted[Math.floor(sorted.length/2)],mean:Math.round(sorted.reduce((a,b)=>a+b,0)/sorted.length),p95:sorted[Math.ceil(sorted.length*.95)-1]};
 };
 const latency=(sets,n)=>times(sets.flatMap(r=>r.delays.slice(0,n)));
 summary.receiptMs={before:latency(json('baseline-40k7'),60),after:latency(results,60),full:latency(results,2400)};
 summary.durationSec=Math.max(...results.map(r=>r.ms))/1000;
}
await isolated(async s=>{
 const totals=label=>{summary[label]={reads:s.reads,writes:s.writes};s.reset()};
 const clock=Date.now();
 let notice=0;
 s.expired=(_,rows)=>{notice+=60*Buffer.byteLength(JSON.stringify({expired:rows.map(e=>e.seq)}))};
 let waveCount=0;
 for(const [i,{room,count,head}] of results.entries()){
  await seed(s,clients.slice(0,30),room,59);
  if(!i)for(const {session:c} of clients.slice(30))await s.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',c.device,c.uid,c.pub);
  await s.run('INSERT INTO servers VALUES(?,?,0)',room,'u0');
  await s.run('UPDATE rooms SET server=? WHERE id=?',room,room);
  await install(s,room);
  const waves=dry?Array.from({length:count},(_,i)=>i%10===9?2:1):json('full-40k8-waves-'+room.at(-1));
  const events=count+waves.reduce((a,b)=>a+b,0);
  assert.equal(waves.length,count);assert.ok(waves.every(n=>Number.isInteger(n)&&n>=1&&n<=29));
  if(!dry)assert.equal(events,head);
  waveCount+=events-count;
  const input=JSON.stringify(waves);
  for(let d=0;d<8;d++){
   await s.run(`WITH RECURSIVE series(i,k,n) AS
    (SELECT key+1,0,value FROM json_each(?1) UNION ALL SELECT i,k+1,n FROM series WHERE k<n),
    combinations AS (SELECT i,k,printf('%08x-1234-4321-8123-%012d',i,i+?2) mid FROM series)
    INSERT INTO events SELECT row_number() OVER(ORDER BY i,k)+?3,?4,CASE WHEN k=0 THEN unhex(replace(mid,'-','')) ELSE 'batch:' END,
    CASE WHEN k=0 THEN 'u0' ELSE '["u1"]' END,59,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
    CASE WHEN k=0 THEN '' ELSE mid END,CASE WHEN k=0 THEN 'sample' ELSE '' END,k>0,?5,0 FROM combinations`,
    input,d*count,d*events,room,clock+day*d);
  }
 }
 if(dry){
  await s.run(`INSERT INTO read_waves SELECT room,(seq-1)/32,max(seq),json_group_array(json_array(seq,target,epoch,actor)) FROM events WHERE grouped=1 GROUP BY room,(seq-1)/32`);
  await s.run('DELETE FROM events WHERE grouped=1');
  await s.run('DELETE FROM receipt_pages');await s.run('DELETE FROM receipt_blocks');
 }
 summary.receiptRows=waveCount;
 s.reset();
 for(const {room,count} of results){
  for(let i=50;i<=count;i+=50){
   const id=i.toString(16).padStart(8,'0')+'-1234-4321-8123-'+String(i).padStart(12,'0');
   const v=i/50-1;
   const proof=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,pinData(owner,room,id,true,v));
   await pin(s,owner,room,id,true,v,proof);
  }
 }
 totals('pins');
 let expired=0;
 for(const {room,count} of results){
  let r,removed=0;
  do{
   r=await maintain(s,room,clock+week);
   removed+=r.expired;
  }while(r.more);
  assert.equal(removed,count-Math.floor(count/50));expired+=removed;
 }
 totals('sweep');
 if(dry)assert.equal((await s.run("SELECT count(*) n FROM read_waves w,json_each(w.items) j WHERE NOT EXISTS(SELECT 1 FROM events p WHERE p.room=w.room AND p.grouped=0 AND p.id=json_extract(j.value,'$[1]') AND p.wire<>'')"))[0].n,0);
 summary.expired=expired;summary.noticeBytes=notice;
 assert.equal((await s.run("SELECT count(*) n FROM events WHERE typeof(raw_id)='blob' AND wire='' AND length(raw_id)=16"))[0].n,expired);
 if(!dry)for(const [name,parts] of Object.entries({actual:['opening','conversation','reconnect'],withSweep:['opening','conversation','reconnect','pins','sweep']})){
  summary[name]=Object.fromEntries(['reads','writes'].map(k=>[k,parts.reduce((sum,p)=>sum+summary[p][k],0)]));
 }
 if(!dry){
  const media=json('media-load-40k8');
  summary.media=media;
  summary.withMedia={reads:media.reads+summary.withSweep.reads,writes:media.writes+summary.withSweep.writes};
  summary.rotation=json('rotation-load');
  summary.total=Object.fromEntries(['reads','writes'].map(k=>[k,summary.withMedia[k]+summary.rotation[k]]));
  summary.remainingTo40=40000-summary.total.writes;
 }
 console.log(summary);
 writeFileSync(dry?'cleanup-40k11-estimate.json':'full-40k8-report.json',JSON.stringify(summary,null,2));
});
