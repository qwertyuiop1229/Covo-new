// Only exercise transport here. The admission + D1 path is covered in live-check.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../../cloudflare-worker/package.json',import.meta.url))('miniflare');
const cls=readFileSync('live-worker.mjs','utf8').split('const maxPresenceSessions=')[1].split('export default')[0].replace(/this.env.DIRECT.prepare.*?\.first\(\)/,'Promise.resolve({epoch:4,revision:1})');
const testLease=4000,testPulse=1800;
const presence=readFileSync('presence.mjs','utf8').replace(/^export /gm,'')
 .replace(/presenceLease=\d+/,'presenceLease='+testLease).replace(/presencePulse=\d+/,'presencePulse='+testPulse);
const script=readFileSync('channel-push.mjs','utf8')+'\n'+presence+`
const permitted=()=>true,generation=async token=>{if(!token)throw Error();return token},
 session=JSON.parse,blocked=async()=>false,policy=()=>({});
class NextPush{
 constructor(_state,_db,_foreground,deadline,writeAlarm){this.deadline=deadline;this.writeAlarm=writeAlarm}
 purge(){}
 nextReminderAlarm(){return Infinity}
 async remind(){await this.writeAlarm(this.deadline())}
}
const maxPresenceSessions=`+cls+
 `
const fetchSignals=DirectSignals.prototype.fetch;
DirectSignals.prototype.fetch=function(req){
 const path=new URL(req.url).pathname;
 if(path==='/test-alarm')return this.state.storage.getAlarm().then(value=>Response.json(value));
 if(path==='/test-alarm-memory'){
  if(req.method==='POST'){
   this.alarmAt=undefined;
   this._inbox=undefined;
   this._presenceIndexes=undefined;
  }
  return Response.json(this.alarmAt??null);
 }
 return fetchSignals.call(this,req);
};
export default {fetch(req,env){return env.SIGNALS.get(env.SIGNALS.idFromName("lab")).fetch(req)}}`;
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',modules:true,script,compatibilityDate:'2026-01-01',
 bindings:{CHANNEL_STREAM:'test'},durableObjects:{SIGNALS:{className:'DirectSignals',useSQLite:true}},durableObjectsPersist:false}));
