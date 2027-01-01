import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {dmPresenceAge,localStatus,socketStatus,awayAfter,offlineAfter,presenceLease,presenceMaxAge,presencePulse,presenceSnapshotInterval} from '../presence.mjs';
const now=1e9;
assert.equal(localStatus(now,now,false),'online');
assert.equal(localStatus(now,now+awayAfter-1,false),'online');
assert.equal(localStatus(now,now+awayAfter,false),'idle');
assert.equal(localStatus(now,now+offlineAfter-1,false),'idle');
assert.equal(localStatus(now,now+offlineAfter,false),'offline');
assert.equal(localStatus(now,now,true),'offline');
const s={friends:[],presenceLease:true,presenceStatus:'online',presenceUntil:now+presenceLease};
assert.equal(socketStatus(s,now+presenceLease-1),'online');
assert.equal(socketStatus(s,now+presenceLease),'offline');
assert.equal(socketStatus({...s,presenceStatus:'idle'},now),'idle');
assert.equal(socketStatus({...s,hidden:true},now),'offline');
assert.equal(socketStatus({...s,followers:[],friends:undefined},now),'offline');
assert.equal(socketStatus({friends:[],presenceAt:now},now),'online');
assert.equal(socketStatus({friends:[],presenceAt:now-presenceMaxAge},now),'offline');
assert.equal(socketStatus({...s,presenceAt:now-presenceMaxAge},now),'offline');
console.log('15 and 30 minute thresholds, hidden, manual offline, expired connection and old browser tested');

import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const directory=fileURLToPath(new URL('..',import.meta.url));
const {outputFiles:[bundle]}=await build({
 stdin:{contents:"export {DirectSignals} from './live-worker.mjs';",resolveDir:directory},
 bundle:true,write:false,format:'esm',platform:'browser',
 plugins:[{name:'no-ui-artifacts',setup(builder){
  builder.onResolve({filter:/\.(?:generated\.txt|generated\.json)$/},args=>({path:args.path,namespace:'test-ui'}));
  builder.onLoad({filter:/.*/,namespace:'test-ui'},()=>({contents:'export default ""'}));
 }}]
});
const {DirectSignals}=await import('data:text/javascript;base64,'+Buffer.from(bundle.contents).toString('base64'));
const socket=session=>({
 readyState:1, session, messages:[],
 serializeAttachment(value){this.session=value},
 deserializeAttachment(){return this.session},
 send(value){this.messages.push(JSON.parse(value))},
 close(){this.readyState=3},
});
const clock=Date.now();
const recipient=socket({uid:'friend',client:'observer',friends:['person'],presenceHistory:true});
const stranger=socket({uid:'stranger',friends:['person']});
const tablet=socket({uid:'person',device:'tablet',friends:['friend'],presenceLease:true,presenceStatus:'online',presenceUntil:clock-1});
const phone=socket({uid:'person',device:'phone',friends:['friend'],presenceLease:true,presenceStatus:'idle',presenceAt:clock-900000,presenceUntil:clock+60000});
let alarm=null,reminders=0;
const db=new DatabaseSync(':memory:');
const sql={exec(query,...args){if(/^SELECT /.test(query)||query.includes('RETURNING seen'))return db.prepare(query).all(...args);db.prepare(query).run(...args);return []}};
const signals=new DirectSignals({
 getWebSockets:()=>[recipient,stranger,tablet,phone],
 storage:{sql,getAlarm:async()=>alarm,setAlarm:async value=>{alarm=value}}
},{});
{
 const browser=socket({uid:'one'}),other=socket({uid:'two'}),desktop=socket({uid:'one',desktop:true});
 const group=new DirectSignals({...signals.state,getWebSockets:()=>[browser,other,desktop]},{});
 for(const paired of [false,true]){
  group._inbox={settings:async()=>({paired})};
  const response=await group.fetch(new Request('https://signals.internal/',{method:'POST',body:JSON.stringify({
   uid:'one',device:'app',settings:{op:'desktopPair',token:'abcdef78-1234-1234-1234-123456789abc'}
  })}));
  assert.equal((await response.json()).paired,paired);
  assert.deepEqual(browser.messages,paired?[{browserPaired:'abcdef'}]:[]);
  assert.deepEqual([...other.messages,...desktop.messages],[]);
 }
 console.log('Browser pairing completion isolated by account and client type');
}
signals._inbox={remind:async()=>{reminders++}};
await signals.alarm();
assert.equal(tablet.readyState,3);
assert.equal(recipient.messages.at(-1).status,'idle');
assert.equal(stranger.messages.length,0);
assert.equal(reminders,1);
await new DirectSignals(signals.state,{}).webSocketMessage(phone,'presence:offline');
assert.equal(recipient.messages.at(-1).status,'offline');
const lastOnline=Math.floor((clock-1)/1000);
assert.equal(recipient.messages.at(-1).lastSeen,lastOnline);
const reopened=new DirectSignals(signals.state,{});
reopened.presence(recipient);
assert.deepEqual(recipient.messages.at(-1).lastSeen,[['person',lastOnline]]);
await signals.webSocketMessage(phone,'presence:online');
assert.equal(recipient.messages.at(-1).status,'online');
assert.equal(alarm,phone.session.presenceUntil);
assert.equal(signals.nextPresenceAlarm(),alarm);
await signals.webSocketMessage(phone,'presence:idle:1200');
assert.equal(recipient.messages.at(-1).ttl,2400);
await signals.webSocketMessage(phone,'presence:online:0');
const received=recipient.messages.length, phoneMessages=phone.messages.length;
await signals.webSocketMessage(phone,'presence:online');
assert.equal(phone.messages.length,phoneMessages);
phone.session.presenceSnapshotAt=clock-presenceSnapshotInterval;
await signals.webSocketMessage(phone,'presence:online');
assert.equal(phone.messages.length,phoneMessages+1);
assert.equal(recipient.messages.length,received);
assert.equal(stranger.messages.length,0);
phone.session.foreground=true;
const room='dm/multi/focus-check',seq=1;
signals.dmForeground.set(JSON.stringify(['person','phone',room,seq]),Date.now()+5000);
assert.equal(signals.foregroundFor('person','phone',room,seq),true);
await signals.webSocketMessage(phone,'background');
assert.equal(signals.foregroundFor('person','phone',room,seq),false);
assert.equal(signals.foregroundFor('person','phone','srv/focus-check',seq),false);
const roster=await signals.fetch(new Request('https://signals.internal/',{method:'POST',
 body:JSON.stringify({roster:{uid:'friend',client:'observer',friends:[],hidden:false}})}));
