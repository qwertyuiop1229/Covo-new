import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const rooms=JSON.parse(readFileSync(process.argv[2]??'soak-results.json','utf8'));
assert.equal(rooms.length,3);
for(const r of rooms){
 assert.ok([120,2400].includes(r.count));
 assert.equal(r.metrics.sockets,20);
 assert.equal(r.count,rooms[0].count);
 if(r.count===2400){
  assert.ok(r.ms>=3600000);
  assert.equal(r.snapshots.length,20);
  assert.ok(r.snapshots.every(v=>v.sockets===20&&v.writes>=240));
 }
 assert.equal(r.restoreCount,r.count/60);
}
const sum=fn=>rooms.reduce((n,r)=>n+fn(r),0);
const opening=sum(r=>r.opening);
for(const factor of rooms[0].count===2400?[1]:[1,10,20]){
 const posts=sum(r=>r.count)*factor;
 const reads=sum(r=>r.setup.reads+factor*r.metrics.reads);
 const writes=sum(r=>r.setup.writes+factor*r.metrics.writes);
 const connections=sum(r=>r.setup.sockets+factor*r.restoreCount);
 const bytes=opening+factor*sum(r=>r.restore+r.tx);
 const minutes=factor*rooms[0].count/40;
 // Lab control calls excluded. DO metering assumptions documented in README.
 const requests=connections+posts*20/20;
 const duration=rooms.length*minutes*60*.125;
 if(rooms[0].count===2400){
  const usage={read:reads/5e6,write:writes/1e5,requests:requests/1e5,
   duration:duration/13000,worker:connections/1e5,storage:rooms[0].databaseBytes/5e8};
  console.log({usage,withinHalf:Object.values(usage).every(v=>v<=.5),
   databaseBytes:rooms[0].databaseBytes,
   receiveP95:rooms.map(r=>r.deliveryP95),allReadsP95:rooms.map(r=>r.readP95)});
 }
 // Short tests miss block boundaries. Show a separate reserve for two full
 // 4096-event scans per channel/hour and up to 16 bucket rows per block.
 if(process.argv[2]?.includes('40h-timed')&&minutes===60){
  const extra=rooms.reduce((r,x)=>{
   const events=x.metrics.writes-Math.floor(x.metrics.writes/65);
   const blocks=Math.floor(events*factor/4096);
   const pages=Math.floor(events*factor/64)-Math.floor(events/64)*factor;
   return {reads:r.reads+blocks*4096+pages*64,writes:r.writes+blocks*16+pages};
  },{reads:0,writes:0});
  console.log({estimatedWithBoundaryReserve:{reads:reads+extra.reads,writes:writes+extra.writes}});
 }
 console.log({minutes,posts,connections,bytes,reads,writes,requests,duration,
  percent:{reads:reads/50000,writes:writes/1000,requests:requests/1000,duration:duration/130}});
}
