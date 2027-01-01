import {DatabaseSync} from 'node:sqlite';
import {NextPush,desktopArrivals,desktopDestination,desktopSnapshot} from '../../chat-lab/next-push.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const db=new DatabaseSync(':memory:');
for(const name of ['direct','guild','channel','channel-retention','channel-activity']){
 db.exec(readFileSync(new URL('../../chat-lab/'+name+'.sql',import.meta.url),'utf8'));
}
let operations=0;
const sql={exec:(q,...args)=>{operations++;const results=db.prepare(q).all(...args);return {toArray:()=>results}}};
const tasks=[];
let lookups=0;
let afterLookup;
const state={storage:{sql},waitUntil:task=>tasks.push(task)};
const focused=new Set();
const shownDm=new Set();
const push=new NextPush(state,{prepare:q=>({bind:(...args)=>({all:async()=>{
 lookups++;
 const results=db.prepare(q).all(...args);
 const change=afterLookup;afterLookup=undefined;
 await change?.();
 return {results};
}})})},(uid,device,room,seq)=>room.startsWith('dm/')?shownDm.has(JSON.stringify([uid,device,room,seq])):focused.has(uid+'/'+device));
const sent=[];push.send=async endpoint=>{sent.push(endpoint);return true};
db.exec(`
 INSERT INTO users(uid) VALUES('u'),('p');
 INSERT INTO devices(id,uid,pub) VALUES('pc','u','x'),('phone','u','y'),('sender','p','z');
 INSERT INTO handles VALUES('u','user','pc'),('p','peer','sender');
 INSERT INTO servers(id,owner) VALUES('srv/1','p'),('chn/1','p');
 INSERT INTO guilds(id,title) VALUES('srv/1','general'),('chn/1','child');
 INSERT INTO team_channels VALUES('chn/1','srv/1',NULL);
 INSERT INTO rooms(id,server,epoch) VALUES('chn/1','chn/1',1),('dm/1',NULL,1);
 INSERT INTO members VALUES('chn/1','u','member',1),('dm/1','u','member',1),('dm/1','p','member',1);
 INSERT INTO channel_keys VALUES('sender','p',0,'z','c',0),('pc','u',0,'x','a',0),('phone','u',1,'y','b',0);
 INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig) VALUES('chn/1',4,'post',2,'sender','body','{"pc":"1","phone":"2"}','sig');
 INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(1,'dm/1','post','p',1,'post','','body');
`);

