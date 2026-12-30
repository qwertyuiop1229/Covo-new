import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {arrival,receiptInterval,receiptOffset,carry,draftSignal} from '../channel-traffic.mjs';
const source=readFileSync(new URL('../channel-ui.mjs',import.meta.url),'utf8');
const code=source.slice(source.indexOf(' function pending(s)'),source.indexOf(' async function details(s'));
assert.ok(code.includes('function mark('));
const state={room:'r',roster:Array.from({length:180},(_,i)=>({uid:i%30,device:i})),seen:0,sent:0,epoch:1,burst:0,lastAckDevice:null};
let now=10000;
const timers=new Map(), calls=[],doc={hidden:false},network={onLine:true};
let disconnectOnSend=false;
let paused=false;
const env={receiptPaused:()=>paused,state,receiptInterval,receiptOffset,keys:{uid:0,deviceId:0},client:'test',secondary:false,
 setTimeout(fn,ms){timers.set(fn,now+ms);return fn},clearTimeout(fn){timers.delete(fn)},
 run:fn=>fn(),live:()=>true,document:doc,navigator:network,Date:{now:()=>now},
 call:async(_,p)=>{calls.push(carry(state,p,now));if(disconnectOnSend){network.onLine=false;throw new TypeError('Failed to fetch')}return {ok:true}}};
const {mark,pauseReceipts,pending,scheduleReceipt}=new Function(...Object.keys(env),code+';return {mark,pauseReceipts,pending,scheduleReceipt}')(...Object.values(env));
paused=true;
assert.equal(pending({...state,seen:3,sent:0}),undefined);
paused=false;
assert.equal(pending({...state,seen:3,sent:0}),3);
async function advance(end){
 while(timers.size){
  const [fn,at]=[...timers].sort((a,b)=>a[1]-b[1])[0];
  if(at>end)break;
  timers.delete(fn);now=at;fn();await Promise.resolve();await Promise.resolve();
 }
 now=end;
}
for(let i=1;i<=7200;i++){
 await advance(now+500);arrival(state,now);mark(state,i);
 if(i===3)assert.ok(draftSignal(state,'r',now));
}
await advance(now+20000);
assert.equal(calls[0].typing,true);
assert.equal(calls.filter(p=>p.typing).length,1);
assert.ok(calls.length<=31);
assert.equal(state.sent,7200);
assert.equal(timers.size,0);
doc.hidden=true;mark(state,7201);await advance(now+200000);
assert.equal(state.sent,7200);
console.log('7200 arrivals, standalone receipts',calls.length,'last cursor',state.sent,'hidden suppressed');

doc.hidden=false;
Object.assign(state,{roster:[{uid:0,device:0},{uid:1,device:1}],seen:0,sent:0,nextAck:0,burst:0});
calls.length=0;
const start=now;
mark(state,1);
await advance(start+899);
assert.equal(calls.length,0);
await advance(start+900);
assert.deepEqual(calls.map(call=>call.seen),[1]);
mark(state,2);
await advance(start+1500);
mark(state,3);
await advance(start+4399);
assert.deepEqual(calls.map(call=>call.seen),[1]);
await advance(start+4400);
assert.deepEqual(calls.map(call=>call.seen),[1,3]);
await advance(start+20000);
assert.equal(calls.length,2);
assert.equal(timers.size,0);
console.log('Small channel acknowledged in 900 ms, bundled subsequent reads after 3.5 s, and sent nothing while idle');

disconnectOnSend=true;
mark(state,4);
await advance(now+900);
assert.equal(state.sent,3);
assert.equal(state.seen,4);
mark(state,5);
await advance(now+5000);
assert.equal(calls.length,3);
assert.equal(state.sent,3);
assert.equal(state.seen,5);
console.log('A connection loss preserves the pending receipt without another offline request');

disconnectOnSend=false;
network.onLine=true;
mark(state,6);
await advance(now+850);
network.onLine=false;
pauseReceipts();
mark(state,7);
network.onLine=true;
await advance(now+100);
assert.equal(calls.length,3);
assert.equal(pending(state),7);
scheduleReceipt(state);
state.sent=7; // The reconnect history acknowledged the saved position.
await advance(now+1000);
assert.equal(calls.length,3);
mark(state,8);
await advance(now+900);
assert.equal(calls.at(-1).seen,8);
console.log('Brief offline interval keeps the cursor for history and avoids an extra receipt');

const friends=readFileSync(new URL('../friends.mjs',import.meta.url),'utf8');
const policy=friends.slice(friends.indexOf(' let receiptDeadline'),friends.indexOf(' function applyService(service)'));
let dmResumes=0,channelResumes=0;
const servers={active:false,resumeReceipts:()=>channelResumes++};
const update=new Function('servers','checkDmReceipt','window','live','performance','setTimeout','clearTimeout',
 "let policyReceived,uid='self';"+policy+';return publishPolicy')(servers,()=>dmResumes++,new EventTarget(),()=>true,{now:()=>now},env.setTimeout,env.clearTimeout);
const pause=(dmSeen,channelSeen)=>update({maintenance:{dmSeen,channelSeen},serverNow:2000,maintenanceUntil:3000});
pause(true,true);pause(true,true);pause(true,false);
await Promise.resolve();
assert.equal(dmResumes,0);
pause(false,true);
await Promise.resolve();
assert.equal(dmResumes,1);
servers.active=true;
await advance(now+1100);
assert.equal(channelResumes,1);
pause(false,false);
await Promise.resolve();
assert.equal(channelResumes,1);
console.log('Only the active receipt stream resumes, once at release or deadline');