assert.equal(roster.status,204);
assert.deepEqual(recipient.messages.at(-1).presence,[]);
assert.deepEqual(recipient.messages.at(-1).lastSeen,[]);
assert.deepEqual(phone.messages.at(-1).presence,[]);
console.log('Silent disconnect, 1-hour cap, multiple devices, and a snapshot only on the existing heartbeat after 45 minutes verified');

{
 // Five recipients with six connected devices each. A separate account opens
 // three devices, closes two, changes activity twice and closes the final one.
 const now=Date.now;
 Date.now=()=>clock;
 try{
  const viewers=Array.from({length:30},(_,i)=>socket({
   uid:'viewer'+Math.floor(i/6),device:'v'+i,friends:['member'],presenceHistory:true
  }));
  const audience=[...new Set(viewers.map(w=>w.session.uid))];
  const devices=['desktop','phone','tablet'].map(device=>socket({
   uid:'member',device,friends:audience,presenceLease:true,presenceStatus:'offline'
  }));
  const [desktop,phone,tablet]=devices;
  const group=new DirectSignals({...signals.state,getWebSockets:()=>[...viewers,...devices]},{});
  const close=w=>{w.readyState=3;group.webSocketClose(w)};
  const started=performance.now();
  for(const w of devices)await group.webSocketMessage(w,'presence:online');
  close(phone);
  close(tablet);
  assert.equal(viewers[0].messages.at(-1)?.status,'online');
  await group.webSocketMessage(desktop,'presence:idle:0');
  assert.equal(viewers[0].messages.at(-1)?.status,'idle');
  await group.webSocketMessage(desktop,'presence:online');
  assert.equal(viewers[0].messages.at(-1)?.status,'online');
  close(desktop);
  assert.equal(viewers[0].messages.at(-1)?.status,'offline');
  assert.equal(viewers[0].messages.at(-1)?.lastSeen,Math.floor(clock/1000));
  for(const viewer of viewers)assert.deepEqual(viewer.messages.map(x=>x.status),['online','idle','online','offline']);
  const frames=viewers.flatMap(w=>w.messages);
  assert.equal(frames.length,120);
  console.log('three source and thirty observer sockets',JSON.stringify({
   frames:frames.length,bytes:frames.reduce((sum,frame)=>sum+Buffer.byteLength(JSON.stringify(frame)),0),
   firstViewer:viewers[0].messages.map(x=>x.status),ms:Math.round(performance.now()-started)
  }));
 }finally{Date.now=now}
}

{
 const now=Date.now;
 let time=clock;
 Date.now=()=>time;
 try{
  const first=socket({uid:'first',friends:['member'],presenceHistory:true});
  const second=socket({uid:'second',friends:['member'],presenceHistory:true});
  const desktop=socket({uid:'member',friends:['first','second'],presenceLease:true});
  const phone=socket({uid:'member',friends:['first'],presenceLease:true});
  const group=new DirectSignals({...signals.state,getWebSockets:()=>[first,second,desktop,phone]},{});
  await group.webSocketMessage(desktop,'presence:online');
  time+=2500;
  await group.webSocketMessage(phone,'presence:online');
  assert.equal(first.messages.length,2,'the later expiry must be delivered');
  assert.equal(second.messages.length,1,'an older audience on another device cannot grant presence');
  desktop.readyState=3;
  group.webSocketClose(desktop);
  assert.equal(first.messages.length,2,'the surviving visible device is still online');
  assert.deepEqual(second.messages.map(x=>[x.status,x.lastSeen]),[['online',undefined],['offline',undefined]]);
  phone.readyState=3;
  group.webSocketClose(phone);
  assert.equal(first.messages.at(-1).status,'offline');
  assert.equal(first.messages.at(-1).lastSeen,Math.floor(time/1000));
 }finally{Date.now=now}
 console.log('Longer deadlines are sent, sibling permissions are evaluated per recipient, and only final close records last online');
}

{
 const recipient=socket({uid:'viewer',friends:['member']});
 const group=new DirectSignals(signals.state,{});
 const send=(ttl,now=clock)=>group.sendPresenceDelta(recipient,'member','online',clock+ttl,undefined,now);
 send(60000);
 send(60500);
 assert.equal(recipient.messages.length,1);
 send(60999);
 assert.equal(recipient.messages.length,1);
 send(61001);
 assert.equal(recipient.messages.at(-1).ttl,62,'sub-second suppression does not accumulate');
 send(61600,clock+60900);
 assert.equal(recipient.messages.at(-1).ttl,1,'a deadline change near expiry is sent');

 const startsFresh=socket({uid:'viewer',friends:['member']});
 const deliver=startsFresh.send;
 startsFresh.send=()=>{throw Error('socket interrupted')};
 group.sendPresenceDelta(startsFresh,'member','online',clock+60000,undefined,clock);
 startsFresh.send=deliver;
 group.sendPresenceDelta(startsFresh,'member','online',clock+60000,undefined,clock);
 assert.equal(startsFresh.messages.length,1,'a failed send never updates the deduplication state');
 console.log('TTL rounding, imminent expiry, new sockets and failed sends verified');
}

{
 const now=Date.now;
 Date.now=()=>clock;
 try{
  sql.exec("DELETE FROM last_online WHERE uid='member'");
  const viewer=socket({uid:'viewer',friends:['member'],presenceHistory:true});
  const devices=['one','two'].map(device=>socket({uid:'member',device,friends:['viewer'],presenceLease:true}));
  const group=new DirectSignals({...signals.state,getWebSockets:()=>[viewer,...devices]},{});
  for(const device of devices)await group.webSocketMessage(device,'presence:online');
  for(const device of devices)device.readyState=3;
  for(const device of devices)group.webSocketClose(device);
  assert.deepEqual(viewer.messages.map(frame=>frame.status),['online','offline']);
  assert.equal(viewer.messages[1].lastSeen,Math.floor(clock/1000));
 }finally{Date.now=now}
 console.log('Simultaneous close events publish one offline update');
}