{
 const received=[];
 const pc={uid:'u',device:'pc',client:'one',desktop:true,at:100};
 const socket=a=>({readyState:1,deserializeAttachment:()=>a,send:value=>received.push(JSON.parse(value).desktopArrival)});
 const web=socket({...pc,desktop:false});
 const clients=[web,socket(pc),socket({...pc,device:'phone'})];
 const dm=()=>desktopArrivals(push.db,clients,'dm/1',1,['u']);
 const channel=()=>desktopArrivals(push.db,clients,'chn/1',4,['u']);
 const before=lookups;
 await desktopArrivals(push.db,[web],'dm/1',1,['u']);
 await desktopArrivals(push.db,clients,'dm/1',1,['someone']);
 assert.equal(lookups,before);
 await dm();
 assert.equal(lookups,before+1);
 assert.equal(received.length,2);
 assert.deepEqual(received[0],{room:'dm/1',seq:1,server:'dm/1',epoch:1,id:'post',actor:'p'});
 const dmRoute=received[0];
 received.length=0;
 await channel();
 assert.equal(received.length,2);
 assert.deepEqual(received[0],{room:'chn/1',seq:4,server:'srv/1',since:1,epoch:2,id:'post',actor:'p'});
 const channelRoute=received[0];
 const snapshot=()=>desktopSnapshot(push.db,pc,[dmRoute,channelRoute,{...dmRoute,id:'missing'}]);
 assert.deepEqual(await snapshot(),{keep:[0,1]});
 assert.deepEqual(await desktopSnapshot(push.db,pc,Array(65).fill(dmRoute)),{});
 const verify=async(route,session=pc)=>(await desktopDestination(push.db,session,route)).ok===true;
 for(const route of [dmRoute,channelRoute]){
  assert.ok(await verify(route));
  for(const patch of [{seq:20},{epoch:4},{id:'other'},{server:'other'},{since:9}])assert.ok(!await verify({...route,...patch}));
  assert.ok(!await verify(route,{...pc,uid:'other'}));
  assert.ok(!await verify(route,{...pc,device:'unknown'}));
 }
 for(const change of [
  "INSERT INTO blocks VALUES('u','p')",
  "INSERT INTO blocks VALUES('p','u')",
  "INSERT INTO next_mutes VALUES('u','dm/1'),('u','server:srv/1')",
  "INSERT INTO dm_seen VALUES('dm/1','u',1);INSERT INTO channel_seen VALUES('chn/1','u','pc',1,4,'user',2)",
  "UPDATE users SET cutoff=100 WHERE uid='u'",
  "UPDATE users SET disabled=1 WHERE uid='u'",
  "UPDATE devices SET revoked=1 WHERE uid='u'",
  "UPDATE events SET wire='';UPDATE channel_posts SET body=''",
  "UPDATE members SET role='ban' WHERE uid='u'"
 ]){
  db.exec('SAVEPOINT desktop;'+change);
  received.length=0;
  await dm();await channel();
  for(const route of [dmRoute,channelRoute]){
   await desktopArrivals(push.db,[socket(pc)],route.room,route.seq,['u']);
  }
  assert.deepEqual(received,[],change);
  assert.deepEqual(await snapshot(),{keep:[]},change);
  const read=change.startsWith('INSERT INTO dm_seen');
  assert.equal(await verify(dmRoute),read,change);
  assert.equal(await verify(channelRoute),read,change);
  db.exec('ROLLBACK TO desktop; RELEASE desktop');
 }
 // A different device of the same account can still be eligible.
 db.exec("SAVEPOINT one_device;UPDATE devices SET revoked=1 WHERE id='phone'");
 assert.ok(!await verify(dmRoute,pc),'DM is frozen until rotation completes');
 db.exec("UPDATE rooms SET frozen=0 WHERE id='dm/1'");
 for(const route of [dmRoute,channelRoute]){
  await desktopArrivals(push.db,[socket({...pc,device:'phone'})],route.room,route.seq,['u']);
  assert.deepEqual(received,[]);
  assert.ok(await verify(route,pc));
 }
 db.exec("ROLLBACK TO one_device;RELEASE one_device");
 afterLookup=()=>{pc.client='another'};
 await dm();
 assert.equal(received.length,1);
 console.log('Desktop delivery eligibility, revocation, race and zero Web-only D1 calls passed');
}
const prefs={group:true,dm:true,quiet:false,muted:[]};
const set=(device,muted=[])=>push.settings('u',device,{op:'save',endpoint:'https://fcm.googleapis.com/fcm/send/1234567890123456'+device,prefs:{...prefs,muted}});
{
 const url='https://fcm.googleapis.com/fcm/send/1234567890123456';
 const profile=name=>name==='extra'?'pc':name;
 const save=name=>push.settings('u',profile(name),{op:'save',endpoint:url+name,prefs:{...prefs}});
 const web=(name,op)=>push.settings('u',profile(name),{op,endpoint:url+name});
 const desktop=(op,opts={})=>push.settings('u','pc',{op,...opts});
 for(const name of ['pc','extra','phone'])await save(name);
 for(const name of ['pc','extra']){
  const {token}=await web(name,'desktopOffer');
  assert.equal((await push.settings('p','pc',{op:'desktopPair',token})).paired,false);
  assert.equal((await desktop('desktopPair',{token})).paired,true);
  assert.equal((await desktop('desktopPair',{token})).paired,false);
  await save(name);
  assert.equal((await web(name,'desktopStatus')).paired,true);
 }
 const {links}=await desktop('desktopLinks');
 assert.equal(links.length,2);
 assert.equal((await push.settings('u','phone',{op:'desktopLinks'})).links.length,0);
 const ws={readyState:1,deserializeAttachment:()=>({uid:'u',device:'pc',at:100,desktop:true}),send:s=>ws.event=JSON.parse(s).desktopArrival};
 const linkId=links[0].id;
 const policy={id:linkId,dm:true,group:true,all:true};
 await assert.rejects(()=>push.settings('u','phone',{op:'desktopPolicy',...policy}));
 await assert.rejects(()=>desktop('desktopPolicy',{...policy,all:1}));
 for(const [enabled,all,ack,expected] of [[true,true,true,0],[true,true,false,3],[false,false,true,2],[true,false,true,1]])for(const room of ['dm/1','chn/1']){
  const seq=room==='dm/1'?1:4,dm=seq===1?enabled:true,group=seq===4?enabled:true;
  const updated=await desktop('desktopPolicy',{...policy,dm,group,all});
  assert.equal(updated.links.find(l=>l.id===linkId).dm,dm);
  db.exec("UPDATE subscribers SET last=0,event=''");
  const issue=push.schedule(room,seq,['u']);
  await desktopArrivals(push.db,[ws],room,seq,['u'],issue);
  if(ack)push.acknowledge(ws.event.receipt,ws);
  await tasks.pop();
  assert.equal(sent.splice(0).length,expected);
 }
 for(const mode of ['accepted','wrong socket','timeout','detach']){
  db.exec("UPDATE subscribers SET last=0,event=''");
  const room=mode==='accepted'?'chn/1':'dm/1',seq=room==='dm/1'?1:4;
  const issue=push.schedule(room,seq,['u']);
  assert.equal(issue('u','phone',ws),undefined);
  await desktopArrivals(push.db,[ws],room,seq,['u'],issue);
  const {receipt}=ws.event;
  assert.equal(receipt.length,36);
  if(mode!=='timeout')push.acknowledge(receipt,mode==='wrong socket'?{}:ws);
  if(mode==='detach')await web('extra','desktopDetach');
  await tasks.pop();
  push.acknowledge(receipt,ws);
  assert.equal(push.receipts.size,0);
  assert.deepEqual(sent.splice(0).sort(),(mode==='accepted'?['phone']:mode==='detach'?['extra','phone']:['extra','pc','phone']).map(n=>url+n));
 }
 const last=(await desktop('desktopLinks')).links[0];
 assert.deepEqual(await desktop('desktopUnlink',{id:last.id}),{links:[]});
 assert.equal((await web('pc','status')).enabled,true);
 const {token}=await web('pc','desktopOffer');
 db.exec("UPDATE subscribers SET prefs=json_set(prefs,'$.offer.until',0)");
 assert.equal((await desktop('desktopPair',{token})).paired,false);
 push.purge('u');
 await save('pc');await save('phone');
 const initial={version:0,lead:'pc',dm:true,group:true,devices:[{key:'pc',enabled:true,pause:false},{key:'phone',enabled:true,pause:true}]};
 const {route}=await desktop('saveRoutes',initial);
 assert.equal((await desktop('saveRoutes',initial)).conflict,true);
 assert.equal((await push.settings('p','pc',{op:'routes'})).route,undefined);
 await assert.rejects(()=>desktop('saveRoutes',{...route,devices:[route.devices[1]]}));
 await assert.rejects(()=>desktop('saveRoutes',{...route,devices:[...route.devices,route.devices[0]]}));
 let saved=route;
 for(const [enabled,pause,ack,expected] of [[true,true,true,0],[true,true,false,1],[true,false,true,1],[false,false,false,0]]){
  saved=(await desktop('saveRoutes',{...saved,devices:[initial.devices[0],{key:'phone',enabled,pause}]})).route;
  for(const [room,seq] of [['dm/1',1],['chn/1',4]]){
   db.exec("UPDATE subscribers SET last=0,event=''");
   const issue=push.schedule(room,seq,['u']);
   await desktopArrivals(push.db,[ws],room,seq,['u'],issue);
   if(ack)push.acknowledge(ws.event.receipt,ws);
   await tasks.pop();
   assert.equal(sent.splice(0).filter(x=>x===url+'phone').length,expected);
  }
 }
 await desktop('saveRoutes',{...saved,lead:'',devices:saved.devices.map(d=>({...d,enabled:false}))});
 ws.event=null;
 const disabled=push.schedule('dm/1',1,['u']);
 await desktopArrivals(push.db,[ws],'dm/1',1,['u'],disabled);
 assert.equal(ws.event,null);
 await tasks.pop();
 assert.equal(sent.length,0);
 push.purge('u');
 assert.equal((await desktop('routes')).route,undefined);
 // Two native clients without any browser subscription.
 await desktop('saveRoutes',initial);
 for(const ack of [true,false]){
  const second={readyState:1,deserializeAttachment:()=>({uid:'u',device:'phone',at:100,desktop:true}),send:s=>second.event=JSON.parse(s).desktopArrival};
  const issue=push.schedule('dm/1',1,['u']);
  await desktopArrivals(push.db,[second,ws],'dm/1',1,['u'],issue);
  assert.equal(second.event,undefined);
  if(ack)push.acknowledge(ws.event.receipt,ws);
  await tasks.pop();
  assert.equal(Boolean(second.event),!ack);
 }
 push.purge('u');
 console.log('Direct device controls, optional priority, fallback and stale edits passed');
 console.log('Two profiles, unlinked phone, wrong account, expired and reused pairing, timeout, socket binding and detach passed');
}
await set('pc',['srv/1']);await set('phone',['chn/1']);
const channel=()=>push.flush('chn/1',4,['u']);
const dm=()=>push.flush('dm/1',1,['u']);
await channel();assert.equal(sent.length,0);
await set('pc');await set('phone');
db.exec("INSERT INTO next_mutes VALUES('u','server:srv/1')");
await channel();assert.equal(sent.length,0);
db.exec("DELETE FROM next_mutes;INSERT INTO next_mutes VALUES('u','chn/1')");
await channel();assert.equal(sent.length,0);
db.exec('DELETE FROM next_mutes');
for(const device of ['pc','phone']){
 const endpoint='https://fcm.googleapis.com/fcm/send/1234567890123456'+device;
 await push.settings('u',device,{op:'update',endpoint,prefs:{...prefs,quiet:true}});
}
await channel();await dm();assert.equal(sent.length,0);
await set('pc');await set('phone');
db.exec("INSERT INTO channel_seen VALUES('chn/1','u','pc',1,4,'user',2)");
await channel();assert.equal(sent.length,0);
db.exec('DELETE FROM channel_seen');
const savePause=db.prepare('INSERT OR REPLACE INTO next_ops VALUES(1,1,?)');
savePause.run(JSON.stringify({maintenance:{all:true},maintenanceUntil:Date.now()+60000}));
await channel();await dm();assert.equal(sent.length,0);
savePause.run(JSON.stringify({maintenance:{all:true},maintenanceAudience:'only',testers:['u']}));
await channel();await dm();assert.equal(sent.length,0);
savePause.run(JSON.stringify({maintenance:{all:true},maintenanceAudience:'except',testers:['p']}));
await channel();await dm();assert.equal(sent.length,0);
savePause.run(JSON.stringify({maintenance:{all:true},maintenanceUntil:Date.now()-1000}));
focused.add('u/pc');
await channel();assert.deepEqual(sent.map(endpoint=>endpoint.endsWith('phone')),[true]);
focused.clear();
await channel();assert.equal(sent.length,2);
console.log('Focused device uses in-app delivery and another device can receive push; blur restores push');
const destinationEndpoint=sent.find(x=>x.endsWith('pc'));
const route=(device='pc',received=Date.now())=>push.settings('u',device,{op:'destination',endpoint:destinationEndpoint,received});
assert.deepEqual(await route(),{kind:'channel',server:'srv/1',channel:'chn/1'});
assert.deepEqual(await route('phone'),{});
assert.deepEqual(await route('pc',Date.now()-90000),{});
db.exec("INSERT INTO next_mutes VALUES('u','chn/1')");
assert.deepEqual(await route(),{});
db.exec("DELETE FROM next_mutes");
db.exec("INSERT INTO dm_seen VALUES('dm/1','u',1)");
await dm();assert.equal(sent.length,2);
db.exec("DELETE FROM dm_seen; UPDATE devices SET revoked=1 WHERE id='phone';UPDATE rooms SET frozen=0");
const ack=JSON.stringify(['u','pc','dm/1',1]);
shownDm.add(ack);
await dm();assert.equal(sent.length,2);
shownDm.delete(ack);
// Stale focus alone must not suppress delivery from a background tab.
focused.add('u/pc');
await dm();await dm();assert.equal(sent.length,3);assert.ok(sent.at(-1).endsWith('pc'));
focused.clear();
assert.deepEqual(await route(),{kind:'dm',thread:'dm/1'});
db.exec("INSERT INTO dm_seen VALUES('dm/1','u',1)");
assert.deepEqual(await route(),{kind:'dm',thread:'dm/1'});
db.exec("DELETE FROM dm_seen");
console.log('DM and channel destinations, stale, mute, other device and read suppression passed');
{
let alarm=0;
state.storage.setAlarm=x=>alarm=x;
state.storage.deleteAlarm=()=>alarm=0;
const start=Date.now()+5000,room='chn/1',id='party';
db.prepare("INSERT INTO guild_events VALUES(?,?,'party','','',?,'p')").run(room,id,new Date(start).toISOString());
db.prepare("INSERT INTO guild_answers VALUES(?,?,'u')").run(room,id);
await push.plan({room,id,start});
assert.equal(alarm,start);
await push.plan({room,id,start:0});assert.equal(alarm,0);
await push.plan({room,id,start});
const real=Date.now;
try{
 Date.now=()=>start;
 afterLookup=()=>push.plan({room,id,start:0});
 await push.remind();
 assert.equal(sent.length,3,'cancel during attendee lookup must stop delivery');
 Date.now=real;
 await push.plan({room,id,start});
 Date.now=()=>start;
 await push.remind();await push.remind();assert.equal(alarm,0);
 assert.equal(sent.length,4);
 assert.deepEqual(await route(),{kind:'channel',server:room,channel:room});
 db.exec("DELETE FROM guild_answers");
 assert.deepEqual(await route(),{});
 sent.pop();
}finally{Date.now=real}
console.log('RSVP reminder, cancellation, one delivery, revoked phone, click after withdrawal passed');
}
db.exec("UPDATE subscribers SET last=0,event=''; UPDATE channel_posts SET body=''");
await channel();assert.equal(sent.length,3);
db.exec("UPDATE users SET disabled=2 WHERE uid='u'");
await dm();assert.equal(sent.length,3);
console.log('mock push OK: server + channel mute, cross-device reads, endpoint dedup, revoked phone, deletion and suspension');

