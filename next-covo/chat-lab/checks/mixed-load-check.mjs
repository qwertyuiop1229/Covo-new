import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {unpackReceiptFrame} from '../channel-push.mjs';

// The disposable Worker still uses the native D1 binding and batches.
function meterDatabase(db,stats){
 const originals=new WeakMap();
 const names=new WeakMap();
 const count=(result,table)=>{
  if(stats.tables){
   const entry=stats.tables[table]??={reads:0,count:0};
   entry.reads+=result.meta.rows_read;
   entry.count++;
  }
  stats.reads+=result.meta.rows_read;
  stats.writes+=result.meta.rows_written;
  stats.statements++;
  return result;
 };
 const wrap=(prepared,table)=>{
  const wrapper={
   bind:(...values)=>wrap(prepared.bind(...values),table),
   all:async()=>count(await prepared.all(),table),
   run:async()=>count(await prepared.run(),table),
   first:async column=>{
    const {results:[row]}=count(await prepared.all(),table);
    return row?(column===undefined?row:row[column]):null;
   }
  };
  originals.set(wrapper,prepared);
  names.set(wrapper,table);
  return wrapper;
 };
 return {
  prepare:sql=>wrap(db.prepare(sql),sql.match(/\b(?:FROM|INTO|UPDATE)\s+(\w+)/i)?.[1]??'other'),
  batch:async queries=>(await db.batch(queries.map(query=>originals.get(query)))).map((r,i)=>count(r,names.get(queries[i])))
 };
}

export function instrumentLoadWorker(worker,secret){
 const fixtureSession=[
  'const loadSecret='+JSON.stringify(secret)+';',
  'const loadChecked="2026-12-21T12:00:00.000001Z";',
  'const counters=()=>({reads:0,writes:0,statements:0,requests:0,webSocketMessages:0});',
  'const workerLoad=counters();',
  "const generation=token=>token.startsWith(loadSecret+'.')?Promise.resolve(loadChecked):actualGeneration(token);",
  'const session=(token,proof,...args)=>{',
  " if(!token.startsWith(loadSecret+'.'))return actualSession(token,proof,...args);",
  " const {uid,device,parent,pub,parentPub,exp}=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));",
  ' if(exp<=Date.now()/1000)return false;',
  ' return {uid,device,parent,pub,parentPub,at:1,checked:loadChecked,link:device===parent?undefined:device};',
  '};'
 ].join('\n');
 return instrumentCounters(worker.replace('session,generation,reviewerIdentity','session as actualSession,generation as actualGeneration,reviewerIdentity'),fixtureSession);
}

// Local Miniflare only. Ordinary traffic checks keep the real session functions.
export function instrumentCounters(worker,initial='const counters=()=>({reads:0,writes:0,statements:0,requests:0,webSocketMessages:0});const workerLoad=counters();'){
 return worker
  .replace('const origin=',meterDatabase.toString()+'\n'+initial+'\nconst origin=')
  .replace('constructor(state,env){this.state=state;this.env=env;',
   'constructor(state,env){this.load=counters();this.state=state;this.env={...env,DIRECT:meterDatabase(env.DIRECT,this.load)};')
  .replace(' async fetch(req){',' async fetch(req){\n  if(new URL(req.url).pathname==="/test-load-metrics")return Response.json(this.load);\n  this.load.requests++;')
  .replace(' async webSocketMessage(ws,data){',' async webSocketMessage(ws,data){\n  this.load.webSocketMessages++;')
  .replace('  const path=new URL(req.url).pathname;\n  if(path==="/release"',
   '  const path=new URL(req.url).pathname;\n  if(path==="/test-load-metrics"){\n   const stub=env.SIGNALS.get(env.SIGNALS.idFromName("covo-next-chat-v1"));\n   return Response.json({worker:workerLoad,durable:await (await stub.fetch("https://signals.internal/test-load-metrics")).json()});\n  }\n  workerLoad.requests++;\n  env={...env,DIRECT:meterDatabase(env.DIRECT,workerLoad)};\n  if(path==="/release"');
}

function percentile(values,fraction){
 assert.ok(values.length);
 return Math.round(values.toSorted((a,b)=>a-b)[Math.ceil(values.length*fraction)-1]);
}

async function until(predicate){
 const deadline=performance.now()+6000;
 while(!predicate()){
  assert.ok(performance.now()<deadline,'Timed out waiting for delivery');
  await delay(5);
 }
}