{
 const now=Date.now;
 Date.now=()=>clock;
 try{
  const live=socket({uid:'awake',friends:['returning'],presenceLease:true,presenceStatus:'online',
   presenceAt:clock,presenceUntil:clock+60000});
  const gone=socket({uid:'gone',friends:['returning'],presenceLease:true,presenceStatus:'offline'});
  const earlier=Math.floor(clock/1000)-900;
  sql.exec('INSERT OR REPLACE INTO last_online(uid,seen) VALUES (?,?)','gone',earlier);
  const restored=[];
  let reads=0;
  const store={exec(query,...args){
   if(query.startsWith('SELECT uid,seen FROM last_online'))reads++;
   return sql.exec(query,...args);
  }};
  const group=new DirectSignals({...signals.state,getWebSockets:()=>[live,gone,...restored],
   storage:{...signals.state.storage,sql:store}},{});
  for(const pulseFirst of [true,false,true,false,true,false]){
   const client='resume-'+restored.length;
   const observer=socket({uid:'returning',client,friends:[],presenceLease:true,presenceHistory:true,
    waitingForPresenceRoster:true});
   restored.push(observer);
   if(group._presenceIndexes)group.indexPresenceSocket(group._presenceIndexes.byUid,observer.session.uid,observer);
   const roster=()=>group.fetch(new Request('https://signals.internal/',{method:'POST',
    body:JSON.stringify({roster:{uid:'returning',client,friends:['awake','gone'],hidden:false}})}));
   const pulse=()=>group.webSocketMessage(observer,'presence:online');
   if(pulseFirst){await pulse();await roster()}
   else {await roster();await pulse()}
   const final=observer.messages.filter(frame=>!frame.uid).at(-1);
   assert.deepEqual(final.presence,['awake']);
   assert.deepEqual(final.lastSeen,[['gone',earlier]]);
   await roster();await roster();
   assert.equal(observer.messages.length,1);
  }
  const groups=restored.map(ws=>ws.messages.filter(frame=>!frame.uid));
  const frames=groups.flat();
  assert.deepEqual(groups.map(group=>group.length),[1,1,1,1,1,1]);
  assert.equal(reads,1);
  console.log('six reconnecting sockets with online and last-online data',JSON.stringify({
   counts:groups.map(group=>group.length),frames:frames.length,historyReads:reads,
   bytes:frames.reduce((sum,frame)=>sum+Buffer.byteLength(JSON.stringify(frame)),0)
  }));
  const viewer=restored[0];
  const refresh=()=>group.fetch(new Request('https://signals.internal/',{method:'POST',
   body:JSON.stringify({roster:{uid:'returning',client:viewer.session.client,friends:['awake','gone'],hidden:false}})}));
  live.session.friends=[];
  await refresh();
  assert.deepEqual(viewer.messages.at(-1).presence,[],'reciprocal access was revoked');
  live.session.friends=['returning'];
  const send=viewer.send;
  viewer.send=()=>{throw Error('temporary failure')};
  await refresh();
  viewer.send=send;
  await refresh();
  assert.deepEqual(viewer.messages.at(-1).presence,['awake']);
  assert.deepEqual(viewer.messages.at(-1).lastSeen,[['gone',earlier]]);
  live.session.presenceStatus='idle';
  await refresh();
  assert.deepEqual(viewer.messages.at(-1).away,['awake']);
  const deadline=viewer.messages.at(-1).ttl[0];
  live.session.presenceAt-=5000;
  await refresh();
  assert.equal(viewer.messages.at(-1).ttl[0],deadline-5);
 }finally{Date.now=now}
}

{
 const observer=socket({uid:'new',client:'pending',friends:[],presenceHistory:true,presenceLease:true,
  waitingForPresenceRoster:true});
 const peer=socket({uid:'gone',friends:['new'],presenceLease:true,presenceStatus:'offline'});
 const state={...signals.state,getWebSockets:()=>[observer,peer]};
 const update=(group,friends)=>group.fetch(new Request('https://signals.internal/',{method:'POST',
  body:JSON.stringify({roster:{uid:'new',client:'pending',friends,hidden:false}})}));
 // The roster arrives after the object has been recreated. Its pending
 // state stays with the socket, and the first authorized list can be empty.
 await new DirectSignals(state,{}).webSocketMessage(observer,'presence:online');
 assert.deepEqual(observer.messages,[]);
 const resumed=new DirectSignals(state,{});
 await update(resumed,[]);
 assert.deepEqual(observer.messages,[{presence:[],away:[],ttl:[],lastSeen:[],renewViaDm:true}]);
 await update(resumed,['gone']);
 assert.deepEqual(observer.messages.at(-1).lastSeen,[['gone',Math.floor(clock/1000)-900]]);
 await update(resumed,[]);
 assert.deepEqual(observer.messages.at(-1).lastSeen,[]);
 console.log('Empty first roster, object restart, and last-online access grant/removal verified');
}