push.purge('u');
const baseline=lookups;
push.schedule('dm/1',1,['u']);
assert.equal(lookups,baseline);assert.equal(tasks.length,0);
db.exec("UPDATE users SET disabled=0 WHERE uid='u'");
await set('pc');
for(let i=0;i<12;i++)push.schedule('dm/1',1,['u']);
assert.equal(tasks.length,1);
db.exec("INSERT INTO dm_seen VALUES('dm/1','u',1)");
await Promise.all(tasks);
assert.equal(lookups-baseline,1);assert.equal(sent.length,3);
console.log('Push D1 queries: no subscriber 0, twelve simultaneous notices 1, seen during wait suppressed');

const endpoint='https://fcm.googleapis.com/fcm/send/1234567890123456pc';
const update=async patch=>push.settings('u','pc',{op:'update',endpoint,prefs:{...prefs,...patch}});
const writes=()=>db.prepare('select total_changes() n').get().n;
const w=writes();await update({});assert.equal(writes(),w);
for(const options of [{dm:false},{quiet:true},{group:false}]){
 await update(options);
 push.schedule(options.group===false?'chn/1':'dm/1',5,['u']);
 assert.equal(tasks.length,1);
}
await update({});
db.exec("DELETE FROM dm_seen");
await dm();assert.equal(sent.length,4);
push.schedule('dm/1',1,['u']);
assert.equal(tasks.length,1);
const signing=await Promise.all([push.key(),push.key()]);
assert.equal(signing[0].pub,signing[1].pub);
assert.equal((await new NextPush(state,{}).key()).pub,signing[0].pub);
console.log('unchanged preference writes 0; disabled or duplicate extra D1 queries 0; restart push key stable');