export async function measureMixedLoad({db,send,watch,metrics,secret},browser){
 const room='srv/'+crypto.randomUUID();
 const peer=Array.from({length:60},(_,slot)=>{
  const uid='mixed'+Math.floor(slot/2),parent='load'+(slot-slot%2),device='load'+slot;
  const identity={uid,parent,device,pub:device,parentPub:parent,exp:Math.floor(Date.now()/1000)+600};
  return {uid,device,token:secret+'.'+Buffer.from(JSON.stringify(identity)).toString('base64url')+'.local',frames:[]};
 });
 const owner=peer[0],boxes=Object.fromEntries(peer.map(({device},i)=>[device,String(i).padStart(151,'0')]));
 const q=(sql,...args)=>db.prepare(sql).bind(...args);
 for(let i=0;i<peer.length;i+=2){
  const {uid,device}=peer[i],alternate=peer[i+1].device;
  await db.batch([
   q('INSERT INTO users(uid) VALUES(?)',uid),
   q('INSERT INTO devices(id,uid,pub) VALUES(?,?,?),(?,?,?)',device,uid,device,alternate,uid,alternate),
   q('INSERT INTO handles VALUES(?,?,?)',uid,uid,device),
   q('INSERT INTO channel_keys(device,uid,slot,pub,agreement) VALUES(?,?,0,?,?),(?,?,1,?,?)',device,uid,device,device,alternate,uid,alternate,alternate)
  ]);
 }
 await db.batch([
  q('INSERT INTO servers VALUES(?,?,0)',room,owner.uid),
  q('INSERT INTO rooms VALUES(?,?,1,0)',room,room),
  q("INSERT INTO guilds(id,title) VALUES(?,'mixed load')",room),
  ...peer.filter((_,i)=>i%2===0).map((p,i)=>q('INSERT INTO members VALUES(?,?,?,1)',room,p.uid,i===0?'owner':'member'))
 ]);
 const epoch=await db.prepare('SELECT epoch FROM rooms WHERE id=?').bind(room).first('epoch');
 // Seed retained history. New posts below use the real publish route.
 const wire=JSON.stringify(boxes);
 await db.batch(Array.from({length:120},(_,i)=>q(
  'INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted) VALUES(?,?,?,?,?,?,?,?,unixepoch())',
  room,i+1,crypto.randomUUID(),epoch,owner.device,'a'.repeat(680),wire,'b'.repeat(86))));
 await db.batch(peer.filter((_,i)=>i%2===0).map(p=>q('INSERT INTO channel_seen VALUES(?,?,?,1,119,?,?)',room,p.uid,p.device,p.uid,epoch)));
 let head=120;
 const call=(p,body)=>send(p.token,{client:p.client,...body});
 const open=async p=>{
  const client=p.client=crypto.randomUUID();
  p.ws=await watch(p.token,client,event=>p.frames.push({received:performance.now(),event}));
 };
 const history={room,push:true,epoch,since:1,revision:0,compactKeys:true,emptyDelta:true,receiptDelta:true,receiptVersion:null};
 const resume=async(p,after)=>{
  await open(p);
  const view=await call(p,{op:'list',social:true,directory:true,activeGuild:{room,history:{...history,...p.snapshot,after}}});
  const cursor=view.guildView?.history;
  assert.equal(cursor?.epoch,epoch,JSON.stringify({error:view.error,status:view.status,guild:view.guildView?.error,history:cursor?.error,fields:Object.keys(view)}));
  p.snapshot={receiptVersion:cursor.receiptVersion,receiptSize:cursor.receiptSize??p.snapshot?.receiptSize};
  return cursor;
 };
 const post=async ()=>{
  const id=crypto.randomUUID(),started=performance.now();
  const result=await call(owner,{op:'channel',cmd:'publish',...history,after:head,
   post:{id,epoch,uid:owner.uid,device:owner.device,sig:'b'.repeat(86),body:'a'.repeat(680),boxes}});
  assert.equal(result.last,head+1);
  head=result.last;
  return {id,started};
 };
 const difference=(before,after)=>Object.fromEntries(Object.keys(after).map(k=>[k,
  Object.fromEntries(Object.entries(after[k]).map(([name,value])=>[name,value-before[k][name]]))]));
 const stable=peer.slice(0,24),reconnecting=peer.slice(24);
 try{
  await Promise.all(peer.map(p=>resume(p,head)));
  await delay(120);
  for(const mixed of [false,true,false,true,false,true]){
   const devices=mixed?reconnecting:[];
   const limited=peer[58];
   if(mixed)await db.prepare('INSERT INTO team_timeout VALUES(?,?,unixepoch()+60)').bind(room,limited.uid).run();
   const active=mixed?stable:peer;
   const readers=mixed?stable.filter((_,i)=>i===1||i%2===0&&i>=2):[peer[2],peer[4],peer[6]];
   for(const p of devices)p.ws.close();
   await delay(70);
   for(const p of peer)p.frames=[];
   const before=await metrics(),start=performance.now(),resumed=[],shown=[],ackShown=[],reconnectViews=new Map();
   const previousHead=head;
   const browserWork=browser(mixed);
   void browserWork.catch(()=>{});
   const first=await post();
   const secondPost=delay(180).then(post);
   void secondPost.catch(()=>{});
   const resumes=devices.map(async p=>{
    await delay(20+Number(p.device.slice(4))%6*28);
    const started=performance.now();
    const current=await resume(p,previousHead);
    assert.equal(current.role,p.uid===limited.uid?'reader':'member');
    assert.ok(current.page.some(row=>row.id===first.id&&row.box===boxes[p.device]));
    reconnectViews.set(p,current);
    resumed.push(performance.now()-started);
   });
   const seen=readers.map(async(p,i)=>{
    await delay(30+(mixed?i%3*10:i*60));
    const started=performance.now();
    const result=await call(p,{op:'channel',cmd:'seen',room,push:true,seen:previousHead+1,epoch});
    assert.ok(result.ok);
    return [p.uid,started];
   });
   const [,receiptTimes,second]=await Promise.all([Promise.all(resumes),Promise.all(seen),secondPost]);
   const acknowledged=(frame,uid)=>unpackReceiptFrame(frame.event).some(d=>d?.change?.actorUid===uid&&d.change.seen===previousHead+1);
   try{
    await until(()=>active.every(p=>(p===owner||[first,second].every(post=>p.frames.some(f=>f.event?.row?.id===post.id)))&&
     receiptTimes.every(([uid])=>p.frames.some(f=>acknowledged(f,uid)))));
   }catch(error){
    console.log('Load delivery sample',peer.slice(0,4).map(p=>p.frames.flatMap(f=>unpackReceiptFrame(f.event)).map(f=>({room:f?.room,seq:f?.row?.seq,resync:f?.resync,seen:f?.change?.seen,reader:f?.change?.actorUid}))),difference(before,await metrics()));
    throw error;
   }
   for(const p of active){
    for(const post of p===owner?[]:[first,second]){
     const frame=p.frames.find(f=>f.event?.row?.id===post.id);
     assert.equal(frame.event.row.box,boxes[p.device]);
     assert.equal(frame.event.row.boxes,undefined);
     shown.push(frame.received-post.started);
    }
    for(const [uid,started] of receiptTimes){
     ackShown.push(p.frames.find(f=>acknowledged(f,uid)).received-started);
    }
   }
   if(mixed){
    const missing=devices.reduce((total,p)=>total+receiptTimes.filter(([uid])=>
     !reconnectViews.get(p).cursors?.some(c=>c.uid===uid&&c.seq===previousHead+1)&&!p.frames.some(f=>acknowledged(f,uid))).length,0);
    assert.equal(missing,0,'Reconnecting devices missed a receipt in both history and WebSocket delivery');
    const forbidden=await call(limited,{op:'channel',cmd:'publish',...history,after:head,
     post:{id:crypto.randomUUID(),epoch,uid:limited.uid,device:limited.device,sig:'b'.repeat(86),body:'a'.repeat(680),boxes}});
    assert.equal(forbidden.error,'membership');
    await db.prepare('DELETE FROM team_timeout WHERE server=? AND uid=?').bind(room,limited.uid).run();
   }
   const browserTiming=await browserWork;
   const elapsed=Math.round(performance.now()-start);
   console.log('mixed channel load',JSON.stringify({mixed,devices:peer.length,reconnected:devices.length,readers:readers.length,elapsed,
    usage:difference(before,await metrics()),frames:peer.reduce((n,p)=>n+p.frames.length,0),
    postP95:percentile(shown,.95),receiptP95:percentile(ackShown,.95),
    reconnectP95:resumed.length?percentile(resumed,.95):null,browser:browserTiming}));
  }
  await db.prepare('UPDATE devices SET revoked=1 WHERE id=?').bind(peer[59].device).run();
  assert.ok((await call(peer[59],{...history,op:'channel',cmd:'history',after:head})).error);
  await db.prepare("UPDATE members SET role='ban' WHERE room=? AND uid=?").bind(room,peer[56].uid).run();
  assert.ok((await call(peer[56],{...history,op:'channel',cmd:'history',after:head})).error);
  const allowed=await call(owner,{...history,op:'channel',cmd:'history',after:head});
  assert.ok(allowed.page?.length&&!allowed.error);
  for(const {ws} of peer)ws.close();
  const removed=await call(owner,{op:'guild',cmd:'destroy',room,rev:1});
  assert.deepEqual(removed.removed,[room]);
  const accounts=JSON.stringify([...new Set(peer.map(p=>p.uid))]);
  await db.batch(['channel_keys','handles','devices','users'].map(table=>
   q('DELETE FROM '+table+' WHERE uid IN (SELECT value FROM json_each(?))',accounts)));
  console.log('mixed channel permission checks passed');
 }finally{for(const {ws} of peer)if(ws?.readyState===1)ws.close()}
}

