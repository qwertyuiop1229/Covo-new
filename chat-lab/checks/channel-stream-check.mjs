// Only exercise transport here. The admission + D1 path is covered in live-check.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {unpackReceiptFrame} from '../channel-push.mjs';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../package.json',import.meta.url))('miniflare');
const cls=readFileSync('live-worker.mjs','utf8').split('const maxPresenceSessions=')[1].split('export default')[0].replace(/this.env.DIRECT.prepare.*?\.first\(\)/,'Promise.resolve({epoch:4,revision:1})');
const testLease=4000,testPulse=1800;
const presence=readFileSync('presence.mjs','utf8').replace(/^export /gm,'')
 .replace(/presenceLease=\d+/,'presenceLease='+testLease).replace(/presencePulse=\d+/,'presencePulse='+testPulse);
const script=readFileSync('channel-push.mjs','utf8')+'\n'+presence+`
let roomReads=0,generationReads=0;
const permitted=()=>true,generation=async token=>{generationReads++;if(!token)throw Error();return token},
 session=JSON.parse,blocked=async()=>false,policy=()=>({});
class NextPush{
 constructor(_state,_db,_foreground,deadline,writeAlarm){this.deadline=deadline;this.writeAlarm=writeAlarm}
 acknowledge(token,ws){ws.send(JSON.stringify({accepted:this.issued===ws,token}))}
 purge(){}
 nextReminderAlarm(){return Infinity}
 async remind(){await this.writeAlarm(this.deadline())}
}
const maxPresenceSessions=`+cls+
 `
const readRoom=DirectSignals.prototype.receiptRoom;
DirectSignals.prototype.receiptRoom=function(...args){roomReads++;return readRoom.apply(this,args)};
const fetchSignals=DirectSignals.prototype.fetch;
DirectSignals.prototype.fetch=function(req){
 const path=new URL(req.url).pathname;
 if(path==='/test-desktop-receipt'){
  this.inbox.issued=this.state.getWebSockets().find(ws=>ws.deserializeAttachment()?.device==='d0');
  return Response.json(!!this.inbox.issued);
 }
 if(path==='/test-receipt-metrics')return Response.json({roomReads,generationReads});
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
  ws.send(JSON.stringify({token:JSON.stringify({uid,device,at:i===1?101:100,parent:i%2?'main':device}),body:JSON.stringify({op:'watch',push:true,client,desktop:i===0||i===2,receiptBatch:i!==0})}));
  assert.equal(await ready,null);
  if(i===1)renew={uid,device,client,room,epoch:4,renew:true,until:Date.now()+120000};
  await post({notices:[],bind:{uid,device,client,room,generation:'2026-12-21T12:00:00.000001Z',epoch:4,until:i===1?0:Date.now()+120000}});
  boxes[device]=String(i).padStart(151,'0');
 }
 {
  const token=crypto.randomUUID();
  assert.ok(await (await mf.dispatchFetch(url+'test-desktop-receipt')).json());
  for(const i of [2,0]){
   const done=next(sockets[i]);
   sockets[i].send('desktop-ok:'+token);
   assert.deepEqual(await done,{accepted:i===0,token});
  }
  console.log('Confirmed receipt is tied to original hibernatable WebSocket');
 }
 {
  const reports=[];
  const listener=e=>reports.push(JSON.parse(e.data));
  for(const ws of sockets.slice(0,3))ws.addEventListener('message',listener);
  const done=next(sockets[0]);
  const rows=[{room,seq:7},{room:'chn/2',seq:12}];
  await post({notices:[],desktopRead:{uid:'u0',rows}});
  assert.deepEqual(await done,{desktopRead:rows});
  await new Promise(r=>setTimeout(r,50));
  for(const ws of sockets.slice(0,3))ws.removeEventListener('message',listener);
  assert.deepEqual(reports,[{desktopRead:rows}]);
  console.log('Only the reader desktop receives batched cursors, other account and Web untouched');
 }
 {
  const frames=[[],[],[]];
  const capture=frames.map(row=>e=>row.push(JSON.parse(e.data)));
  sockets.slice(0,3).forEach((ws,i)=>ws.addEventListener('message',capture[i]));
  const desktopWithdraw={room,id:crypto.randomUUID()};
  await post({notices:[['u0','edit/'+room]],desktopWithdraw});
  const end=Date.now()+2000;
  while((frames[0].length<2||!frames[1].length)&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
  sockets.slice(0,3).forEach((ws,i)=>ws.removeEventListener('message',capture[i]));
  assert.deepEqual(frames,[[{desktopWithdraw},'edit/'+room],['edit/'+room],[]]);
  console.log('Withdrawal ID only to eligible desktop sockets, unchanged browser edit hint');
 }
 const expired=next(sockets[1]);
 await post({notices:[],token:'2026-12-21T12:00:00.000001Z',packet:{
  room,boxes:{d1:true},revision:1,row:{epoch:4},change:{seen:1,actor:'reader'}
 }});
 assert.deepEqual(await expired,{room,resync:true});
 console.log('Expired channel received only a reauthorization hint');
 {
  const burstRoom='srv/'+crypto.randomUUID(), uid='reauth-user';
  const token='2026-12-21T12:00:00.000001Z', devices=[];
  const frames=async(counts)=>{
   const deadline=Date.now()+1000;
   while(devices.some(({received},i)=>received.length<counts[i])&&Date.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,5));
   assert.deepEqual(devices.map(({received})=>received.length),counts);
  };
  for(const coalesceReauth of [false,true]){
   const device=coalesceReauth?'current':'legacy',client=crypto.randomUUID();
   const {webSocket:ws}=await mf.dispatchFetch(url,{headers:{Upgrade:'websocket'}});
   ws.accept();sockets.push(ws);
   const ready=next(ws);
   ws.send(JSON.stringify({token:JSON.stringify({uid,device,at:100,parent:device}),
    body:JSON.stringify({op:'watch',push:true,coalesceReauth,client,receiptBatch:true})}));
   assert.equal(await ready,null);
   const bind={room:burstRoom,uid,device,client,generation:token,epoch:4,until:0};
   await post({notices:[],bind});
   const received=[],listener=event=>received.push(JSON.parse(event.data));
   ws.addEventListener('message',listener);
   devices.push({ws,received,listener,bind});
  }
  const publish=(seq,epoch=4,boxes={legacy:'encrypted1',current:'encrypted2'})=>post({
   notices:[[uid,burstRoom]],token,packet:{room:burstRoom,boxes,revision:1,row:{epoch,seq}}
  });
  const receipt=seen=>post({notices:[[null,burstRoom]],token,packet:{
   room:burstRoom,boxes:{legacy:true,current:true},revision:1,row:{epoch:4},
   change:{seen,epoch:4,actor:'reader',actorUid:'reader-uid'}
  }});
  const hint={room:burstRoom,resync:true},until=Date.now()+120000;
  await receipt(1);
  await frames([1,1]); // First hint does not wait for the other events.
  for(let seq=2;seq<=8;seq++)await (seq%2?receipt(seq):publish(seq));
  await frames([8,1]);
  for(const {received} of devices)for(const frame of received)assert.deepEqual(frame,hint);
  // A bind for a different device cannot authorize delivery to this socket.
  await post({notices:[],bind:{...devices[1].bind,device:'another-device',until}});
  await frames([8,1]);
  for(const {bind} of devices)await post({notices:[],bind:{...bind,until}});
  await frames([8,2]);
  assert.deepEqual(devices[1].received[1],hint);
  const sizes=devices.map(({received})=>received.reduce((bytes,frame)=>bytes+Buffer.byteLength(JSON.stringify(frame)),0));
  console.log('Expired mixed burst, 8 events per device: reauthorization hints 8 -> 2; JSON bytes',sizes.join(' -> '));
  // Fresh history binding restores immediate positions and per-device envelopes.
  await publish(9);
  await receipt(9);
  await frames([10,4]);
  for(const {received,bind} of devices){
   const envelope=bind.device==='current'?'encrypted2':'encrypted1';
   assert.equal(received.at(-2).row.box,envelope);
   assert.equal(received.at(-1).change.seen,9);
  }
  // A permission signal goes through even with a pending expiry hint.
  await post({notices:[],bind:{...devices[1].bind,until:0}});
  await publish(10);
  await frames([11,5]);
  await publish(11,4,{legacy:'encrypted1'});
  await frames([12,6]);
  assert.deepEqual(devices[1].received.slice(-2),[hint,hint]);
  await publish(12,3);
  await frames([13,7]);
  assert.deepEqual(devices[1].received.at(-1),hint);
  // By the next event after the retry window, a missed bind cannot suppress recovery.
  await new Promise(resolve=>setTimeout(resolve,1050));
  await receipt(13);
  await frames([14,8]);
  assert.deepEqual(devices[1].received.at(-1),hint);
  await post({notices:[],bind:{...devices[1].bind,until}});
  await receipt(14);
  await frames([15,9]);
  assert.equal(devices[1].received.at(-1).change.seen,14);
  for(const {ws,listener} of devices){ws.removeEventListener('message',listener);ws.close()}
  sockets.splice(-devices.length);
 }
 {
  const metrics=()=>mf.dispatchFetch(url+'test-receipt-metrics').then(response=>response.json());
  const updates=Array.from({length:8},(_,index)=>({
   room,boxes:Object.fromEntries(Object.keys(boxes).filter(device=>device!=='d59').map(device=>[device,true])),
   revision:1,row:{epoch:4},change:{seen:20+index,epoch:4,actor:'reader'+index,actorUid:'u'+index}
  }));
  let legacy;
  for(const bundled of [false,true]){
   const before=await metrics(),start=performance.now();
   const devices=sockets.map((ws,index)=>{
    const frames=[],payloads=[];
    const listener=event=>{
     const frame=JSON.parse(event.data);
     frames.push(event.data);
     payloads.push(...unpackReceiptFrame(frame));
    };
    ws.addEventListener('message',listener);
    return {ws,index,frames,payloads,listener};
   });
   try{
    await Promise.all(updates.map(packet=>post({
     notices:bundled?[[null,room]]:[],
     token:'2026-12-21T12:00:00.000001Z',packet
    })));
    const deadline=Date.now()+1000;
    while(devices.some(device=>device.index!==1&&device.index!==59&&device.payloads.length<updates.length)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,5));
    const after=await metrics();
    for(const {index,payloads} of devices){
     if(index===59){assert.deepEqual(payloads,[]);continue}
     if(index===1){assert.ok(payloads.length>0&&payloads.every(frame=>frame.resync&&!frame.change));continue}
     assert.deepEqual(payloads.map(frame=>frame.change.actorUid).sort(),updates.map(packet=>packet.change.actorUid).sort());
     assert.ok(payloads.every(frame=>frame.epoch===4&&frame.revision===1&&!frame.boxes));
    }
    const report={bundled,roomReads:after.roomReads-before.roomReads,generationReads:after.generationReads-before.generationReads,
     frames:devices.reduce((sum,device)=>sum+device.frames.length,0),
     bytes:devices.reduce((sum,device)=>sum+device.frames.reduce((n,frame)=>n+Buffer.byteLength(frame),0),0),
     ms:Math.round(performance.now()-start)};
    console.log('60-socket concurrent receipts',JSON.stringify(report));
    if(bundled){
     assert.ok(report.roomReads<legacy.roomReads);
     assert.ok(report.frames<legacy.frames);
     assert.ok(report.bytes<legacy.bytes);
    }else{
     assert.equal(report.roomReads,updates.length);
     legacy=report;
    }
   }finally{for(const {ws,listener} of devices)ws.removeEventListener('message',listener)}
  }
 }
 {
  const received=[];
  const record=event=>received.push(...unpackReceiptFrame(JSON.parse(event.data)));
  sockets[2].addEventListener('message',record);
  sockets[3].addEventListener('message',record);
  try{
   const valid=next(sockets[4]);
   await Promise.all([4,3].map(epoch=>post({notices:[[null,room]],
    token:'2026-12-21T12:00:00.000002Z',
    packet:{room,boxes:{d3:true,d4:true},revision:1,row:{epoch},change:{seen:88,actorUid:'u15',epoch}}
   })));
   assert.equal((await valid).change.seen,88);
   assert.deepEqual(received,[]);
  }finally{for(const index of [2,3])sockets[index].removeEventListener('message',record)}
  console.log('Concurrent receipts rejected a missing recipient, revoked link and stale membership epoch');
 }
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