let start=operations;
await update({dm:false});
assert.equal(operations-start,2);
await assert.rejects(push.settings('u','phone',{op:'save',endpoint,prefs}));
start=operations;
await push.settings('u','phone',{op:'remove',endpoint});
assert.equal(operations-start,1);
assert.ok((await push.settings('u','pc',{op:'status',endpoint})).enabled);
assert.deepEqual(await push.settings('u','pc',{op:'status',endpoint}),{enabled:true,routing:false,choices:{dm:false,group:true}});
const repaired='https://fcm.googleapis.com/fcm/send/replacementEndpoint';
await push.settings('u','phone',{op:'save',endpoint:repaired,previous:endpoint,prefs:{...prefs}});
assert.ok((await push.settings('u','pc',{op:'status',endpoint})).enabled);
await push.settings('u','phone',{op:'remove',endpoint:repaired});
await push.settings('u','pc',{op:'save',endpoint:repaired,previous:endpoint,prefs:{...prefs}});
assert.equal((await push.settings('u','pc',{op:'status',endpoint})).enabled,false);
assert.ok((await push.settings('u','pc',{op:'status',endpoint:repaired})).enabled);
await push.settings('u','pc',{op:'save',endpoint,previous:repaired,prefs:{...prefs}});
console.log('push settings, replacement and status are isolated by account and device');