{
 const now=Date.now;
 Date.now=()=>clock;
 try{
  const watchers=Array.from({length:60},(_,i)=>socket({
   uid:'wave-'+Math.floor(i/6),client:'wave-'+i,friends:[],presenceLease:true,
   presenceStatus:'offline',presenceHistory:true,waitingForPresenceRoster:true
  }));
  const sources=Array.from({length:30},(_,i)=>socket({
   uid:'source-'+i,friends:[...new Set(watchers.map(w=>w.session.uid))],
   presenceStatus:i<10?'online':'offline',presenceLease:true,presenceAt:clock,presenceUntil:clock+60000
  }));
  const allowed=sources.map(w=>w.session.uid);
  const viewers=[...watchers,...sources];
  const previous=new Map(allowed.slice(10).map((uid,i)=>[uid,Math.floor(clock/1000)-3600-i]));
  for(const [id,seen] of previous)sql.exec('INSERT OR REPLACE INTO last_online(uid,seen) VALUES (?,?)',id,seen);
  let scans=0,checks=0,queries=0,keys=0,rows=0;
  for(const w of sources){
   const read=w.deserializeAttachment.bind(w);
   w.deserializeAttachment=()=>{checks++;return read()};
  }
  const storage={...signals.state.storage,sql:{exec(query,...args){
   const found=sql.exec(query,...args);
   if(query.startsWith('SELECT uid,seen FROM last_online')){
    queries++;
    keys+=JSON.parse(args[0]).length;
    rows+=found.length;
   }
   return found;
  }}};
  const group=new DirectSignals({...signals.state,storage,getWebSockets:()=>{scans++;return viewers}},{});
  for(const [i,w] of watchers.entries()){
   const friends=i%2===0?allowed:allowed.slice(5);
   await group.fetch(new Request('https://signals.internal/',{method:'POST',body:JSON.stringify({
    roster:{uid:w.session.uid,client:w.session.client,friends,hidden:false}
   })}));
   assert.deepEqual(w.messages[0].presence,friends.filter(id=>!previous.has(id)));
   assert.deepEqual(new Map(w.messages[0].lastSeen),previous);
  }
  assert.equal(scans,1);
  assert.equal(checks,1650);
  assert.equal(queries,1);
  assert.equal(keys,20);
  assert.equal(rows,20);
  console.log('60 initial lists with overlapping access, half with five peers excluded',JSON.stringify({
   scans,sourceAttachmentReads:checks,queries,keys,rows,
   snapshots:watchers.reduce((n,w)=>n+w.messages.length,0)
  }));
 }finally{Date.now=now}
}

{
 let time=clock;
 const now=Date.now;
 Date.now=()=>time;
 try{
  const observer=socket({uid:'history-viewer',client:'watching',friends:[],presenceHistory:true,
   waitingForPresenceRoster:true});
  const source=socket({uid:'recent-peer',friends:['history-viewer'],presenceLease:true,presenceStatus:'offline'});
  const unknown='unknown-peer';
  let fail=true,reads=0;
  const storage={...signals.state.storage,sql:{exec(query,...args){
   if(query.startsWith('SELECT uid,seen FROM last_online')){
    reads++;
    if(fail){fail=false;throw Error('temporary SQLite failure')}
   }
   return sql.exec(query,...args);
  }}};
  const group=new DirectSignals({...signals.state,storage,getWebSockets:()=>[observer,source]},{});
  group._inbox={purge(){}};
  const send=data=>group.fetch(new Request('https://signals.internal/',{method:'POST',body:JSON.stringify(data)}));
  const roster=friends=>send({roster:{uid:'history-viewer',client:'watching',friends,hidden:false}});
  await roster(['recent-peer']);
  assert.equal(observer.messages.at(-1).lastSeen,undefined);
  await roster([unknown,'recent-peer']);
  assert.equal(reads,2,'a failed read must be retried');
  assert.deepEqual(observer.messages.at(-1).lastSeen,[]);
  await group.webSocketMessage(source,'presence:online');
  assert.equal(observer.messages.at(-1).status,'online');
  time+=2000;
  await group.webSocketMessage(source,'presence:offline');
  assert.equal(observer.messages.at(-1).status,'offline');
  const recent=Math.floor(time/1000);
  assert.equal(observer.messages.at(-1).lastSeen,recent);
  await roster(['recent-peer']);
  assert.deepEqual(observer.messages.at(-1).lastSeen,[['recent-peer',recent]]);
  await roster([unknown]);
  assert.deepEqual(observer.messages.at(-1).lastSeen,[],'a cached timestamp cannot survive revocation on a snapshot');
  await send({disconnect:'recent-peer',erased:true});
  await roster([unknown,'recent-peer']);
  assert.deepEqual(observer.messages.at(-1).lastSeen,[],'deletion invalidates the cached value');
  assert.equal(group.presenceIndexes().byUid.has('recent-peer'),false);
 }finally{Date.now=now}
 console.log('SQLite retry, missing timestamp invalidation, per-connection roster revocation, and erasure verified');
}

{
 const now=Date.now;
 const time=clock+60000;
 Date.now=()=>time;
 try{
  const viewers=Array.from({length:5},(_,i)=>socket({uid:'expiry-viewer-'+i,friends:['expiry-wave'],presenceHistory:true}));
  const friends=viewers.map(w=>w.session.uid);
  const devices=Array.from({length:6},(_,i)=>socket({
   uid:'expiry-wave',device:'expiry-'+i,friends,presenceLease:true,presenceStatus:'online',
   presenceAt:time-300000,presenceUntil:time-12000+i*2000
  }));
  let writes=0,reads=0;
  for(const ws of [...viewers,...devices])ws.deserializeAttachment=function(){reads++;return this.session};
  const storage={...signals.state.storage,sql:{exec(query,...args){
   if(query.startsWith('INSERT INTO last_online'))writes++;
   return sql.exec(query,...args);
  }}};
  const wave=new DirectSignals({...signals.state,storage,getWebSockets:()=>[...viewers,...devices]},{});
  wave._inbox={remind:async()=>{}};
  await wave.alarm();
  const alarmReads=reads;
  assert.equal(alarmReads,11);
  for(const device of devices)wave.webSocketClose(device);
  const frames=viewers.flatMap(w=>w.messages);
  const seen=sql.exec('SELECT seen FROM last_online WHERE uid=?','expiry-wave')[0].seen;
  const expected=Math.floor((time-2000)/1000);
  assert.equal(writes,1);
  assert.equal(frames.length,5);
  assert.ok(frames.every(frame=>frame.status==='offline'&&frame.lastSeen===expected));
  assert.equal(seen,expected);
  console.log('six expirations in a single alarm',JSON.stringify({alarmReads,writes,frames:frames.length,
   bytes:frames.reduce((n,f)=>n+Buffer.byteLength(JSON.stringify(f)),0),saved:seen,expected}));
 }finally{Date.now=now}
}

