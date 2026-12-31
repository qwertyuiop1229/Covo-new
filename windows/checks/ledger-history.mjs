import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {desktopDelivery,noticeLedger,noticeTag} from '../../chat-lab/desktop-notices.mjs';

assert.ok(process.env.COVO_TEST_PID,'Use notice-history.ps1 -Ledger');
const child=spawn('cargo',['test','--locked','--release','ledger_bridge','--','--ignored','--nocapture'],
 {cwd:new URL('../app/',import.meta.url),stdio:['pipe','pipe','inherit'],windowsHide:true});
const exit=new Promise((resolve,reject)=>child.once('close',resolve).once('error',reject));
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
const timer=setTimeout(()=>child.stdin.end(),90000);
async function request(command){
 child.stdin.write(command+'\n');
 for(;;){
  const {value,done}=await lines.next();
  assert.ok(!done,'Windows history bridge stopped');
  if(value.startsWith('COVO_HISTORY='))return JSON.parse(value.slice(13));
 }
}
let submissions=0;
const host={
 notify:async({tag})=>{submissions++;await request('add '+tag);return 'submitted'},
 history:async(tags=[])=>request('remove '+tags.join(' '))
};
const uid='test';
const events=['dm/a','dm/a','channel/b','channel/b'].map((room,n)=>({
 room,seq:1+n%2,epoch:1,id:String(n%2),actor:'peer',server:room.startsWith('dm/')?'':'group'
}));
let state,queries=0;
const local={get:async()=>state,save:async(_,record)=>{state=structuredClone(record)}};
const live=()=>true;
const boot=()=>noticeLedger({local,host,live,call:async(op,{data})=>{
 queries++;
 assert.equal(op,'push');
 assert.equal(data.op,'desktopSnapshot');
 assert.equal(data.items.length,2);
 return {keep:data.items.flatMap((item,i)=>item.room==='dm/a'?[i]:[])};
}});
const delivery=ledger=>desktopDelivery({uid,host,live,current:()=>false,resolve:async()=>({}),
 report:({status})=>assert.equal(status,'submitted'),remember:ledger.remember,known:ledger.known,covered:ledger.covered});
try{
 const tags=await Promise.all(events.map(e=>noticeTag(uid,e)));
 async function check(label,indices,action){
  const expected=indices.map(i=>tags[i]).sort();
  const start=performance.now();
  await action();
  let seen;
  for(let i=0;i<60;i++){
   seen=(await host.history()).sort();
   if(JSON.stringify(seen)===JSON.stringify(expected))break;
   await delay(50);
  }
  assert.deepEqual(seen,expected);
  console.log(label,seen.length,'remaining',Math.round(performance.now()-start),'ms');
 }
 const ledger=boot();
 await ledger.ready;
 const send=delivery(ledger);
 await check('arrival',[0,1,2,3],async()=>{for(const event of events)await send(event)});
 await check('read',[1,2,3],()=>ledger.read([events[0]]));
 await check('withdraw',[1,2],()=>ledger.withdraw(events[3]));
 assert.equal(queries,0);
 const restored=boot();
 await restored.ready;
 await check('reconnect',[1],()=>restored.reconcile());
 assert.equal(queries,1);
 const replay=delivery(restored);
 await check('replay',[1],async()=>{for(const event of events)await replay(event)});
 assert.equal(submissions,4,'replay must not replace a visible toast');
 assert.equal(queries,1);
 await check('logout',[],()=>restored.clear());
}finally{
 clearTimeout(timer);
 child.stdin.end();
 assert.equal(await exit,0);
}