{
 const pair=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const keys={auth:Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),p256dh:Buffer.from(await crypto.subtle.exportKey('raw',pair.publicKey)).toString('base64url')};
 const endpoint=destinationEndpoint;
 db.exec("UPDATE users SET disabled=0;UPDATE channel_posts SET body='body';UPDATE subscribers SET last=0,event=''");
 await push.settings('u','pc',{op:'save',endpoint,prefs:{...prefs},keys});
 const tickets=[];
 push.send=async(url,params,ticket)=>{tickets.push(ticket);return true};
 await channel();await dm();
 const [first,second]=tickets;
 assert.ok(first&&second&&first!==second);
 const delayed=ticket=>push.settings('u','pc',{op:'destination',endpoint,ticket,received:Date.now()+120000});
 const normalQueries=lookups,normalLocal=operations;
 assert.deepEqual(await delayed(second),{kind:'dm',thread:'dm/1'});
 assert.equal(lookups-normalQueries,1);
 assert.equal(operations-normalLocal,2);
 afterLookup=()=>update({dm:false});
 assert.deepEqual(await delayed(second),{});
 await update({});
 assert.deepEqual(await delayed(first),{kind:'channel',server:'srv/1',channel:'chn/1'});
 assert.deepEqual(await delayed(crypto.randomUUID()),{});
 assert.deepEqual(await delayed(undefined),{});
 db.exec("INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(2,'dm/1','post-2','p',1,'post','','body')");
 await push.flush('dm/1',2,['u']);
 assert.equal(tickets.length,3);
 assert.deepEqual(await delayed(tickets[2]),{kind:'dm',thread:'dm/1'});
 db.exec("UPDATE channel_posts SET body=''");
 assert.deepEqual(await delayed(first),{});
 const real=globalThis.fetch;let size=0;
 try{
  let attempts=0;
  globalThis.fetch=async(url,init)=>{
   size=init.body.byteLength;
   assert.ok(!Buffer.from(init.body).includes(first));
   return new Response(null,{status:++attempts===1?503:201});
  };
  assert.ok(await NextPush.prototype.send.call(push,endpoint,keys,first));
  assert.ok(size>0);
  assert.equal(attempts,2);
  assert.ok((await push.settings('u','pc',{op:'status',endpoint})).enabled);
  push.send=NextPush.prototype.send.bind(push);
  db.exec('UPDATE subscribers SET last=0');
  globalThis.fetch=async()=>new Response(null,{status:410});
  await assert.rejects(push.settings('u','pc',{op:'test',endpoint}),/delivery/);
  assert.deepEqual(await push.settings('u','pc',{op:'status',endpoint}),{enabled:false,routing:false});
 }finally{globalThis.fetch=real}
 await push.settings('u','pc',{op:'save',endpoint,prefs:{...prefs},keys});
 push.send=async(url,params,ticket)=>{tickets.push(ticket);return true};
 await dm();
 const current=tickets.at(-1);
 assert.deepEqual(await delayed(current),{kind:'dm',thread:'dm/1'});
 const removeLookups=lookups;
 afterLookup=async()=>{
  await push.settings('u','pc',{op:'remove',endpoint});
  await push.settings('p','sender',{op:'save',endpoint,prefs:{...prefs},keys});
 };
 assert.deepEqual(await delayed(current),{});
 assert.equal(lookups-removeLookups,1);
 assert.deepEqual(await push.settings('p','sender',{op:'destination',endpoint,ticket:current}),{});
 console.log('Rechecking notification destination uses one D1 read and two local queries; removed or replaced endpoints cannot reuse the ticket');
 console.log('delayed push, notification routing, temporary failure retry and expired endpoint removal passed',size);
}