const url='http://localhost/',room='srv/'+crypto.randomUUID();
const post=data=>mf.dispatchFetch(url,{method:'POST',body:JSON.stringify(data)});
const sockets=[],times=[];let renew;
const next=ws=>new Promise((resolve,reject)=>{
 const t=setTimeout(()=>reject(Error('delivery timeout')),4000);
 ws.addEventListener('message',e=>{clearTimeout(t);resolve(JSON.parse(e.data))},{once:true});
});
try{
 const boxes={},notices=[];
 for(let i=0;i<60;i++){
  const uid='u'+Math.floor(i/2),device='d'+i,client=crypto.randomUUID();
  if(!(i%2))notices.push([uid,room]);
  const {webSocket:ws}=await mf.dispatchFetch(url,{headers:{Upgrade:'websocket'}});
  ws.accept();sockets.push(ws);
  const ready=next(ws);
  ws.send(JSON.stringify({token:JSON.stringify({uid,device,at:i===1?101:100,parent:i%2?'main':device}),body:JSON.stringify({op:'watch',push:true,client})}));
  assert.equal(await ready,null);
  if(i===1)renew={uid,device,client,room,epoch:4,renew:true,until:Date.now()+120000};
  await post({notices:[],bind:{uid,device,client,room,generation:'2026-12-21T12:00:00.000001Z',epoch:4,until:i===1?0:Date.now()+120000}});
  boxes[device]=String(i).padStart(151,'0');
 }
 const expired=next(sockets[1]);
 await post({notices:[],token:'2026-12-21T12:00:00.000001Z',packet:{
  room,boxes:{d1:true},revision:1,row:{epoch:4},change:{seen:1,actor:'reader'}
 }});
 assert.deepEqual(await expired,{room,resync:true});
 console.log('Expired channel received only a reauthorization hint');
 for(let seq=1;seq<=54;seq++){
  if(seq===51)delete boxes.d59;
  const start=performance.now();
  const all=Promise.all(sockets.map(async(ws,i)=>{
   const delta=await next(ws);
   if(seq>=53||(seq>=51&&i===59)||(seq===52&&i%2)){assert.deepEqual(delta,{room,resync:true});return}
   assert.equal(delta.row.seq,seq);assert.equal(delta.row.box,boxes['d'+i]);assert.ok(!delta.row.boxes);
   times.push(performance.now()-start);
  }));
  await post({notices,bind:seq===1||seq===52?renew:null,token:seq===53?null:seq===52?'2026-12-21T12:00:00.000002Z':'2026-12-21T12:00:00.000001Z',packet:{room,boxes,revision:seq===54?2:1,row:{epoch:4,seq,body:'a'.repeat(500)}}});
  await all;
 }
 const {webSocket:unboundSocket}=await mf.dispatchFetch(url,{headers:{Upgrade:'websocket'}});
 unboundSocket.accept();sockets.push(unboundSocket);
 const authenticated=next(unboundSocket);
 unboundSocket.send(JSON.stringify({token:JSON.stringify({uid:'u0',device:'d1',at:101,parent:'main'}),
  body:JSON.stringify({op:'watch',push:true,client:crypto.randomUUID()})}));
 assert.equal(await authenticated,null);
 const unbound=next(unboundSocket);
 const seq=55;
 await post({notices,token:'2026-12-21T12:00:00.000001Z',packet:{room,boxes,revision:1,row:{epoch:4,seq}}});
 assert.deepEqual(await unbound,{room,resync:true,after:seq,epoch:4,revision:1});
 const closed=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('close timeout')),3000);
  sockets[0].addEventListener('close',e=>{clearTimeout(timer);resolve(e.code)},{once:true});
 });
 await post({disconnect:'u0',cutoff:100});
 assert.equal(await closed,4004);
 const received=next(sockets[1]);
 await post({notices:[['u0',room]]});
 assert.equal(await received,room);
 console.log('older socket closed and newer session retained');
 times.sort((a,b)=>a-b);
 console.log('local DO 60 sockets deliveries',times.length,'p95 ms',times[Math.floor(times.length*.95)],'max',times.at(-1));

 const presenceClients=new WeakMap();
 const memoryUrl=url+'test-alarm-memory';
 async function presenceSocket(uid,device,friends,pulseFirst=false){
  const client=crypto.randomUUID();
  const {webSocket:ws}=await mf.dispatchFetch(url,{headers:{Upgrade:'websocket'}});
  ws.accept();sockets.push(ws);
  const ready=next(ws);
  ws.send(JSON.stringify({token:JSON.stringify({uid,device,parent:device,at:100}),
   body:JSON.stringify({op:'watch',client,social:true,presenceLease:true,presenceHistory:true})}));
  assert.equal(await ready,null);
  const snapshot=next(ws);
  if(pulseFirst)ws.send('presence:online');
  await post({roster:{uid,client,friends,hidden:false}});
  const initial=await snapshot;
  assert.ok(Array.isArray(initial.presence));
  assert.ok(Array.isArray(initial.lastSeen));
  assert.equal(initial.renewViaDm,true);
  presenceClients.set(ws,client);
  return ws;
 }
 const desktop=await presenceSocket('multi','desktop',['observer']);
 const observer=await presenceSocket('observer','browser',['multi']);
 const observerStates=[];
 observer.addEventListener('message',event=>{
  const frame=JSON.parse(event.data);
  if(frame.uid==='multi')observerStates.push(frame.status);
 });
 const edge=next(observer);
 desktop.send('presence:online');
 assert.equal((await edge).status,'online');
 const phone=await presenceSocket('multi','phone',['observer'],true);
 const phoneClosed=new Promise(resolve=>phone.addEventListener('close',resolve,{once:true}));
 phone.close(1000);
 await phoneClosed;
 const idle=next(observer);
 desktop.send('presence:idle');
 assert.equal((await idle).status,'idle');
 const offline=next(observer);
 desktop.close(1000);
 const last=await offline;
 assert.equal(last.status,'offline');
 assert.equal(last.connected,false);
 assert.ok(Number.isSafeInteger(last.lastSeen));
 assert.deepEqual(observerStates,['online','idle','offline']);
 console.log('Real DO sockets keep shared presence when one device closes and update immediately on idle and final close');

 const expiryViewer=await presenceSocket('expiry-viewer','browser',['expiry-target']);
 const revokedViewer=await presenceSocket('revoked-viewer','browser',['expiry-target']);
 const expiryAudience=['expiry-viewer','revoked-viewer'];
 const earlier=await presenceSocket('expiry-target','earlier',expiryAudience,true);
 const renewed=await presenceSocket('expiry-target','renewed',expiryAudience,true);
 const revokedSnapshot=next(revokedViewer);
 await post({roster:{uid:'revoked-viewer',client:presenceClients.get(revokedViewer),friends:[],hidden:false}});
 assert.deepEqual((await revokedSnapshot).presence,[]);
 const revokedEvents=[];
 revokedViewer.addEventListener('message',event=>revokedEvents.push(JSON.parse(event.data)));
 await mf.dispatchFetch(memoryUrl,{method:'POST'});
 const earlierClosed=new Promise(resolve=>earlier.addEventListener('close',resolve,{once:true}));
 const renewedClosed=new Promise(resolve=>renewed.addEventListener('close',resolve,{once:true}));
 await new Promise(resolve=>setTimeout(resolve,1250));
 const renewedAt=Date.now();
 renewed.send('dm-shown:'+JSON.stringify(['dm/test',1,0]));
 const offlineEvents=[];
 expiryViewer.addEventListener('message',event=>{
  const frame=JSON.parse(event.data);
  if(frame.uid==='expiry-target'&&frame.status==='offline')offlineEvents.push(frame);
 });
 const firstChecked=earlierClosed.then(event=>{
  assert.equal(event.reason,'presence expired');
  assert.equal(renewed.readyState,1);
  assert.equal(offlineEvents.length,0);
 });
 let timer;
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('lease expiration timeout')),testLease+2500)});
  const [,last]=await Promise.race([Promise.all([firstChecked,renewedClosed]),timeout]);
  assert.equal(last.reason,'presence expired');
 }finally{clearTimeout(timer)}
 assert.equal(offlineEvents.length,1);
 assert.ok(Math.abs(offlineEvents[0].lastSeen-Math.floor((renewedAt+testLease)/1000))<=1);
 assert.deepEqual(revokedEvents,[]);
 console.log('Real DO alarms after a cold rebuild retain a renewed sibling, exclude a revoked viewer, and publish one offline update');

 const readAlarm=async()=>(await mf.dispatchFetch(url+'test-alarm')).json();
 const standalone=await presenceSocket('standalone','sole',[],true);
 const initialAlarm=await readAlarm();
 assert.ok(Number.isFinite(initialAlarm));
 await mf.dispatchFetch(memoryUrl,{method:'POST'});
 standalone.send('presence:online');
 // Allow the early WebSocket renewal to reach the Worker.
 await new Promise(resolve=>setTimeout(resolve,200));
 assert.equal(await (await mf.dispatchFetch(memoryUrl)).json(),null,'an early renewal leaves the cold alarm cache untouched');
 assert.equal(await readAlarm(),initialAlarm);
 await new Promise(resolve=>setTimeout(resolve,Math.max(0,initialAlarm-Date.now()-testPulse/2+150)));
 standalone.send('presence:online');
 let retimed=initialAlarm;
 for(let i=0;i<12&&retimed===initialAlarm;i++){
  await new Promise(resolve=>setTimeout(resolve,25));
  retimed=await readAlarm();
 }
 assert.ok(retimed>=initialAlarm+testLease/2,'renewal replaces the original stored alarm');
 const lastExpiry=new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('retimed alarm timeout')),testLease+2000);
  standalone.addEventListener('close',event=>{clearTimeout(timer);resolve(event)},{once:true});
 });
 assert.equal((await lastExpiry).reason,'presence expired');
 assert.ok(Date.now()>=retimed);
 console.log('Real DO storage moves a stale alarm and expires the last socket at its new deadline');
}finally{
 for(const ws of sockets)if(ws.readyState<2)ws.close();
 await mf.dispose();
}