{
 const now=Date.now;
 let time=clock;
 Date.now=()=>time;
 try{
  const viewer=socket({uid:'recent-viewer',friends:['short-session'],presenceHistory:true});
  const source=socket({uid:'short-session',friends:['recent-viewer'],presenceLease:true});
  const state={...signals.state,getWebSockets:()=>[viewer,source]};
  const group=new DirectSignals(state,{});
  const pulse=(worker,status)=>worker.webSocketMessage(source,'presence:'+status);
  await pulse(group,'online');
  time+=2000;
  await pulse(group,'offline');
  const first=Math.floor(time/1000);
  assert.equal(viewer.messages.at(-1).lastSeen,first);
  time+=1000;
  await pulse(group,'online');
  time+=1000;
  await pulse(group,'offline');
  const second=Math.floor(time/1000);
  assert.equal(viewer.messages.at(-1).lastSeen,second);
  const reopened=new DirectSignals(state,{});
  reopened.presence(viewer);
  assert.deepEqual(viewer.messages.at(-1).lastSeen,[['short-session',second]]);
  assert.equal(new DirectSignals(state,{}).saveLastOnline('short-session',first),second);
 }finally{Date.now=now}
 console.log('Rapid offline-online-offline, restart, and an older event retain the newest stored timestamp');
}

{
 const now=Date.now;
 let time=clock;
 Date.now=()=>time;
 try{
  let scans=0,reads=0;
  const devices=Array.from({length:60},(_,i)=>{
   const device=socket({uid:'lease-measure-'+i,friends:[],presenceLease:true,presenceStatus:'online',
    presenceAt:time,presenceUntil:time+presenceLease+i*1000});
   device.deserializeAttachment=function(){reads++;return this.session};
   return device;
  });
  const group=new DirectSignals({...signals.state,getWebSockets:()=>{scans++;return devices}}, {});
  let next;
  group._inbox={remind:async()=>{next=group.nextPresenceAlarm()}};
  assert.equal(group.nextPresenceAlarm(),time+presenceLease);
  scans=reads=0;
  time+=presenceLease;
  await group.alarm();
  assert.equal(next,time+1000);
  assert.equal(devices[0].readyState,3);
  assert.ok(devices.slice(1).every(device=>device.readyState===1));
  assert.deepEqual({scans,reads},{scans:0,reads:1});
  const cold=new DirectSignals(group.state,{});
  assert.equal(cold.nextPresenceAlarm(),next);
  assert.equal(scans,1);
  assert.equal(reads,61);
  console.log('warm expiry across 60 sockets',JSON.stringify({scans:0,reads:1}));
 }finally{Date.now=now}
}

{
 const now=Date.now;
 let time=clock;
 Date.now=()=>time;
 try{
  const viewer=socket({uid:'renew-viewer',friends:['renew-source'],presenceHistory:true});
  const source=socket({uid:'renew-source',device:'tablet',friends:['renew-viewer'],presenceLease:true});
  const sibling=socket({uid:'renew-source',device:'phone',friends:['renew-viewer'],presenceLease:true});
  const state={...signals.state,getWebSockets:()=>[viewer,source,sibling]};
  let group=new DirectSignals(state,{});
  const room='dm/renew-test';
  const ack=age=>'dm-shown:'+JSON.stringify(age===undefined?[room,1]:[room,1,age]);
  await group.webSocketMessage(source,'presence:online');
  const original=source.session.presenceUntil;
  time+=60000;
  await group.webSocketMessage(source,ack());
  await group.webSocketMessage(source,ack(-1));
  assert.equal(source.session.presenceUntil,original);
  const age=dmPresenceAge(time,time-5000,'online',clock);
  assert.equal(age,5);
  await group.webSocketMessage(source,ack(age));
  assert.equal(source.session.presenceUntil,time+presenceLease);
  assert.equal(source.session.presenceAt,time-5000);
  assert.equal(group.dmForeground.get(JSON.stringify(['renew-source','tablet',room,1])),time+5000);
  await group.webSocketMessage(sibling,'presence:online');
  assert.equal(group.nextPresenceAlarm(),time+presenceLease);
  time+=1000;
  await group.webSocketMessage(sibling,'presence:online');
  await group.webSocketMessage(sibling,ack(0));
  time=original;
  group=new DirectSignals(state,{});
  group._inbox={remind:async()=>{}};
  await group.alarm();
  assert.equal(source.readyState,1,'the old alarm cannot prematurely expire a renewed socket');
  time=source.session.presenceUntil;
  await group.alarm();
  assert.equal(source.readyState,3);
  assert.equal(viewer.messages.at(-1).status,'online');
  time=sibling.session.presenceUntil;
  await group.alarm();
  assert.equal(sibling.readyState,3);
  assert.equal(viewer.messages.at(-1).status,'offline');
  assert.equal(viewer.messages.at(-1).lastSeen,Math.floor(time/1000));
  assert.equal(group.nextPresenceAlarm(),Infinity);
  await group.webSocketMessage(viewer,'presence:online');
  assert.equal(group.nextPresenceAlarm(),Infinity,'a legacy client has no lease');
 }finally{Date.now=now}
 assert.equal(dmPresenceAge(40_000,39_000,'online',0),undefined);
 assert.equal(dmPresenceAge(60_000,59_000,'idle',0),undefined);
 assert.equal(dmPresenceAge(awayAfter,0,'online',0),undefined);
 const run=renewViaDm=>{
  let sentAt=0,standalone=0,acks=0,bytes=0;
  for(let time=1000;time<=600000;time+=1000){
   if(time%60000===0){
    const ack=['dm/renew-test',time/60000];
    const age=renewViaDm?dmPresenceAge(time,time-5000,'online',sentAt):undefined;
    if(age!==undefined){ack.push(age);sentAt=time}
    acks++;
    bytes+=Buffer.byteLength('dm-shown:'+JSON.stringify(ack));
   }
   if(time-sentAt>=presencePulse){
    standalone++;
    sentAt=time;
    bytes+=Buffer.byteLength('presence:online:5');
   }
  }
  return {standalone:standalone*60,acks:acks*60,bytes:bytes*60};
 };
 assert.equal(run(false).standalone,360);
 assert.equal(run(true).standalone,0);
 console.log('60 foreground sockets for 10 minutes',JSON.stringify({before:run(false),after:run(true)}));
}

