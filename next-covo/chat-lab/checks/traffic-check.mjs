import assert from 'node:assert/strict';
import {arrival,busy,receiptOffset,receiptInterval,carry,draftSignal,observeTyping,fullIndicator,typingFallback} from '../channel-traffic.mjs';
const state=()=>({room:'r',roster:Array(180)});
const s=state();
assert.ok(!draftSignal(s,'r',0));
for(const t of [10,200,500])arrival(s,t);
assert.equal(receiptInterval(s,501),120000);
for(let prev=0;prev<6;prev++){
 const offsets=Array.from({length:6},(_,i)=>receiptOffset(s,i,prev,6,i!==0,501));
 assert.equal(offsets[(prev+1)%6],0);
 assert.equal(offsets.filter(x=>x<=1200).length,1);
 assert.equal(new Set(offsets).size,6);
}
assert.ok(!draftSignal(s,'other',700)&&draftSignal(s,'r',700));
assert.ok(!carry(s,{room:'other',cmd:'seen'},750).typing);
assert.ok(carry(s,{room:'r',cmd:'seen'},760).typing);
assert.ok(!carry(s,{room:'r',cmd:'seen'},780).typing);
assert.ok(!typingFallback(s,'r',4200));
assert.ok(draftSignal(s,'r',800));
assert.ok(!carry(s,{room:'r',cmd:'publish'},850).typing&&!s.typingUntil);
observeTyping(s,'r',1,900);observeTyping(s,'r',1,950);
assert.ok(fullIndicator(s,960));assert.equal(s.typists.size,1);
observeTyping(s,'r',2,1000);
assert.ok(fullIndicator(s,1050));
assert.ok(!busy(s,3700));
assert.equal(receiptInterval(s,3700),60000);
assert.equal(receiptInterval({roster:[1,2]},500),3500);
for(const senders of [1,2,6,30,60,180]){
 for(const delay of [700,3000])for(const latency of [200,1200]){
  const active=Array.from({length:senders},state);
  let count=0,prior=0;
  // Round robin, no piggyback credit. Transport delay applies to both
  // notifications and posts. Process events in actual time order.
  const events=new Map();
  function at(t,fn){if(!events.has(t))events.set(t,[]);events.get(t).push(fn)}
  for(let i=0;i<7200;i++){
   const time=i*500,d=i%senders,p=active[d];
   at(time+delay+latency,()=>{for(let j=0;j<active.length;j++)if(j!==d)arrival(active[j],time+delay+latency)});
   at(time+350,()=>{
    if(time-p.last<5000)return;
    p.last=time;prior++;
    const send=t=>{
     count++;
     at(t+latency,()=>{for(let j=0;j<active.length;j++)if(j%30!==d%30)observeTyping(active[j],'r',d%30,t+latency)});
    };
    if(!draftSignal(p,'r',time+350))send(time+350);
    else if(delay>=1600)at(time+1600,()=>{if(!fullIndicator(p,time+1600))send(time+1600)});
   });
  }
  for(let t=0;t<=3605000;t+=50)for(const fn of events.get(t)??[])fn();
  assert.ok(count<=prior);
  console.log(JSON.stringify({senders,delay,latency,prior,count}));
 }
}