async function measureAlarmRenewals(count,hibernateAfter=Infinity,jitter=false){
 const realNow=Date.now;
 const start=clock+1_000_000, end=start+3_600_000;
 let time=start, scheduled=null, writes=0, reads=0, reminderReads=0, empty=0;
 Date.now=()=>time;
 const fixtureDb=new DatabaseSync(':memory:');
 try{
  const devices=Array.from({length:count},(_,i)=>socket({uid:'timed-'+i,friends:[],presenceLease:true}));
  const state={
   getWebSockets:()=>devices.filter(ws=>ws.readyState===1),
   storage:{
    sql:{exec(query,...args){
     if(query.startsWith('SELECT start FROM reminders'))reminderReads++;
     const statement=fixtureDb.prepare(query);
     const rows=query.startsWith('SELECT')||query.includes('RETURNING seen')?statement.all(...args):(statement.run(...args),[]);
     return Object.assign(rows,{toArray:()=>rows});
    }},
    getAlarm:async()=>{reads++;return scheduled},
    setAlarm:async deadline=>{writes++;scheduled=deadline},
    deleteAlarm:async()=>{scheduled=null}
   }
  };
  let group=new DirectSignals(state,{}), handledAt=start;
  const pulses=devices.map((_,i)=>start+i*presencePulse/count);
  let sample=1;
  while(true){
   const pulse=Math.min(...pulses), next=Math.min(pulse,scheduled??Infinity);
   if(next>=end)break;
   if(next-handledAt>=hibernateAfter)group=new DirectSignals(state,{});
   time=handledAt=next;
   if(next===scheduled){
    scheduled=null;
    const live=devices.filter(ws=>ws.readyState===1).length;
    await group.alarm();
    if(devices.filter(ws=>ws.readyState===1).length===live)empty++;
   }else{
    const index=pulses.indexOf(next);
    const device=devices[index];
    sample=(sample*48271)%2147483647;
    pulses[index]+=presencePulse+(jitter?sample%40001-20000:0);
    await group.webSocketMessage(device,'presence:online');
    assert.equal(device.readyState,1);
   }
  }
  return {empty,writes,reads,reminderReads};
 }finally{fixtureDb.close();Date.now=realNow}
}
const one=await measureAlarmRenewals(1), sixty=await measureAlarmRenewals(60);
assert.deepEqual(one,{empty:0,writes:20,reads:1,reminderReads:1});
assert.ok(sixty.empty===0&&sixty.writes<=35);
const afterHibernation=await measureAlarmRenewals(1,10000);
assert.deepEqual(afterHibernation,{empty:0,writes:20,reads:20,reminderReads:19});
const twoAfterHibernation=await measureAlarmRenewals(2,10000);
assert.deepEqual(twoAfterHibernation,{empty:0,writes:27,reads:53,reminderReads:26});
const irregular=await measureAlarmRenewals(60,10000,true);
assert.ok(irregular.empty<29);
console.log('empty alarms over one hour',JSON.stringify({one,sixty,afterHibernation,twoAfterHibernation,irregular}));

{
 const realNow=Date.now;
 const fixtureDb=new DatabaseSync(':memory:');
 const start=clock+2_000_000;
 let time=start,scheduled=null,reads=0;
 Date.now=()=>time;
 try{
  const viewer=socket({uid:'scheduled-viewer',friends:['scheduled-person'],presenceHistory:true});
  const first=socket({uid:'scheduled-person',device:'first',friends:['scheduled-viewer'],presenceLease:true});
  const second=socket({uid:'scheduled-person',device:'second',friends:['scheduled-viewer'],presenceLease:true});
  const sockets=[viewer,first,second];
  const state={
   getWebSockets:()=>sockets.filter(ws=>ws.readyState===1),
   storage:{
    sql:{exec(query,...args){
     const statement=fixtureDb.prepare(query);
     const rows=query.startsWith('SELECT')||query.includes('RETURNING ')?statement.all(...args):(statement.run(...args),[]);
     return Object.assign(rows,{toArray:()=>rows});
    }},
    getAlarm:async()=>{reads++;return scheduled},
    setAlarm:async deadline=>{scheduled=deadline},
    deleteAlarm:async()=>{scheduled=null}
   }
  };
  const env={DIRECT:{prepare:()=>({bind:()=>({all:async()=>({results:[{uid:'scheduled-viewer',device:'browser'}]})})})}};
  const received=[];
  const newInstance=()=>{
   const group=new DirectSignals(state,env);
   group.inbox.send=async(...args)=>{received.push({args,time});return true};
   return group;
  };
  let group=newInstance();
  const pulse=ws=>group.webSocketMessage(ws,'presence:online');
  const fire=async late=>{
   assert.notEqual(scheduled,null);
   time=scheduled+(late??0);
   scheduled=null;
   await group.alarm();
  };
  const reminder=(id,when)=>group.inbox.plan({room:'srv/test',id,start:when});
  await group.inbox.settings('scheduled-viewer','browser',{op:'save',
   endpoint:'https://fcm.googleapis.com/fcm/send/reminder0123456789',prefs:{group:true,dm:true,quiet:false,muted:[]}});
  await pulse(first);
  await pulse(second);
  const initial=start+presenceLease;
  assert.equal(scheduled,initial);
  await reminder('later',initial+10_000);
  await reminder('first',initial-10_000);
  await reminder('dropped',initial-11_000);
  assert.equal(scheduled,initial-11_000);
  group=newInstance();
  await reminder('dropped',0);
  assert.equal(scheduled,initial-10_000);
  const earlier=start+100_000;
  await reminder('rescheduled',earlier+10_000);
  group=newInstance();
  await reminder('rescheduled',earlier);

  time=start+presencePulse;
  assert.equal(first.session.presenceAlarmHint,initial);
  group=newInstance();
  const beforeWake=reads;
  await pulse(first);
  assert.equal(reads,beforeWake,'an early renewal can reuse its hint on wake');
  assert.equal(scheduled,earlier,'the hint cannot replace the earlier updated reminder');
  let entered,unblock;
  const deliveryEntered=new Promise(resolve=>{entered=resolve});
  const deliveryWait=new Promise(resolve=>{unblock=resolve});
  const send=group.inbox.send;
  group.inbox.send=async(...args)=>{entered();await deliveryWait;return send(...args)};
  const delivery=fire();
  try{
   await Promise.race([deliveryEntered,delivery.then(()=>assert.fail('expected the reminder to be sent'))]);
   const readsWhileSending=reads;
   await pulse(first);
   assert.equal(reads,readsWhileSending+1,'a running reminder cannot make a renewal skip restoring the alarm');
   assert.equal(scheduled,initial);
  }finally{unblock();await delivery}
  assert.deepEqual(received.map(item=>item.time),[earlier]);
  assert.equal(scheduled,initial-10_000);

  time=start+2*presencePulse;
  group=newInstance();
  const beforeNearWake=reads;
  await pulse(first);
  await pulse(second);
  assert.equal(reads,beforeNearWake+1,'a near-term hint still requires the real schedule');
  assert.equal(scheduled,initial-10_000,'renewals cannot postpone an earlier reminder');
  group=newInstance();
  await fire();
  assert.deepEqual(received.map(item=>item.time),[earlier,initial-10_000]);
  assert.equal(scheduled,initial+10_000);
  assert.equal(viewer.messages.at(-1).status,'online');
  await fire();
  assert.deepEqual(received.map(item=>item.time),[earlier,initial-10_000,initial+10_000]);
  const firstExpiry=first.session.presenceUntil;
  assert.equal(scheduled,firstExpiry);
  time=firstExpiry-30_000;
  await pulse(second);
  assert.equal(scheduled,firstExpiry,'a renewing sibling cannot postpone the first expiry');
  await fire();
  assert.equal(first.readyState,3);
  assert.equal(second.readyState,1);
  assert.equal(viewer.messages.at(-1).status,'online');
  const lastExpiry=second.session.presenceUntil;
  await reminder('together',lastExpiry);
  group=newInstance();
  await fire(1400);
  const last=viewer.messages.filter(message=>message.status==='offline');
  assert.equal(last.length,1);
  assert.equal(last[0].lastSeen,Math.floor(lastExpiry/1000));
  assert.equal(second.readyState,3);
  assert.deepEqual(received.map(item=>item.time),[earlier,initial-10_000,initial+10_000,lastExpiry+1400]);
  assert.equal(scheduled,null);
  await group.alarm();
  assert.equal(received.length,4,'a retried alarm must not re-send an already completed reminder');
 }finally{fixtureDb.close();Date.now=realNow}
 console.log('alarms preserve rescheduled and canceled reminders, sibling and final expiry, restart, and retry');
}

{
 const realNow=Date.now;
 const start=clock+3_000_000;
 let time=start,scans=0,reads=0;
 Date.now=()=>time;
 try{
  const visible=socket({uid:'cold-visible',friends:['cold-user'],presenceHistory:true});
  const revoked=socket({uid:'cold-revoked',client:'cold-revoked-browser',friends:[],presenceHistory:true});
  const audience=[visible.session.uid,revoked.session.uid];
  const expired=socket({uid:'cold-user',friends:audience,presenceLease:true,presenceStatus:'online',
   presenceAt:start-200000,presenceUntil:start});
  const surviving=socket({uid:'cold-user',friends:audience,presenceLease:true,presenceStatus:'online',
   presenceAt:start-190000,presenceUntil:start+10000});
  const sockets=[visible,revoked,expired,surviving,...Array.from({length:56},(_,i)=>socket({
   uid:'cold-unrelated-'+i,friends:[],presenceLease:true,presenceStatus:'online',presenceAt:start,presenceUntil:start+presenceLease
  }))];
  for(const ws of sockets)ws.deserializeAttachment=function(){reads++;return this.session};
  const state={...signals.state,getWebSockets:()=>{scans++;return sockets.filter(ws=>ws.readyState<3)}};
  let group=new DirectSignals(state,{});
  let next;
  group._inbox={remind:async()=>{next=group.nextPresenceAlarm()}};
  await group.alarm();
  const rebuild={scans,reads};
  assert.deepEqual(rebuild,{scans:1,reads:60});
  assert.equal(expired.readyState,3);
  assert.equal(surviving.readyState,1);
  assert.equal(surviving.session.previousOnlineAt,start);
  assert.equal(visible.messages.at(-1).status,'online');
  assert.equal(revoked.messages.length,0);
  assert.equal(next,surviving.session.presenceUntil);

  const updateRoster=friends=>group.fetch(new Request('https://local/',{method:'POST',
   body:JSON.stringify({roster:{uid:'cold-revoked',client:'cold-revoked-browser',friends,hidden:false}})}));
  assert.equal((await updateRoster(['cold-user'])).status,204);
  assert.deepEqual(revoked.messages.at(-1).presence,['cold-user']);
  assert.equal((await updateRoster([])).status,204);
  assert.deepEqual(revoked.messages.at(-1).presence,[]);
  const revokedFrames=revoked.messages.length;

  time=next+1200;
  group=new DirectSignals(state,{});
  group._inbox={remind:async()=>{}};
  await group.alarm();
  assert.equal(surviving.readyState,3);
  assert.equal(visible.messages.at(-1).status,'offline');
  assert.equal(visible.messages.at(-1).lastSeen,Math.floor(next/1000));
  assert.equal(revoked.messages.length,revokedFrames);
  group.presence(visible);
  assert.deepEqual(visible.messages.at(-1).lastSeen,[['cold-user',Math.floor(next/1000)]]);
  group.presence(revoked);
  assert.deepEqual(revoked.messages.at(-1).lastSeen,[]);
  console.log('cold expiry with 60 sockets, per-viewer grants, revocation and history',JSON.stringify(rebuild));
 }finally{Date.now=realNow}
}

{
 const realNow=Date.now, time=clock+4_000_000;
 Date.now=()=>time;
 try{
  const viewer=socket({uid:'cold-close-viewer',friends:['cold-close-user'],presenceHistory:true});
  const source=socket({uid:'cold-close-user',friends:['cold-close-viewer'],presenceLease:true,
   presenceStatus:'online',presenceAt:time,presenceUntil:time+presenceLease});
  const pending=socket({pending:'cold-close-user'});
  const ended=socket({ended:true});
  const group=new DirectSignals({...signals.state,getWebSockets:()=>[source,viewer,pending,ended]},{});
  group.webSocketClose(source);
  assert.equal(viewer.messages.at(-1).status,'offline');
  assert.equal(viewer.messages.at(-1).lastSeen,Math.floor(time/1000));
  assert.equal(group.presenceIndexes().byUid.has('cold-close-user'),false);
  assert.equal(group.nextPresenceAlarm(),Infinity);
  assert.equal(group.presenceIndexes().byUid.size,1);
  console.log('cold normal close excludes the closed lease and pending or ended sessions');
 }finally{Date.now=realNow}
}

for(const total of [60,300]){
 const time=clock+5_000_000,realNow=Date.now;
 Date.now=()=>time;
 try{
  const viewers=Array.from({length:12},(_,i)=>socket({
   uid:'roster-viewer-'+i,friends:['roster-owner','roster-shared'],presenceAt:time
  }));
  const viewerIds=viewers.map(ws=>ws.session.uid);
  const owner=socket({uid:'roster-owner',client:'owner-browser',friends:viewerIds,presenceAt:time,presenceSnapshotAt:time});
  const peer=socket({uid:'roster-shared',friends:viewerIds,presenceAt:time});
  const sockets=[...Array.from({length:total-14},(_,i)=>socket({uid:'roster-other-'+i})),owner,peer,...viewers];
  let scans=0,reads=0;
  for(const ws of sockets)ws.deserializeAttachment=function(){reads++;return this.session};
  const group=new DirectSignals({...signals.state,getWebSockets:()=>{scans++;return sockets}},{});
  const roster=friends=>group.fetch(new Request('https://local/',{method:'POST',
   body:JSON.stringify({roster:{uid:'roster-owner',client:'owner-browser',friends,hidden:false}})}));
  assert.equal((await roster([])).status,204);
  const revoked={scans,reads};
  assert.equal(revoked.scans,1);
  if(total===60)assert.equal(revoked.reads,60);
  else assert.ok(revoked.reads>total,'sessions past the memory limit must be read normally');
  for(const ws of viewers){
   assert.equal(ws.messages.length,1);
   assert.deepEqual(ws.messages[0].presence,['roster-shared']);
  }
  const restored=viewers[0];
  assert.equal((await roster([restored.session.uid])).status,204);
  assert.deepEqual(owner.messages.at(-1).presence,[restored.session.uid]);
  assert.equal(restored.messages.at(-1).status,'online');
  assert.ok(viewers.slice(1).every(ws=>ws.messages.length===1));
  console.log('cold permission revoke with 12 refreshed views',JSON.stringify({total,...revoked}));
 }finally{Date.now=realNow}
}

{
 const time=Date.now();
 const viewers=Array.from({length:60},(_,i)=>socket({uid:'fanout-'+i,friends:i===59?[]:['fanout-source'],presenceHistory:i<30}));
 const source=socket({uid:'fanout-source',friends:viewers.map(w=>w.session.uid),presenceLease:true,
  presenceStatus:'online',presenceAt:time-presenceLease,presenceUntil:time});
 const instance=new DirectSignals({...signals.state,getWebSockets:()=>[source,...viewers]},{});
 instance._inbox={remind:async()=>{}};
 const stringify=JSON.stringify;
 let encoded=0;
 JSON.stringify=function(value,...args){
  if(value?.uid==='fanout-source'&&value.status==='offline')encoded++;
  return stringify(value,...args);
 };
 try{await instance.alarm()}finally{JSON.stringify=stringify}
 const delivered=viewers.flatMap(w=>w.messages);
 assert.equal(delivered.length,59);
 assert.equal(encoded,2);
 assert.ok(viewers.slice(0,30).every(ws=>ws.messages[0].lastSeen===Math.floor(time/1000)));
 assert.ok(viewers.slice(30,59).every(ws=>!Object.hasOwn(ws.messages[0],'lastSeen')));
 assert.deepEqual(viewers[59].messages,[]);
 console.log('cold offline fanout encodes 2 payloads for 59 authorized recipients; state and privacy retained');
}

for(const mode of ['deviceLogout','retired']){
 const uid='device-check-'+mode,device='first',peer='observer-'+mode,now=Date.now();
 const online={uid,friends:[peer],presenceLease:true,presenceStatus:'online',presenceAt:now,presenceUntil:now+presenceLease};
 const affected=socket({...online,device,client:'affected',at:100});
 const remaining=socket({...online,device:mode==='deviceLogout'?device:'second',client:'remaining',at:101});
 const pending=socket({pending:uid,device,at:100});
 const viewer=socket({uid:peer,friends:[uid],presenceHistory:true});
 for(const ws of [affected,pending])ws.close=code=>{ws.closeCode=code};
 const instance=new DirectSignals({...signals.state,getWebSockets:()=>[affected,remaining,pending,viewer]},{});
 instance._inbox={sql:{exec(){}}};
 const post=data=>instance.fetch(new Request('https://signals.internal/',{method:'POST',body:JSON.stringify(data)}));
 instance.presence(viewer,{snapshotOnly:true});
 assert.equal(viewer.messages.at(-1).presence.includes(uid),true);
 const before=viewer.messages.length;
 assert.equal((await post({[mode]:{uid,device,cutoff:100},notices:[]})).status,204);
 assert.deepEqual([affected.closeCode,pending.closeCode],[4004,4004]);
 assert.deepEqual(affected.session,{ended:true});
 assert.deepEqual(pending.session,{ended:true});
 await instance.webSocketMessage(affected,'presence:online');
 assert.equal(affected.closeCode,4004);
 assert.deepEqual(affected.session,{ended:true});
 assert.equal(viewer.messages.slice(before).some(message=>message.status==='offline'),false);
 await post({notices:[[uid,'dm/check']]});
 assert.deepEqual(affected.messages,[]);
 assert.deepEqual(remaining.messages,['dm/check']);
 // The close callback may run after the replacement has already received data.
 instance.webSocketClose(affected);
 assert.equal(viewer.messages.slice(before).some(message=>message.status==='offline'),false);
 instance.webSocketClose(remaining);
 const offline=viewer.messages.slice(before).filter(message=>message.status==='offline');
 assert.equal(offline.length,1);
 assert.ok(offline[0].lastSeen>=Math.floor(now/1000));
}
console.log('device logout and retirement stop routing before the close callback and preserve permitted presence');
