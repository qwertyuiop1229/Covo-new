import {channelFiles} from '../channel-files.mjs';
import {encodeFile,openFile,openThumb} from '../media-file.mjs';
import {downloadFor} from '../channel-file-ui.mjs';
import {relay} from '../channel-relay.mjs';
import {reserve,enroll,recoverEnrollment} from '../channel-enrollment.mjs';
import {prepareChannel} from '../channel-auto.mjs';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {channel as createGroup} from '../fixture.mjs';
import {groupId,stageChannelMessage,receiveChannelMessage} from '../channel-mls.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from '../fixture.mjs';
import {dispatch} from '../direct-core.mjs';
import {registerChannelKey} from '../channel.mjs';
import {sealPost,openPost,postKeyCache} from '../channel-crypto.mjs';
import {encode} from '../../src/crypto/deviceKeys.ts';
const src=name=>readFileSync(name+'.sql','utf8');
const room='srv/'+crypto.randomUUID();
{
 const now=Math.floor(Date.now()/1000);
 const packages=['ready-1','ready-2'].map(packageId=>({
  expires:now+3600,item:{value:{expires:now+3600,join:{packageId}}}
 }));
 const device='fixture-device';
 const channel={room,epoch:1,role:'member',roster:[{uid:'member',device}],
  local:{get:async key=>key.startsWith('channel-mls/')?{ready:{}}:
   key.startsWith('mls-pool/')?packages:undefined,save:async()=>{writes++}}};
 let writes=0,calls=0;
 const open=()=>prepareChannel(channel,{uid:'member',deviceId:device},async()=>'',async(_,request)=>{
  calls++;assert.equal(request.kind,'pool');
  if(calls===1)throw Error('fixture network interruption');
  return {};
 },()=>true,()=>{});
 await assert.rejects(open(),/fixture network interruption/);
 assert.equal(channel.nextPool,undefined);
 await open();
 assert.equal(writes,1);
 await open();
 assert.equal(calls,2);
 assert.ok(channel.nextPool>Date.now());
 console.log('ready reopen uses no join; unchanged package pool has no vault write; failed upload retries');
 const lockDescriptor=Object.getOwnPropertyDescriptor(navigator,'locks');
 Object.defineProperty(navigator,'locks',{configurable:true,value:{request:(_name,work)=>work()}});
 try{
  for(const [supported,expected] of [[true,['join']],[false,['join','pool','join']]]){
   const saved=new Map([['mls-pool/'+room,packages]]);
   const fresh={...channel,poolJoin:true,ready:undefined,nextPool:undefined,local:{
    get:async key=>saved.get(key),save:async(key,data)=>saved.set(key,data)
   }};
   const calls=[];
   const open=()=>prepareChannel(fresh,{uid:'member',deviceId:device},async()=>'',async(_,request)=>{
    calls.push(request.kind);
    if(request.pool){
     assert.equal(request.pool.length,2);
     assert.equal(saved.has('mls-upload/'+room),false);
    }
    return request.kind==='pool'?{ok:true}:{value:[],recovery:{delay:0},poolAccepted:supported};
   },()=>true,()=>{});
   await open();
   assert.deepEqual(calls,expected);
   assert.deepEqual(saved.get('mls-upload/'+room),['ready-1','ready-2']);
   await open();
   assert.deepEqual(calls,[...expected,'join']);
  }
 }finally{
  if(lockDescriptor)Object.defineProperty(navigator,'locks',lockDescriptor);
  else delete navigator.locks;
 }
 console.log('cold open batches compatible servers, falls back on old servers, and does not upload twice');
}
{
 const file=new File([new Uint8Array(25*1024*1024)],'preview.png');
 const encoded=await encodeFile(room,0,file);
 const line={id:'preview-post',payload:encoded.text};
 const state={room,epoch:1,lines:[line]};
 let requests=0,bytes=0;
 const call=async (_op,{part})=>{
  requests++;bytes+=encoded.parts[part].byteLength;
  return encoded.parts[part];
 };
 const open=()=>downloadFor(state,line,call,()=>true)();
 const copies=await Promise.all([open(),open()]);
 assert.deepEqual(copies.map(blob=>blob.size),[file.size,file.size]);
 assert.equal(requests,2);
 assert.equal(bytes,file.size+32);
 const received=Promise.withResolvers(),release=Promise.withResolvers();
 const access=downloadFor(state,line,async(...args)=>{
  received.resolve();await release.promise;return call(...args);
 },()=>true);
 const pending=access(),joined=access();
 await received.promise;
 state.lines=[];
 release.resolve();
 for(const result of await Promise.allSettled([pending,joined]))assert.equal(result.reason?.message,'membership');
 assert.equal(requests,3);
 state.lines=[line];
 assert.equal((await open()).size,file.size);
 assert.equal(requests,5);
 console.log('25 MiB concurrent preview: two part requests and 26214432 bytes; removal and retry passed');

 const opened=Promise.withResolvers(),releasePart=Promise.withResolvers();
 let abortedParts=0;
 const shared=downloadFor(state,line,async (_op,{part},signal)=>{
  abortedParts++;
  if(part===0){opened.resolve();await releasePart.promise;}
  signal.throwIfAborted();
  return encoded.parts[part];
 },()=>true);
 const firstViewer=new AbortController(),lastViewer=new AbortController();
 const leaving=shared(firstViewer.signal),staying=shared(lastViewer.signal);
 const outcomes=Promise.allSettled([leaving,staying]);
 await opened.promise;
 firstViewer.abort();
 releasePart.resolve();
 assert.deepEqual((await outcomes).map(r=>r.status),['rejected','fulfilled']);
 assert.equal(abortedParts,2);

 const firstPart=Promise.withResolvers();
 const stop=downloadFor(state,line,async (_op,{part},signal)=>{
  assert.equal(part,0,'a closed preview must not request the second part');
  firstPart.resolve();
  return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
 },()=>true);
 const closed=new AbortController();
 const canceled=assert.rejects(stop(closed.signal),{name:'AbortError'});
 await firstPart.promise;
 closed.abort();
 await canceled;
 assert.equal((await open()).size,file.size);
 console.log('closing a preview cancels its only transfer, leaves a shared transfer running, and allows a fresh retry');
}
const pub=async pair=>encode(await crypto.subtle.exportKey('spki',pair.publicKey));
async function make(uid,parent){
 const sender=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
 const dh=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 const device=encode(crypto.getRandomValues(new Uint8Array(16)).buffer);
 const agreement=await pub(dh);
 const s={uid,device,at:10,pub:await pub(sender),agreement,link:device,parent:parent?.s.device||device,parentPub:parent?.s.pub||await pub(sender)};
 const keys={uid,deviceId:device,agreementPublicKey:agreement};
 const sign=async b=>encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},sender.privateKey,b));
 return {s,keys,sign,agreement:dh.privateKey,seal:(view,msg)=>sealPost(room,view.epoch,view.roster,keys,sign,msg),open:e=>openPost(room,e,keys,dh.privateKey)};
}
await isolated(async(store,mf,restart)=>{
 const sql=src('direct').slice(src('direct').indexOf('CREATE TABLE handles'))+'\n'+src('guild')+'\n'+src('channel')+'\n'+src('channel-retention')+'\n'+src('channel-replies')+'\n'+src('channel-activity')+'\n'+src('reaction-mask')+'\n'+src('channel-receipt-version')+'\n'+src('channel-receipt-dedup')+'\n'+src('channel-receipt-delta');
 for(const stmt of sql.split(/;\s*(?=ALTER |CREATE |$)/).filter(x=>x.trim()))await store.run(stmt);
 const run=(...a)=>store.run(...a);
 const api=(a,cmd,fields={})=>dispatch(store,()=>{},a.s,{op:['art','activity','like','history','pins','publish','pin','remove'].includes(cmd)?'channel':'guild',cmd,room,...fields});
 const users=[];
 for(let i=0;i<30;i++){
  const id='user'+i;
  const a=await make(id),b=await make(id,a);users.push(a,b);
  await run('INSERT INTO users(uid) VALUES(?)',id);
  await run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',a.s.device,id,a.s.pub);
  await run('INSERT INTO handles VALUES(?,?,?)',id,id,a.s.device);
  await registerChannelKey(store,a.s);await registerChannelKey(store,b.s);
 }
 const [a,phone,b,other]=users;
 await api(a,'create',{title:'一般'});
 {
  const counts=[];
  for(const bundled of [false,true]){
   const request={op:'guild',cmd:'show',room,client:'fixture',profileVersions:{}};
   const history={room,after:0,cursors:true};
   const standalone={op:'channel',cmd:'history',client:request.client,...history};
   const requests=bundled?[{...request,history}]:[request,standalone];
   store.reset();
   const responses=[];
   for(const payload of requests)responses.push(await dispatch(store,()=>{},a.s,payload));
   const [overview,separatePage]=responses;
   const page=bundled?overview.history:separatePage;
   assert.ok(page&&!page.error);
   const {history:_,...view}=overview;
   const bytes=parts=>parts.reduce((total,part)=>total+Buffer.byteLength(JSON.stringify(part)),0);
   counts.push({view,page,reads:store.reads,writes:store.writes,requestBytes:bytes(requests),responseBytes:bytes(responses)});
  }
  assert.deepEqual(counts[0].view,counts[1].view);
  assert.deepEqual(counts[0].page,counts[1].page);
  assert.ok(counts[1].reads<counts[0].reads);
  assert.equal(counts[1].writes,counts[0].writes);
  assert.ok(counts[1].requestBytes+counts[1].responseBytes<counts[0].requestBytes+counts[0].responseBytes);
  console.log('server overview plus first history D1 and JSON bytes',counts.map(({view,page,...metrics})=>metrics));
  const invalid=await api(a,'show',{history:{room:'chn/'+crypto.randomUUID()}});
  assert.equal(invalid.history,undefined);
  assert.equal((await api(b,'show',{history:{room}})).error,'membership');
 }
 if(process.env.COVO_6_CHANNELS==='yes'){
  for(let i=1;i<30;i++)await run("INSERT INTO members VALUES(?,?,'member',1)",room,'user'+i);
  const measure=async receivers=>{
   const view=await api(a,'history');
   const post=await a.seal(view,'6台のテスト');
   store.reset();
   const notified=[];
   const previousRun=store.run;
   if(process.env.COVO_MEASURE)store.run=async(...args)=>{
    const before=store.reads;
    const result=await previousRun.apply(store,args);
    console.log('query reads',store.reads-before,args[0].slice(0,55));return result;
   };
   const sent=await dispatch(store,id=>notified.push(id),a.s,{op:'channel',cmd:'publish',room,post,epoch:view.epoch,since:view.since,after:view.last});
   store.run=previousRun;
   assert.equal(new Set(notified).size,30);
   assert.ok(notified.every(Boolean));
   assert.ok(!sent.error);
   assert.equal(sent.roster,undefined);
   console.log('publish response before/after',Buffer.byteLength(JSON.stringify({...sent,roster:view.roster})),Buffer.byteLength(JSON.stringify(sent)));
   console.log('devices, request bytes, D1 read/write',view.roster.length,Buffer.byteLength(JSON.stringify(post)),store.reads,store.writes);
   store.reset();let total=0;
   for(const r of receivers){
    const delta=await api(r,'history',{epoch:view.epoch,since:view.since,after:view.last});
    assert.equal(await r.open(delta.page.at(-1)),'6台のテスト');
    total+=Buffer.byteLength(JSON.stringify(delta));
   }
   console.log('receive devices, bytes, reads',receivers.length,total,store.reads);
  };
  await measure(users.slice(0,2));
  const family=[a,phone];
  for(let i=0;i<30;i++)for(let slot=2;slot<6;slot++){
   const participant=await make('user'+i,users[i*2]);
   participant.s.approvedSlot=slot;
   await registerChannelKey(store,participant.s);
   if(!i)family.push(participant);
  }
  await measure(family);
  const next=await make(a.s.uid,a);
  await assert.rejects(registerChannelKey(store,{...next.s,approvedSlot:6}));
  await registerChannelKey(store,{...next.s,approvedSlot:4});
  assert.ok((await api(family[4],'history')).error);
  await assert.rejects(registerChannelKey(store,family[4].s));
  family[4]=next;next.s.approvedSlot=4;
  await measure(family);
  if(process.env.COVO_BIG){
   const full=await api(a,'history');
   const packet=await a.seal(full,'あ'.repeat(2000));
   assert.ok((await api(a,'publish',{post:packet,epoch:full.epoch,since:full.since,after:full.last})).page.length);
   await (await import('../channel-budget.mjs')).measure({store,room,a,extra:phone,packet,api,full});
  }
  console.log('six channel slots, replacement and old key denial passed');return;
 }
 const move=(who,id,previous,name)=>dispatch(store,()=>{},who.s,{op:'moveFolder',data:{room,id,previous,name}});
 const folderId=crypto.randomUUID();
 assert.ok((await move(a,folderId,null,'ゲーム')).ok);
 assert.equal((await move(a,crypto.randomUUID(),null,'古い画面')).error,'changed');
 assert.equal((await move(b,crypto.randomUUID(),null,'未参加')).error,'changed');
 const groups=async who=>(await dispatch(store,()=>{},who.s,{op:'list',social:true})).groups;
 assert.deepEqual((await groups(phone))[0].servers,[room]);
 await dispatch(store,()=>{},phone.s,{op:'folder',data:{id:folderId,on:true}});
 assert.ok((await groups(a))[0].collapsed);
 assert.ok((await move(phone,null,folderId)).ok);
 assert.deepEqual(await groups(a),[]);
 console.log('folders between devices and stale move passed');
 const first=await api(a,'history');
 const art=(action,data={})=>api(a,'art',{epoch:first.epoch,action,...data});
 const item={id:'1'.repeat(32),slot:'e0',name:'wave',emoji:'',description:'',mime:'image/webp',art:btoa('RIFFxxxxWEBP')};
 assert.equal((await art('create',{items:[item]})).items[0].name,'wave');
 assert.equal((await art('list')).items.length,1);
 assert.equal((await art('get',item)).item.art,item.art);
 assert.equal((await art('create',{items:[{...item,slot:'e50'}]})).error,'membership');
 assert.equal((await art('edit',{item:{...item,name:'changed'}})).ok,true);
 assert.equal((await art('remove',{item})).ok,true);
 assert.equal((await art('get',item)).item,undefined);
 console.log('artwork create, limit, edit and remove passed');
 const send=(u,post)=>api(u,'publish',{post});
 const initial=await a.seal(first,'first');
 assert.equal((await send(a,initial)).page.length,1);
 {
  const current=await api(phone,'history');
  const latest=current.page.at(-1).seq;
  const history={room,epoch:current.epoch,since:current.since,revision:current.revision,after:latest,seen:latest,cursors:true};
  const combined=await api(phone,'show',{history});
  assert.equal(combined.history.page.length,0);
  assert.equal(combined.history.roster,undefined);
  assert.ok(combined.history.cursors.some(cursor=>cursor.uid===phone.s.uid&&cursor.seq===latest));
  store.reset();
  const duplicate=await api(phone,'history',{...history,seen:undefined,cursors:false});
  assert.deepEqual(duplicate.page,[]);
  assert.equal(store.writes,0);
  console.log('unnecessary reconnect history D1 rows',store.reads,'writes',store.writes);
  await run('DELETE FROM channel_seen WHERE room=? AND device=?',room,phone.s.device);
 }
 const control=(user,cmd,id,view,on=true)=>api(user,cmd,{id,epoch:view.epoch,revision:view.revision,on});
 assert.equal((await control(a,'pin',initial.id,first)).page[0].pinned,1);
 assert.ok((await control(a,'remove',initial.id,first)).error);
 await run("INSERT INTO friends VALUES('dm','user0','user1','pair','','yes')");
 const edit=async(cmd,role)=>api(a,cmd,{target:'user1',role,rev:(await api(a,'show')).rev});
 const join=async()=>{
  await edit('invite');
  const {ticket}=(await api(b,'index')).rows[0];
  await api(b,'join',{ticket});
 };
 await join();
 if(process.argv.includes('--team')){
  for(const stmt of (src('channel-mls')+'\n'+src('channel-files')).split(';').filter(x=>x.trim()))await run(stmt);
  const objects=new Map();
  let fault=true;
  let pauseUpload;
  const media=await channelFiles(store,{put:async(k,v)=>{if(pauseUpload)await pauseUpload();objects.set(k,v)},get:async k=>objects.get(k),delete:async k=>{if(fault)throw Error('offline');objects.delete(k)}},false);
  const change=async(cmd,fields={},who=a)=>api(who,cmd,{rev:(await api(a,'show')).rev,...fields});
  assert.ok((await change('kick',{target:a.s.uid},b)).error);
  assert.ok(!(await edit('kick')).error);
  assert.ok((await api(b,'show')).error);
  await join();
  assert.ok(!(await api(b,'show')).error);
  console.log('owner protected, kick and fresh invite OK');
  const role=(await change('roleSave',{title:'部員',color:'#6355ff',writable:true,createInvites:false})).created;
  assert.equal((await api(a,'show')).roles.find(x=>x.id===role).createInvites,0);
  assert.ok(role);
  const opts={title:'部室',gate:role};
  assert.ok((await change('channelAdd',opts,b)).error);
  const rev=(await api(a,'show')).rev;
  const results=await Promise.all([api(a,'channelAdd',{rev,...opts}),api(phone,'channelAdd',{rev,...opts})]);
  const child=results.find(x=>x.created)?.created;
  assert.ok(child);
  assert.equal(results.filter(x=>x.error).length,1);
  assert.ok((await change('roleDrop',{id:role})).error);
  assert.ok((await api(a,'show',{room:child})).error);
  assert.equal((await api(b,'show')).channels.length,0);
  assert.equal((await api(a,'show')).channels.length,1);
  const history=u=>api(u,'history',{room:child});
  const grant=on=>change('grant',{target:'user1',id:role,on});
  const sendChild=async(u,text)=>{
   const v=await history(u);
   const post=await sealPost(child,v.epoch,v.roster,u.keys,u.sign,text);
   return api(u,'publish',{room:child,post});
  };
  assert.ok((await history(b)).error);assert.ok((await history(other)).error);
  assert.ok((await api(a,'show',{room:child})).error);
  assert.ok((await change('roleDrop',{id:role})).error);
  assert.equal((await sendChild(a,'参加前')).page.length,1);
  await grant(true);
  const social=(actor,op,data)=>dispatch(store,()=>{},actor.s,{op,data});
  assert.equal((await social(b,'nickname',{room,nickname:'なかま'})).nickname,'なかま');
  assert.equal((await api(a,'show')).people.find(x=>x.uid===b.s.uid).nickname,'なかま');
  let repeats=0;
  const same=await dispatch(store,()=>repeats++,b.s,{op:'nickname',data:{room,nickname:' なかま '}});
  assert.equal(same.nickname,'なかま');assert.equal(repeats,0);
  console.log('unchanged nickname notifications',repeats);
  assert.equal((await social(b,'nickname',{room:child,nickname:'不可'})).error,'invalid');
  const profile={displayName:'仲間',status:'idle',customStatus:'休憩中'};
  assert.equal((await social(a,'profile',{version:0,profile})).version,1);
  assert.equal((await social(phone,'profile',{version:0,profile})).error,'changed');
  assert.equal((await social(a,'profile',{version:1,profile:{...profile,id:'fake'}})).error,'invalid');
  assert.equal((await dispatch(store,()=>{},phone.s,{op:'list',social:true})).profiles[a.s.uid].value.displayName,'仲間');
  assert.equal((await dispatch(store,()=>{},phone.s,{op:'list',social:true,versions:{[a.s.uid]:1}})).profiles[a.s.uid].value,null);
  assert.ok((await social(a,'mute',{room,server:true,on:true})).ok);
  const synced=await dispatch(store,()=>{},phone.s,{op:'list',social:true});
  assert.equal(synced.profiles[a.s.uid].value.customStatus,'休憩中');
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC';
  const drafts=[0,1].map(i=>({displayName:'仲間'+i,bio:'更新'+i,customStatus:'状態'+i,pronouns:'呼称'+i,
   avatarColor:'#123456',bannerColor:'#789abc',profileThemeColors:['#123456','#789abc'],
   avatarDecoration:i?'frost':'gold',avatarUrl:image,bannerUrl:image}));
  const versions=await Promise.all([a,phone].map((actor,i)=>social(actor,'profile',{version:1,profile:drafts[i]})));
  const winner=versions.findIndex(r=>r.version===2);
  assert.ok(winner>=0);
  assert.equal(versions[1-winner].error,'changed');
  const savedProfile=(await dispatch(store,()=>{},phone.s,{op:'list',social:true})).profiles[a.s.uid].value;
  assert.deepEqual(savedProfile,drafts[winner]);
  assert.deepEqual(synced.muted,['server:'+room]);
  assert.ok((await social(phone,'mute',{room,server:true,on:false})).ok);
  console.log('custom status and server mute synced');
  assert.ok((await social(a,'mute',{room:child,on:true})).ok);
  assert.deepEqual((await dispatch(store,()=>{},phone.s,{op:'list',social:true})).muted,[child]);
  await social(phone,'mute',{room:child,on:false});
  const old=await history(b);
  assert.equal(old.page.length,0);assert.equal(old.roster.length,4);
  const stale=await sealPost(child,old.epoch,old.roster,b.keys,b.sign,'古い送信');
  assert.equal((await sendChild(other,'スマホ')).page.length,1);
  assert.equal((await history(a)).page.length,2);
  {
   const dm='dm/'+crypto.randomUUID();
   await run('INSERT INTO rooms(id,epoch) VALUES(?,1)',dm);
   await run("INSERT INTO members VALUES(?,?,'member',1),(?,?,'member',1)",dm,a.s.uid,dm,b.s.uid);
   const post=(seq,actor)=>run("INSERT INTO events(room,seq,raw_id,actor,epoch,kind,target,wire) VALUES(?,?,?,?,1,'post','','cipher')",
    dm,seq,crypto.randomUUID(),actor.s.uid);
   const dmInbox=async actor=>(await social(actor,'inbox',{details:false})).dms.find(row=>row.room===dm);
   await post(1,b);await post(2,a);await post(3,b);
   assert.deepEqual(await dmInbox(a),{room:dm,unread:2,unreadSeq:3});
   assert.deepEqual(await dmInbox(b),{room:dm,unread:1,unreadSeq:2});
   await run('INSERT INTO dm_seen VALUES(?,?,?)',dm,a.s.uid,1);
   assert.deepEqual(await dmInbox(a),{room:dm,unread:1,unreadSeq:3});
   await run('UPDATE dm_seen SET seq=3 WHERE room=? AND uid=?',dm,a.s.uid);
   assert.equal(await dmInbox(a),undefined);
   await post(4,b);
   assert.deepEqual(await dmInbox(a),{room:dm,unread:1,unreadSeq:4});
   await run("UPDATE members SET role='out' WHERE room=? AND uid=?",dm,a.s.uid);
   assert.equal(await dmInbox(a),undefined);
   await run('DELETE FROM dm_seen WHERE room=?',dm);
   await run('DELETE FROM events WHERE room=?',dm);
   await run('DELETE FROM members WHERE room=?',dm);
   await run('DELETE FROM rooms WHERE id=?',dm);
   console.log('DM inbox unread count, latest sequence, later arrival and lost access passed');
  }
  const inboxFor=actor=>social(actor,'inbox',{details:true});
  const measure=async details=>{
   const db=store.db;
   let calls=0,batchReads=0,batchWrites=0;
   const hop=async action=>{
    calls++;
    await new Promise(resolve=>setTimeout(resolve,15));
    return action();
   };
   store.db={
    prepare:sql=>({bind:(...args)=>{
     const statement=db.prepare(sql).bind(...args);
     return {statement,all:()=>hop(()=>statement.all())};
    }}),
    batch:statements=>hop(async()=>{
     const results=await db.batch(statements.map(item=>item.statement));
     for(const result of results){batchReads+=result.meta.rows_read;batchWrites+=result.meta.rows_written}
     return results;
    })
   };
   try{
    const samples=[];
    let result;
    for(let i=0;i<7;i++){
     calls=batchReads=batchWrites=0;
     const reads=store.reads,writes=store.writes,start=performance.now();
     result=await social(a,'inbox',{details});
     samples.push(performance.now()-start);
     assert.equal(store.writes+batchWrites,writes);
     const baseline=process.env.COVO_INBOX_D1_BASELINE==='1';
     assert.equal(calls,baseline?(details?5:3):(details?3:2));
     if(i===0)console.log('inbox database transfer',JSON.stringify({details,calls,rowsRead:store.reads-reads+batchReads,rowsWritten:store.writes-writes+batchWrites,responseBytes:Buffer.byteLength(JSON.stringify(result))}));
    }
    samples.sort((left,right)=>left-right);
    console.log('inbox database median',details,Math.round(samples[3]),'ms with 15 ms per D1 call');
    return result;
   }finally{store.db=db}
  };
  const summary=await measure(false);
  assert.ok(!summary.rows);
  assert.ok(summary.channels.some(x=>x.room===child&&x.unread));
  assert.equal(summary.channels.find(x=>x.room===child).unreadSeq,2);
  assert.ok((await measure(true)).rows.length);
  await social(a,'readServer',{room,single:true});
  assert.ok((await inboxFor(phone)).channels.some(x=>x.room===child&&x.unread));
  assert.ok((await inboxFor(a)).rows.some(x=>x.room===child&&x.box));
  const marked=await social(a,'readServer',{room});
  assert.ok((await inboxFor(a)).channels.some(x=>x.room===child&&!x.unread&&x.unreadSeq===0));
  assert.ok((await inboxFor(phone)).channels.some(x=>x.room===child&&!x.unread));
  assert.ok(marked.rows.some(r=>r.room===child&&r.seq===2));
  assert.deepEqual((await social(a,'readServer',{room})).rows,[]);
  await grant(false);
  assert.ok(!(await inboxFor(b)).channels.some(x=>x.room===child));
  assert.ok(!(await inboxFor(b)).rows.some(x=>x.room===child));
  assert.ok(!(await social(b,'readServer',{room})).rows.some(r=>r.room===child));
  assert.equal((await social(b,'mute',{room:child,on:true})).error,'invalid');
  console.log('profile conflict, multi-device mute, read all and revoked channel OK');
  assert.ok((await history(other)).error);assert.ok((await history(b)).error);
  assert.ok((await api(b,'publish',{room:child,post:stale})).error);
  assert.equal((await history(a)).roster.length,2);
  await sendChild(a,'不在中');
  await grant(true);
  assert.equal((await history(b)).page.length,0);
  assert.ok((await api(b,'publish',{room:child,post:stale})).error);
  const update={id:role,title:'部員',color:'#6355ff',writable:true,position:20,hoist:true,moderate:true};
  assert.ok((await change('roleSave',update,b)).error);
  await change('roleSave',{...update,events:true,kick:true,manageServer:true,createInvites:true});
  assert.equal((await api(a,'show')).roles.find(x=>x.id===role).createInvites,1);
  assert.equal((await api(other,'show')).power.kick,1);
  const editOverview=()=>change('overview',{title:'一般',description:'変更',accent:'#556677'},other);
  assert.ok((await editOverview()).room);
  assert.ok((await inboxFor(other)).roles.some(r=>r.name==='部員'&&r.server===room));
  const oldRole=(await inboxFor(other)).roles.find(x=>x.server===room);
  assert.ok(oldRole.timeline.some(([c,start])=>c===child&&start>1));
  await change('roleSave',{...update,title:'部員変更'});
  const renamed=(await inboxFor(other)).roles.find(x=>x.server===room);
  assert.equal(renamed.name,'部員変更');
  assert.ok(renamed.timeline.some(([c,,name])=>c===child&&name==='部員変更'));
  await change('roleSave',update);
  await change('roleSave',{...update,manageRoles:true});
  const junior={title:'下位',position:1,writable:true,color:'#ffffff',hoist:false,moderate:false};
  assert.ok((await api(other,'show')).roles.some(r=>r.id===role&&r.manageRoles));
  assert.ok((await change('roleSave',{...junior,manageRoles:true},b)).error);
  assert.ok((await change('roleSave',{...junior,position:20},other)).error);
  assert.ok((await change('roleSave',{...junior,manageArt:true},other)).error);
  assert.ok((await change('roleSave',{...junior,administrator:true},other)).error);
  const adminId=(await change('roleSave',{...junior,administrator:true},a)).created;
  assert.ok(adminId);
  assert.ok((await api(a,'show')).roles.some(r=>r.id===adminId&&r.administrator));
  assert.ok((await change('roleDrop',{id:adminId},a)).room);
  await change('roleSave',{...update,manageRoles:true,writable:false});
  assert.ok((await change('roleSave',junior,other)).error);
  await change('roleSave',{...update,manageRoles:true});
  await change('roleSave',{...update,manageRoles:true,createInvites:false});
  assert.ok((await change('roleSave',{...junior,createInvites:true},b)).error);
  assert.ok((await change('roleSave',junior,b)).error);
  await change('roleSave',{...update,manageRoles:true,createInvites:true});
  const juniorId=(await change('roleSave',junior,b)).created;
  assert.ok(juniorId);
  assert.ok((await change('roleDrop',{id:juniorId},other)).room);
  await change('roleSave',{...update,manageRoles:false});
  assert.ok((await change('roleSave',junior,other)).error);
  console.log('role delegation, hierarchy and revocation OK');
  const delegatedEvent={id:crypto.randomUUID(),title:'試験',description:'',location:'',startAt:new Date().toISOString()};
  assert.ok((await api(b,'eventAdd',delegatedEvent)).room);
  assert.ok((await api(other,'eventDrop',{id:delegatedEvent.id})).room);
  assert.ok((await change('channelDrop',{id:child},b)).error);
  const publicId=(await change('channelAdd',{title:'全員'},b)).created;
  assert.ok(publicId);
  const publishPublic=async body=>{
   const v=await api(b,'history',{room:publicId});
   const post=await sealPost(publicId,v.epoch,v.roster,b.keys,b.sign,body);
   return api(b,'publish',{room:publicId,post});
  };
  await publishPublic('before receipt');
  const publicUnread=async()=> (await inboxFor(phone)).channels.find(row=>row.room===publicId)?.unreadSeq??0;
  assert.equal(await publicUnread(),1);
  // Hold the first tab's response until the other user has posted again.
  const waitReceipt=Promise.withResolvers(),returnReceipt=Promise.withResolvers();
  const delayed=social(a,'readServer',{room}).then(async result=>{
   waitReceipt.resolve(result);await returnReceipt.promise;return result;
  });
  const receiptRows=(await waitReceipt.promise).rows;
  assert.ok(receiptRows.some(row=>row.room===publicId&&row.seq===1));
  assert.ok(receiptRows.some(row=>row.room===child&&row.seq===3));
  await publishPublic('after receipt');
  returnReceipt.resolve();await delayed;
  assert.equal(await publicUnread(),2);
  await social(phone,'readServer',{room});
  assert.equal(await publicUnread(),0);
  console.log('late read-all response preserves a later post across devices');
  const secondId=(await change('channelAdd',{title:'案内',category:'会話',kind:'announcement'})).created;
  assert.ok((await change('channelArrange',{id:child,category:'会話'},b)).error);
  assert.ok((await change('channelArrange',{id:room,category:'会話'})).error);
  assert.ok((await change('channelArrange',{id:publicId,category:'会話',before:secondId},b)).room);
  const placed=(await api(a,'show')).channels.filter(c=>c.category==='会話');
  assert.deepEqual(placed.map(c=>c.id),[publicId,secondId]);
  assert.equal(placed[1].kind,'announcement');
  const lastLayout=(await api(a,'audit')).rows[0];
  assert.equal(lastLayout.action,'channelArranged');
  assert.equal(lastLayout.label,'全員');
  const staleLayout=(await api(a,'show')).rev;
  assert.ok((await change('channelArrange',{id:secondId,category:'',before:null})).room);
  assert.ok((await api(a,'channelArrange',{id:publicId,category:'',rev:staleLayout})).error);
  assert.ok((await change('channelDrop',{id:publicId},other)).room);
  assert.equal((await store.run('SELECT id FROM next_channel_order WHERE id=?',publicId)).length,0);
  assert.ok((await change('channelDrop',{id:secondId})).room);
  console.log('channel categories, order, stale writes, role boundaries and deletion passed');
  assert.ok((await api(other,'kick',{target:a.s.uid})).error);
  const managed=await history(b);
  assert.equal(managed.role,'mod');
  const pause={minutes:1,target:b.s.uid};
  assert.ok((await change('timeout',pause,b)).error);
  assert.ok((await change('timeout',{...pause,minutes:3})).error);
  await change('timeout',pause);
  assert.equal((await api(other,'show')).power.kick,0);
  assert.ok((await api(b,'eventAdd',delegatedEvent)).error);
  assert.ok((await change('channelAdd',{title:'拒否'},other)).error);
  assert.equal((await history(other)).role,'reader');
  assert.equal((await api(b,'history')).role,'reader');
  assert.ok((await sendChild(other,'timeout')).error);
  await run('UPDATE team_timeout SET until=unixepoch()-1 WHERE server=?',room);
  assert.equal((await history(b)).role,'mod');
  await change('timeout',{...pause,minutes:0});
  await change('roleSave',{...update,events:false,kick:false,manageServer:false});
  assert.equal((await api(b,'show')).power.kick,0);
  assert.ok((await editOverview()).error);
  assert.ok((await api(other,'eventAdd',delegatedEvent)).error);
  assert.ok((await api(b,'art',{room:child,epoch:managed.epoch,action:'create',items:[item]})).error);
  const icon={...item,id:'a'.repeat(32),slot:'e48',name:'test48'};
  const expression=async action=>api(b,'art',{room:child,epoch:(await history(b)).epoch,action,items:[icon],item:icon});
  assert.ok((await expression('create')).error);
  await change('roleSave',{...update,createArt:true,manageArt:false});
  assert.equal((await history(b)).rights,1);
  assert.equal((await expression('create')).items.length,1);
  assert.ok((await expression('remove')).error);
  await change('roleSave',{...update,createArt:false,manageArt:true});
  assert.equal((await history(b)).rights,2);
  assert.ok((await expression('remove')).ok);
  assert.ok((await expression('create')).error);
  await change('roleSave',{...update,createArt:false,manageArt:false});
  assert.equal((await history(b)).rights,0);
  assert.equal((await artAfter('create')).items.length,1);
  assert.equal((await api(b,'art',{room:child,epoch:managed.epoch,action:'list'})).items.length,1);
  async function artAfter(action){return api(a,'art',{epoch:(await api(a,'history')).epoch,action,items:[item]})}
  assert.equal((await api(b,'history')).role,'member');
  const saved=(await api(a,'show')).roles[0];
  assert.equal(saved.hoist,1);assert.equal(saved.position,20);
  await edit('role','reader');assert.equal((await history(b)).role,'reader');
  assert.ok((await sendChild(b,'禁止')).error);
  await edit('role','member');
  await change('roleSave',{id:role,title:'部員',color:'#6355ff',writable:false});
  assert.equal((await history(b)).role,'reader');
  await edit('ban');assert.ok((await history(b)).error);
  await edit('unban');await join();assert.ok((await history(b)).error);
  await change('channelEdit',{id:child,title:'公開',topic:'再開'});
  assert.equal((await history(b)).page.length,0);
  await run("INSERT INTO next_limits VALUES(?,'send',unixepoch()+60)",a.s.uid);
  await assert.rejects(()=>sendChild(a,'制限中'),/feature restricted/);
  await run("DELETE FROM next_limits WHERE uid=?",a.s.uid);
  const post=(await sendChild(a,'添付')).page.at(-1);
  const id=post.id;
  const data=new Uint8Array(100).buffer;
  await run("INSERT INTO next_limits VALUES(?,'attachment',unixepoch()+60)",a.s.uid);
  await assert.rejects(()=>media.put(a.s,child,id,0,0,data),/feature restricted/);
  await run("DELETE FROM next_limits WHERE uid=?",a.s.uid);
  await media.put(a.s,child,id,0,0,data);
  assert.equal((await media.get(a.s,child,id,0,0)).byteLength,100);
  await media.put(a.s,child,id,0,1,data);
  assert.equal((await run("SELECT seq FROM channel_seen WHERE room=? AND device=?",child,a.s.device))[0].seq,3);
  await run("INSERT INTO channel_likes VALUES(?,1,'user0',1,2)",child);
  await run("INSERT INTO channel_relay VALUES(?,1,'test','device','relay',1)",child);
  await run("INSERT INTO channel_packages VALUES(?,'device','id','pack',1,1)",child);
  await run("INSERT INTO channel_leaders VALUES(?,1,'device',1)",child);
  await run("UPDATE channel_posts SET pinned=1 WHERE room=? AND id=?",child,id);
  assert.ok((await change('channelDrop',{id:child},b)).error);
  assert.equal((await media.get(a.s,child,id,0,1)).byteLength,100);
  const previous=store.db;
  const batch=previous.batch.bind(previous);
  store.db={prepare:previous.prepare.bind(previous),batch:async ops=>{
   const rows=await batch(ops);
   console.log('delete batch reads/writes',...['rows_read','rows_written'].map(key=>rows.reduce((n,r)=>n+r.meta[key],0)));
   return rows;
  }};
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  pauseUpload=()=>{entered.resolve();return release.promise};
  const inFlight=media.put(a.s,child,id,1,0,data);
  await Promise.race([entered.promise,inFlight.then(()=>assert.fail('upload did not pause'))]);
  assert.ok((await change('channelDrop',{id:child},phone)).room);
  release.resolve();
  await assert.rejects(inFlight,/offline|denied/);
  pauseUpload=undefined;
  store.db=previous;
  assert.equal((await api(a,'art',{epoch:(await api(a,'history')).epoch,action:'list'})).items.length,1);
  await assert.rejects(media.get(a.s,child,id,0,0),/denied/);
  await assert.rejects(media.sweep(),/offline/);
  assert.equal(objects.size,3);fault=false;
  assert.equal(await media.sweep(),3);assert.equal(await media.sweep(),0);assert.equal(objects.size,0);
  for(const table of ['channel_posts','channel_parts','channel_seen','channel_likes','channel_versions','channel_relay','channel_packages','channel_leaders','members','server_art','guilds','servers','rooms','team_channels']){
   assert.equal((await run('SELECT 1 FROM '+table+' WHERE '+(['guilds','servers','rooms','team_channels'].includes(table)?'id':'room')+'=?',child)).length,0,table);
  }
  assert.ok((await history(a)).error);assert.ok((await history(b)).error);
  const orphan=(await change('channelAdd',{title:'旧削除'})).created;
  await sendChildLegacy();
  async function sendChildLegacy(){
   const v=await api(a,'history',{room:orphan});
   const post=await sealPost(orphan,v.epoch,v.roster,a.keys,a.sign,'旧データ');
   assert.ok((await api(a,'publish',{room:orphan,post})).page.length);
  }
  await run("UPDATE members SET role='out' WHERE room=?",orphan);
  await run("UPDATE servers SET closed=1 WHERE id=?",orphan);
  await run("DELETE FROM team_channels WHERE id=?",orphan);
  const migration=readFileSync(new URL('../../full-app/purge-closed.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'');
  for(let i=0;i<2;i++)await store.db.batch(migration.split(';').filter(x=>x.trim()).map(sql=>store.db.prepare(sql)));
  assert.equal((await run('SELECT 1 FROM channel_posts WHERE room=?',orphan)).length,0);
  assert.ok((await api(a,'history')).page.length);
  const priorRev=(await api(a,'show')).rev;
  assert.ok((await change('roleDrop',{id:role})).room);
  assert.ok((await api(phone,'grant',{rev:priorRev,target:'user1',id:role,on:true})).error);
  assert.equal((await run('SELECT 1 FROM team_grants WHERE server=? AND role=?',room,role)).length,0);
  assert.equal((await api(a,'index')).rows.length,1);
  const event={id:crypto.randomUUID(),title:'日曜',location:'',description:'例',startAt:new Date().toISOString()};
  assert.ok((await api(b,'eventAdd',event)).error);
  await api(a,'eventAdd',event);
  for(const user of [b,other])assert.ok(!(await api(user,'answer',{id:event.id,on:true})).error);
  assert.equal((await api(a,'show')).events[0].rsvpIds.length,2);
  await api(a,'eventDrop',{id:event.id});assert.equal((await api(a,'show')).events.length,0);
  assert.ok((await api(other,'answer',{id:event.id,on:true})).error);
  await api(a,'eventAdd',event);
  const extra=(await change('channelAdd',{title:'添付検証'})).created;
  const v=await api(a,'history',{room:extra});
  const file=await sealPost(extra,v.epoch,v.roster,a.keys,a.sign,'添付');
  await api(a,'publish',{room:extra,post:file});
  await media.put(a.s,extra,file.id,0,0,data);
  // Pagination metadata fixture only. Real sealed content is exercised above and in the browser.
  await run(`WITH RECURSIVE series(n) AS (VALUES(2) UNION ALL SELECT n+1 FROM series WHERE n<83)
    INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted)
    SELECT room,n,'batch-'||n,epoch,device,body,boxes,sig,posted FROM channel_posts,series WHERE room=? AND seq=1`,extra);
  const firstPage=await inboxFor(b);
  assert.equal(firstPage.rows.length,80);
  const nextPage=()=>social(other,'inbox',{details:true,before:firstPage.before});
  const older=await nextPage();
  assert.equal(new Set([...firstPage.rows,...older.rows].filter(x=>x.room===extra).map(x=>x.id)).size,83);
  const hide=()=>social(b,'visibility',{room:extra,id:file.id,on:true});
  await hide();await hide();
  assert.ok(!(await nextPage()).rows.some(x=>x.id===file.id));
  assert.equal((await run("SELECT * FROM next_hidden WHERE room=?",extra)).length,1);
  await run("UPDATE channel_posts SET posted=posted-86400*120 WHERE room=?",extra);
  const current=(await api(a,'show')).rev;
  assert.ok((await api(b,'destroy',{rev:current})).error);
  assert.ok((await api(a,'destroy',{rev:current-1})).error);
  assert.equal((await api(a,'destroy',{rev:current})).removed.length,2);
  assert.ok((await api(phone,'show')).error);
  assert.ok(!(await nextPage()).rows.some(x=>x.room===extra));
  await hide();
  assert.equal((await run('SELECT * FROM next_hidden WHERE room=?',extra)).length,0);
  assert.ok((await api(a,'publish',{room:extra,post:file})).error);
  console.log('83 tied timestamps, hidden sync, stale cursor and replay after deletion OK');
  await assert.rejects(media.get(a.s,extra,file.id,0,0),/denied/);
  await media.sweep();assert.equal(objects.size,0);
  for(const table of ['guild_events','guild_answers','guild_invites','channel_posts','channel_parts','channel_seen','channel_likes','channel_versions','channel_relay','channel_packages','channel_leaders','members','server_art','next_alias','next_mutes','team_timeout','team_roles','team_detail','team_grants','team_art','guild_power','guilds','servers','rooms','team_channels']){
   const col=['guilds','servers','rooms'].includes(table)?'id':table.startsWith('team_')||table==='guild_power'?'server':'room';
   assert.equal((await run('SELECT 1 FROM '+table+' WHERE '+col+' IN (?,?,?)',room,extra,'server:'+room)).length,0,table);
  }
  console.log('events, duplicate RSVP, stale delete, server and child removal OK');
  console.log('team OK: encrypted channel, 4 devices, regrant, stale send, read-only, ban, rejoin and removal');
  return;
 }
 assert.equal((await api(b,'history')).page.length,0);
 assert.equal((await send(a,initial)).error,'changed');
 const view=await api(a,'history');
 assert.equal((await api(b,'art',{action:'create',epoch:view.epoch,items:[item]})).error,'membership');
 assert.equal((await art('list')).error,'membership');
 const post=await a.seal(view,'after join');
 await Promise.all([send(a,post),send(a,post)]);
 const row=(await api(other,'history')).page[0];
 assert.equal(await other.open(row),'after join');
 await assert.rejects(b.open(row));
 await assert.rejects(other.open({...row,id:crypto.randomUUID()}));
 assert.equal((await api(a,'history')).page.length,2);
 assert.ok((await control(b,'pin',post.id,view)).error);
 assert.ok((await control(b,'remove',post.id,view)).error);
 const pending=await b.seal(view,'stale');
 await edit('role','reader');
 assert.ok((await send(b,pending)).error);
 const ro=await api(b,'history');
 assert.ok((await send(b,await b.seal(ro,'reader'))).error);
 await edit('ban');
 assert.ok((await api(b,'history')).error);
 assert.ok((await api(other,'history')).error);
 assert.ok((await send(a,await a.seal(ro,'old'))).error);
 await edit('unban');await join();
 assert.equal((await api(b,'history',{since:ro.since,after:1})).page.length,0);
 const recent=await api(a,'history');
 for(let i=0;i<32;i++){
  const sent=await a.seal(recent,'page '+i);
  const response=await api(a,'publish',{post:sent,since:recent.since,epoch:recent.epoch,after:recent.last+i});
  assert.equal(response.page.length,1);
 }
 const tail=await api(b,'history');
 assert.equal(tail.more,true);assert.equal(tail.page.length,30);
 const older=await api(b,'history',{since:tail.since,before:tail.first,epoch:tail.epoch});
 assert.equal(older.page.length,2);assert.equal(older.more,false);
 assert.equal(await b.open(older.page[0]),'page 0');
 const behind=await api(b,'history',{since:tail.since,after:3,epoch:tail.epoch});
 assert.equal(behind.more,false);
 const next=await api(b,'history',{since:tail.since,after:behind.last,epoch:tail.epoch});
 assert.equal(new Set([...behind.page,...next.page].map(e=>e.id)).size,31);
 assert.equal(await b.open(behind.page.at(-1)),'page 31');
 const history={since:tail.since,epoch:tail.epoch,before:tail.last+1};
 for(const mode of ['normal','scan','around']){
  const reads=store.reads,started=performance.now();
  const pages=[];
  let cursor=history.before;
  do{
   const page=await api(b,'history',{...history,before:cursor,scan:mode==='scan',around:mode==='around'?older.page[0].id:undefined});
   pages.push(page);
   cursor=page.first;
   if(!page.more)break;
  }while(pages.length<3);
  console.log('history',mode,pages.length,store.reads-reads,Buffer.byteLength(JSON.stringify(pages)),Math.round(performance.now()-started));
  assert.equal(await b.open(pages.at(-1).page[0]),'page 0');
  if(mode==='around')assert.equal(pages[0].contextEnd,older.first+16);
  else assert.equal(pages.length,mode==='scan'?1:2);
 }
 assert.deepEqual((await api(b,'history',{...history,around:crypto.randomUUID()})).page,[]);
 assert.equal((await api(b,'history',{...history,floor:tail.last-3,scan:true})).page.length,4);
 const forward=await api(b,'history',{...history,forward:true,floor:older.first});
 assert.equal(forward.more,true);
 assert.equal(await b.open(forward.page[0]),'page 0');
 assert.equal(await b.open(forward.page.at(-1)),'page 29');
 const plainScan=await api(a,'history',{...history,since:recent.since,scan:true});
 const compactScan=await api(a,'history',{...history,since:recent.since,scan:true,compactKeys:true});
 assert.ok(plainScan.page.length>=32);
 assert.deepEqual(compactScan.page.map(row=>({...row,pub:compactScan.scanKeys[row.device]})),plainScan.page);
 const bytes=value=>Buffer.byteLength(JSON.stringify(value));
 assert.ok(bytes(compactScan)<bytes(plainScan));
 console.log('scan response bytes',bytes(plainScan),bytes(compactScan),'rows',compactScan.page.length);
 {
  const subtle=crypto.subtle;
  const importKey=subtle.importKey, decrypt=subtle.decrypt;
  let imports=0,decryptions=0;
  subtle.importKey=function(...args){if(args[0]==='spki')imports++;return importKey.apply(this,args)};
  subtle.decrypt=function(...args){decryptions++;return decrypt.apply(this,args)};
  try{
   const pages=[];
   for(const cached of [false,true]){
    imports=decryptions=0;
    const keys=cached?postKeyCache():undefined;
    const start=performance.now();
    const text=[];
    const width=cached?8:plainScan.page.length;
    for(let offset=0;offset<plainScan.page.length;offset+=width){
     text.push(...await Promise.all(plainScan.page.slice(offset,offset+width).map(row=>openPost(room,row,a.keys,a.agreement,keys))));
    }
    console.log('search decode',cached,{imports,decryptions,ms:Math.round(performance.now()-start)});
    pages.push({text,imports,decryptions});
   }
   assert.deepEqual(pages[0].text,pages[1].text);
   assert.equal(pages[0].decryptions,pages[1].decryptions);
   assert.ok(pages[0].imports>pages[1].imports);
  }finally{subtle.importKey=importKey;subtle.decrypt=decrypt}
 }
 const {coverHistory}=await import('../channel-ui.mjs');
 const gaps=coverHistory([[0,900]],120,150);
 assert.deepEqual(gaps,[[150,900],[0,120]]);
 assert.deepEqual(coverHistory(gaps,150,180),[[180,900],[0,120]]);
 assert.deepEqual(coverHistory(gaps,110,160),[[160,900],[0,110]]);
 assert.deepEqual(coverHistory(gaps,0,900),[]);
 // Exercise the actual room queue and decryption against SQLite with a
 // deliberately short initial window, then reuse the missing range for search.
 {
  const {channelUI}=await import('../channel-ui.mjs');
  const node=()=>({style:{},dataset:{},isConnected:true,setAttribute(){},replaceChildren(){},append(){}});
  const chat=node(),requests=[];
  let model;
  chat.parentElement={closest(){},renderThread(_,view){model=view}};
  const previous=[globalThis.document,globalThis.IntersectionObserver];
  globalThis.document={hidden:true,createElement:node};
  globalThis.IntersectionObserver=class{disconnect(){}};
  try{
   const ui=channelUI({chat,keys:b.keys,agreement:b.agreement,leave(){},live:()=>true,run:fn=>fn(),
    call:async(_,p)=>{requests.push(p);return {...await api(b,'history',p),role:'reader'}}});
   const page=tail.page.slice(-2);
   await ui.load(room,{initialHistory:{...tail,page,first:page[0].seq,role:'reader'}});
   assert.equal(model.rows.length,2);
   const id=older.page[0].id;
   assert.equal(await model.history.seek(id),true);
   assert.equal(model.rows[0].body,'page 0');
   assert.equal(await model.history.seek(id),true);
   assert.equal(requests.length,1);
   assert.equal(ui.historyRequest(room).after,tail.last);
   const {scan}=model.history;
   const cancelled=new AbortController();
   cancelled.abort();
   assert.equal(await scan(cancelled.signal),true);
   assert.equal(requests.length,1);
   assert.equal(await scan(),true);
   assert.equal(await scan(),true);
   assert.equal(requests.length,2);
   assert.equal(requests.at(-1).compactKeys,true);
   assert.equal(requests.at(-1).cursors,'page');
   assert.equal(model.history,undefined);
   assert.deepEqual(model.rows.map(r=>r.body),Array.from({length:32},(_,i)=>'page '+i));
   ui.close();
  }finally{[globalThis.document,globalThis.IntersectionObserver]=previous}
 }
 console.log('channel paging passed');
 // A missed push followed by an empty delta must update rows already rendered.
 {
  const initialWindow=await api(a,'history');
  const last=initialWindow.page.at(-1);
  const cachedPosts=[last.id];
  const cachedSeq=initialWindow.page.map(row=>row.seq);
  const compact=await api(a,'history',{cachedSeq});
  assert.deepEqual(compact.page,initialWindow.page.map(({body,box,...row})=>({...row,reuse:true})));
  const size=x=>Buffer.byteLength(JSON.stringify(x));
  console.log('Revisited history bytes including cache hints',size(initialWindow),size(compact)+size({cachedSeq}));
  assert(size(compact)+size({cachedSeq})<size(initialWindow));
  const partial=await api(a,'history',{overview:true,cachedPosts});
  const reused=partial.page.at(-1);
  assert.equal(reused.reuse,true);
  assert.equal(reused.box,undefined);
  assert.equal(reused.body,undefined);
  assert.equal(reused.sig,last.sig);
  assert.deepEqual(partial.page.slice(0,-1),initialWindow.page.slice(0,-1));
  const full=await api(a,'history',{overview:true,cachedPosts:Array(31).fill(last.id)});
  assert.deepEqual(full.page,initialWindow.page);
  const notices=[];
  await dispatch(store,(...args)=>notices.push(args),b.s,{op:'channel',cmd:'history',room,epoch:tail.epoch,since:tail.since,after:last.seq,seen:last.seq});
  const refreshed=await api(a,'history',{since:initialWindow.since,epoch:tail.epoch,after:last.seq});
  assert.equal(refreshed.page.length,0);
  const read=refreshed.cursors.find(c=>c.uid===b.s.uid);
  assert.equal(read.seq,last.seq);
  const pinResult=await control(a,'pin',last.id,initialWindow);
  assert.equal(pinResult.reset,true);
  assert.deepEqual(pinResult.page.at(-1).readers,[read.name]);
  assert.equal(notices[0]?.[3]?.change.seen,last.seq);
  const unpin=await control(a,'pin',last.id,pinResult,false);
  assert.deepEqual(unpin.page.at(-1).readers,[read.name]);
  const {applyReceipt}=await import('../channel-ui.mjs');
  const row={seq:last.seq,epoch:last.epoch,actor:last.uid,read:new Set(last.readers)};
  assert.equal(row.read.size,0);
  applyReceipt([row],{snapshot:true,actor:read.name,actorUid:read.uid,seen:read.seq},read.epoch);
  assert.deepEqual([...row.read],[read.name]);
  const {channelUI}=await import('../channel-ui.mjs');
  const node=()=>({style:{},dataset:{},isConnected:true,setAttribute(){},replaceChildren(){},append(){},querySelectorAll(){return []}});
  const chat=node();
  let model;
  chat.parentElement={closest(){},renderThread(_,view){model=view}};
  const previous=[globalThis.document,globalThis.IntersectionObserver];
  globalThis.document={hidden:true,createElement:node};
  globalThis.IntersectionObserver=class{disconnect(){}};
  try{
   for(const missed of [false,true]){
    const ui=channelUI({chat,keys:a.keys,agreement:a.agreement,leave(){},live:()=>true,run:fn=>fn(),call:()=>assert.fail('unexpected network request')});
    await ui.load(room,{initialHistory:{...initialWindow,more:false,role:'reader'}});
    assert.deepEqual(model.rows.at(-1).read,[]);
    if(missed)await ui.load(room,{initialHistory:{...refreshed,role:'reader'}});
    else await ui.push({...notices[0][3],epoch:tail.epoch});
    assert.deepEqual(model.rows.at(-1).read,[read.name]);
    await ui.load(room,{initialHistory:{...unpin,role:'reader'}});
    assert.deepEqual(model.rows.at(-1).read,[read.name]);
    ui.close();
   }
   // Hide after the observation, before the delayed ack. Returning to a
   // visible tab retries once unless a sibling already confirmed the read.
   document.hasFocus=()=>true;
   for(const sibling of [false,true]){
    let observe;
    globalThis.IntersectionObserver=class{constructor(fn){observe=fn} disconnect(){}};
    const calls=[];
    const ui=channelUI({chat,keys:b.keys,agreement:b.agreement,leave(){},live:()=>true,run:fn=>fn(),
     call:async(_,p)=>{calls.push(p.seen);return {ok:true}}});
    document.hidden=true;
    await ui.load(room,{initialHistory:{...tail,role:'reader',cursors:[],more:false}});
    const saved=globalThis.setTimeout;
    const jobs=[];
    try{
     globalThis.setTimeout=fn=>{jobs.push(fn);return fn};
     const observed=[{isIntersecting:true,intersectionRatio:1,target:{isConnected:true,dataset:{seq:last.seq}}}];
     observe(observed);
     assert.equal(jobs.length,0);
     document.hidden=false;
     observe(observed);
     document.hidden=true;
     jobs.shift()();
     assert.deepEqual(calls,[]);
     if(sibling)ui.confirmSibling({...notices[0][3],epoch:tail.epoch});
     document.hidden=false;
     ui.resumeReceipts();ui.resumeReceipts();
     assert.equal(jobs.length,sibling?0:1);
     jobs.shift()?.();
     assert.deepEqual(calls,sibling?[]:[last.seq]);
    }finally{globalThis.setTimeout=saved;ui.close()}
   }
   for(const mode of ['baseline','current','other epoch']){
    let observe,defer=false;
    const queue=[],calls=[],timers=[];
    globalThis.IntersectionObserver=class{constructor(fn){observe=fn} disconnect(){}};
    const ui=channelUI({chat,keys:b.keys,agreement:b.agreement,leave(){},live:()=>true,
     run:fn=>defer?queue.push(fn):fn(),call:async(_,p)=>{calls.push(p.seen);return {ok:true}}});
    document.hidden=true;
    await ui.load(room,{initialHistory:{...tail,role:'reader',cursors:[],more:false}});
    const setTimer=globalThis.setTimeout;
    try{
     globalThis.setTimeout=fn=>{timers.push(fn);return fn};
     document.hidden=false;defer=true;
     observe([{isIntersecting:true,intersectionRatio:1,target:{isConnected:true,dataset:{seq:last.seq}}}]);
     timers.shift()();
     assert.equal(queue.length,1);
     const packet={...notices[0][3],epoch:tail.epoch};
     if(mode!=='baseline')ui.confirmSibling(mode==='current'?packet:{...packet,change:{...packet.change,epoch:tail.epoch-1}});
     await queue.shift()();
     assert.equal(calls.length,mode==='current'?0:1);
     console.log('queued sibling send',mode,calls.length);
    }finally{globalThis.setTimeout=setTimer;ui.close()}
   }
   console.log('Background receipt retry and sibling deduplication passed');
  }finally{[globalThis.document,globalThis.IntersectionObserver]=previous}
 }
 const before=await api(a,'history');
 const replacement=await make('user0',a);
 await registerChannelKey(store,replacement.s);
 assert.ok((await api(phone,'history')).error);
 await assert.rejects(registerChannelKey(store,phone.s));
 assert.ok((await send(a,await a.seal(before,'wrong'))).error);
 const newView=await api(a,'history');
 assert.ok(!newView.roster.some(x=>x.device===phone.s.device));
 assert.equal((await api(replacement,'history')).page.length,0);
 const oldPost=before.page.findLast(row=>row.uid===a.s.uid);
 assert.ok(oldPost&&oldPost.epoch<newView.epoch);
 assert.ok((await dispatch(store,()=>{},a.s,{op:'linkCard'})).ok);
 await assert.rejects(async()=>dispatch(store,()=>{},{...a.s,parent:'not-registered'},{op:'linkCard'}));
 const oldProof=newView.page.find(row=>row.epoch===oldPost.epoch&&row.readableBy);
 assert.ok(oldProof);
 const eligible=new Set(oldProof.readableBy.map(i=>newView.roster[i].device));
 assert.ok(eligible.has(b.s.device));
 assert.ok(!eligible.has(replacement.s.device));
 const newPost=await a.seal(newView,'read after a device change');
 const published=await send(a,newPost);
 const readThrough=published.page.find(row=>row.id===newPost.id).seq;
 const packets=[];
 assert.ok((await dispatch(store,(...args)=>packets.push(args[3]),b.s,{op:'channel',cmd:'seen',room,epoch:newView.epoch,seen:readThrough})).ok);
 const across=await api(a,'history',{epoch:newView.epoch,since:newView.since,after:readThrough,revision:newView.revision,emptyDelta:true,cross:true});
 assert.ok(across.cursors.some(c=>c.readerDevice===b.s.device&&c.seq===readThrough));
 {
  const {channelUI}=await import('../channel-ui.mjs');
  const node=()=>({style:{},dataset:{},isConnected:true,setAttribute(){},replaceChildren(){},append(){},querySelectorAll(){return []}});
  const chat=node();
  let model;
  chat.parentElement={closest(){},renderThread(_,view){model=view}};
  const previous=[globalThis.document,globalThis.IntersectionObserver];
  globalThis.document={hidden:true,createElement:node};
  globalThis.IntersectionObserver=class{disconnect(){}};
  try{
   const initial=await api(a,'history');
   for(const replay of [false,true]){
    const ui=channelUI({chat,keys:a.keys,agreement:a.agreement,leave(){},live:()=>true,run:fn=>fn(),call:()=>assert.fail('unexpected receipt request')});
    await ui.load(room,{initialHistory:{...initial,more:false,role:'reader',cursors:[],page:initial.page.map(r=>({...r,readers:['existing']}))}});
    const counts=()=>[oldPost,newPost].map(post=>model.rows.find(row=>row.id===post.id).read.length);
    assert.deepEqual(counts(),[1,1]);
    if(replay)await ui.load(room,{initialHistory:{...across,role:'reader'}});
    else await ui.push({...packets[0],epoch:newView.epoch});
    assert.deepEqual(counts(),[2,2]);
    ui.close();
   }
  }finally{[globalThis.document,globalThis.IntersectionObserver]=previous}
  console.log('two readers on both sides of a device change via push and reconnect passed');
 }
 const oldPage=await api(a,'history',{epoch:newView.epoch,since:newView.since,before:oldPost.seq+1});
 const oldRow=oldPage.page.find(row=>row.id===oldPost.id);
 {
  // Measure two consecutive history pages with persisted read positions
  // after a device change. Compare the full rows, including reader proof.
  const samples=[];
  for(const compact of [false,true]){
   const startReads=store.reads;
   let before=readThrough+1, responseBytes=0, requestBytes=0;
   const pages=[];
   for(let step=0;step<2;step++){
    const fields={epoch:newView.epoch,since:newView.since,revision:newView.revision,before,
     ...(compact?{cursors:'page',compactKeys:true}:{cursors:false})};
    const result=await api(a,'history',fields);
    assert.equal(result.reset,false);
    if(compact)assert.equal(result.cursors,undefined);
    else assert.ok(result.cursors.length>0);
    before=result.first;
    requestBytes+=bytes(fields);
    responseBytes+=bytes(result);
    pages.push(result.page.map(row=>result.scanKeys?{...row,pub:result.scanKeys[row.device]}:row));
   }
   samples.push({reads:store.reads-startReads,requestBytes,responseBytes,pages});
  }
  assert.deepEqual(samples[1].pages,samples[0].pages);
  assert.ok(samples[1].responseBytes<samples[0].responseBytes);
  assert.ok(samples[1].reads<=samples[0].reads);
  console.log('two older pages',samples.map(({pages,...metrics})=>metrics));
  const resetPage=await api(a,'history',{epoch:newView.epoch,since:newView.since,revision:newView.revision+1,before:oldPost.seq+1,cursors:'page',compactKeys:true});
  assert.equal(resetPage.reset,true);
  assert.ok(resetPage.cursors.some(cursor=>cursor.uid===b.s.uid&&cursor.seq===readThrough));
  assert.deepEqual(resetPage.page.find(row=>row.id===oldPost.id).readers,oldRow.readers);
 }
 assert.deepEqual(oldRow.readers,[before.roster.find(item=>item.uid===b.s.uid)?.name??'user1']);
 assert.ok(!Object.hasOwn(oldRow,'receiptBoxes'));
 for(const mode of [{around:oldPost.id},{scan:true},{around:oldPost.id,cursors:'page',compactKeys:true},{scan:true,cursors:'page',compactKeys:true}]){
  const query={epoch:newView.epoch,since:newView.since,before:readThrough,...mode};
  const found=await api(a,'history',query);
  assert.deepEqual(found.page.find(row=>row.id===oldPost.id)?.readers,oldRow.readers);
  assert.ok(found.page.every(row=>!Object.hasOwn(row,'receiptBoxes')));
  const hidden=await api(replacement,'history',query);
  assert.deepEqual(hidden.page,[]);
  assert.equal(hidden.contextEnd,undefined);
 }
 assert.deepEqual((await api(a,'activity',{epoch:newView.epoch,seq:oldPost.seq})).seen,oldRow.readers);
 const extraPost=await a.seal(newView,'retract this');
 const sentExtra=await send(a,extraPost);
 const removed=await control(a,'remove',extraPost.id,sentExtra);
 assert.equal(removed.reset,true);
 assert.deepEqual(removed.page.find(row=>row.id===newPost.id).readers,oldRow.readers);
 assert.deepEqual(removed.page.find(row=>row.id===oldPost.id).readers,oldRow.readers);
 const reopened=await api(a,'show',{history:{room,cursors:true}});
 assert.deepEqual(reopened.history.page.find(row=>row.id===oldPost.id).readers,oldRow.readers);
 console.log('Receipts survive pin, unpin, retract, empty delta and server restore');
 console.log('Older history keeps confirmed reads after a device change across posting epochs');
 await send(b,await b.seal(newView,'new phone'));
 assert.equal(await replacement.open((await api(replacement,'history')).page.at(-1)),'new phone');
 await run('UPDATE devices SET revoked=1 WHERE id=?',b.s.device);
 await assert.rejects(api(b,'history'),/denied/);
 await assert.rejects(api(other,'history'),/denied/);
 assert.ok((await send(a,await a.seal(newView,'revoked'))).error);
 await run("DELETE FROM members WHERE room=? AND uid='user1'",room);
 for(let i=2;i<30;i++)await run("INSERT INTO members VALUES(?,?,'member',1)",room,'user'+i);
 const last=await make('end'),extra=await make('end',last);
 await run("INSERT INTO users(uid) VALUES('end')");
 await run("INSERT INTO devices(id,uid,pub) VALUES(?,'end',?)",last.s.device,last.s.pub);
 await run("INSERT INTO handles VALUES('end','end',?)",last.s.device);
 await run("INSERT INTO members VALUES(?,'end','member',1)",room);
 await registerChannelKey(store,last.s);await registerChannelKey(store,extra.s);
 // Keep the same real device identities across both reconnect bursts.
 for(let index=0;index<8;index++){
  const overview=await api(a,'show');
  const role=await api(a,'roleSave',{rev:overview.rev,title:'Reconnect '+index,color:'#6355ff',writable:true});
  assert.ok(role.created);
 }
 const beforeBurst=await api(a,'history');
 for(let index=0;index<4;index++)assert.ok(!(await send(a,await a.seal(beforeBurst,'reconnect '+index))).error);
 const full=await api(a,'history');assert.equal(full.roster.length,60);
 {
  const byDevice=new Map([...users,replacement,last,extra].map(peer=>[peer.s.device,peer]));
  const peers=full.roster.map(({device})=>byDevice.get(device));
  assert.ok(peers.every(Boolean));
  const known=await api(a,'show');
  const metrics=[];
  const results=[];
  for(const reduced of [false,true]){
   for(const withHistory of [false,true]){
    store.reset();
    const request={...(reduced?{rolesRevision:known.rev}:{}),
     ...(withHistory?{history:{room,after:beforeBurst.last,epoch:full.epoch,revision:full.revision,since:1,cursors:true,compactKeys:reduced}}:{})};
    const views=await Promise.all(peers.map(peer=>api(peer,'show',request)));
    metrics.push({requests:views.length,withHistory,reduced,reads:store.reads,writes:store.writes,bytes:bytes(views)});
    if(withHistory)results.push(views);
    assert.ok(views.every(view=>view.rolesUnchanged===true ? reduced : !reduced&&view.roles.length===8));
   }
  }
  const [oldViews,newViews]=results;
  for(let index=0;index<peers.length;index++){
   const {rolesUnchanged,history,...overview}=newViews[index];
   const {scanKeys,...page}=history;
   if(scanKeys)page.page=page.page.map(row=>({...row,pub:scanKeys[row.device]}));
   assert.deepEqual({...overview,roles:known.roles,history:{scanKeys:undefined,...page}},oldViews[index]);
   assert.equal(history.page.length,4);
  }
  assert.equal(new Set(newViews.map(view=>view.history.page[0].box)).size,60);
  assert.ok(metrics[3].reads<metrics[1].reads);
  assert.ok(metrics[3].bytes<metrics[1].bytes);
  console.log('reconnect overview and delta',JSON.stringify(metrics));
  // Repeat with all devices caught up, then verify a receipt-only change
  // on the same cursor and confirm an epoch mismatch still resets history.
  const caughtUp={room,after:full.last,epoch:full.epoch,revision:full.revision,since:1,cursors:true};
  assert.ok((await dispatch(store,()=>{},extra.s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen:full.last})).ok);
  const emptyMetrics=[],emptyViews=[];
  const readBatch=store.readBatch,runStatement=store.run;
  let statements=0;
  store.run=function(...args){statements++;return runStatement.apply(this,args)};
  store.readBatch=function(queries){statements+=queries.length;return readBatch.call(this,queries)};
  try{
   for(const emptyDelta of [false,true]){
    store.reset();
    statements=0;
    const start=performance.now();
    const views=await Promise.all(peers.map(peer=>api(peer,'history',{...caughtUp,emptyDelta})));
    assert.ok(views.every(view=>view.page.length===0&&view.cursors.some(cursor=>cursor.uid===extra.s.uid&&cursor.seq===full.last)));
    emptyViews.push(views);
    emptyMetrics.push({requests:views.length,statements,reads:store.reads,writes:store.writes,bytes:bytes(views),ms:Math.round(performance.now()-start)});
   }
  }finally{store.readBatch=readBatch;store.run=runStatement}
  assert.deepEqual(emptyViews[0],emptyViews[1]);
  assert.equal(emptyMetrics[0].statements-emptyMetrics[1].statements,240);
  console.log('empty reconnect',JSON.stringify(emptyMetrics));
  assert.ok((await api(phone,'history',{...caughtUp,emptyDelta:true})).error);
  const fresh=await api(a,'history',{...caughtUp,epoch:full.epoch-1,emptyDelta:true});
  assert.equal(fresh.reset,true);
  assert.ok(fresh.page.length>0);
  const populated=await api(a,'history',{...caughtUp,after:beforeBurst.last,emptyDelta:true});
  assert.equal(populated.page.length,4);
  assert.ok(populated.cursors.some(cursor=>cursor.uid===extra.s.uid));
  const withReceipt=await api(a,'history',{...caughtUp,emptyDelta:true,receiptVersion:null,seen:full.last});
  assert.ok(withReceipt.cursors.some(cursor=>cursor.uid===a.s.uid&&cursor.seq===full.last));
  assert.ok(Number.isSafeInteger(withReceipt.receiptVersion));
  // A reauthorization can catch new posts before a trailing hint runs.
  // The trailing fetch can reuse the snapshot from that populated history.
  const sessions=await Promise.all(peers.map(peer=>api(peer,'history',{...caughtUp,after:beforeBurst.last,emptyDelta:true,receiptVersion:null})));
  assert.ok(sessions.every(view=>view.page.length===4&&view.cursors.length>0));
  const versions=sessions.map(view=>view.receiptVersion);
  assert.ok(versions.every(Number.isSafeInteger));
  const unchanged=[];
  for(const path of ['full','receiptSnapshot','reuse']){
   const reuse=path==='reuse';
   store.reset();
   const start=performance.now();
   const views=await Promise.all(peers.map((peer,index)=>api(peer,'history',{...caughtUp,emptyDelta:path!=='full',
    ...(reuse?{receiptVersion:versions[index]}:{})})));
   assert.ok(views.every(view=>view.page.length===0&&(reuse?view.cursors===undefined:view.cursors.length>0)));
   unchanged.push({path,reads:store.reads,writes:store.writes,bytes:bytes(views),ms:Math.round(performance.now()-start)});
  }
  assert.ok(unchanged[2].reads<unchanged[1].reads&&unchanged[2].bytes<unchanged[0].bytes);
  assert.ok(unchanged[1].reads<unchanged[0].reads);
  assert.ok(unchanged.every(result=>result.writes===0));
  console.log('60-device unchanged reauthorization catch-up',JSON.stringify(unchanged));
  const restricted=peers.find(peer=>peer.s.uid!==a.s.uid);
  const knownReceipt={...caughtUp,emptyDelta:true,receiptVersion:versions[0]};
  await run('INSERT INTO team_timeout VALUES(?,?,unixepoch()+120)',room,restricted.s.uid);
  try{
   const view=await api(restricted,'history',knownReceipt);
   assert.equal(view.role,'reader');
   assert.ok(view.remaining>0);
   assert.equal(view.cursors,undefined);
  }finally{await run('DELETE FROM team_timeout WHERE server=? AND uid=?',room,restricted.s.uid)}
  const restored=await api(restricted,'history',knownReceipt);
  assert.notEqual(restored.role,'reader');
  assert.equal(restored.remaining,0);
  store.reset();
  assert.ok((await dispatch(store,()=>{},users[4].s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen:full.last})).ok);
  assert.equal(store.writes,2);
  store.reset();
  assert.ok((await dispatch(store,()=>{},users[4].s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen:full.last})).ok);
  assert.equal(store.writes,0);
  const changedOnly=await api(a,'history',{...caughtUp,emptyDelta:true,receiptVersion:versions[0]});
  const current=await api(a,'history',{...caughtUp,emptyDelta:true});
  assert.equal(changedOnly.page.length,0);
  assert.notEqual(changedOnly.receiptVersion,versions[0]);
  assert.deepEqual(changedOnly.cursors,current.cursors);
  assert.ok(changedOnly.cursors.some(cursor=>cursor.uid===users[4].s.uid&&cursor.seq===full.last));
  assert.ok((await api(phone,'history',{...caughtUp,emptyDelta:true,receiptVersion:versions[0]})).error);
  const roleReset=await api(a,'history',{...caughtUp,epoch:full.epoch-1,emptyDelta:true,receiptVersion:versions[0]});
  assert.equal(roleReset.reset,true);
  assert.deepEqual(roleReset.cursors,current.cursors);
  // Measure the same changed receipt state with and without the delta request.
  const readers=[...new Map(peers.map(peer=>[peer.s.uid,peer])).values()]
   .filter(peer=>![a.s.uid,extra.s.uid,users[4].s.uid].includes(peer.s.uid));
  const mark=(peer,seen)=>dispatch(store,()=>{},peer.s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen});
  for(const peer of readers)assert.ok((await mark(peer,beforeBurst.last+1)).ok);
  const snapshot=await api(a,'history',{...caughtUp,emptyDelta:true,receiptVersion:null,receiptDelta:true});
  assert.ok(snapshot.cursors.length>=readers.length);
  const query={...caughtUp,emptyDelta:true,receiptVersion:snapshot.receiptVersion};
  const [firstReader,secondReader]=readers;
  store.reset();
  await mark(firstReader,beforeBurst.last+2);
  await mark(secondReader,full.last);
  await mark(firstReader,full.last);
  assert.equal(store.writes,6);
  const changedReaders=new Set([firstReader.s.uid,secondReader.s.uid]), samples=[], responses=[];
  for(const receiptDelta of [false,true]){
   store.reset();
   const start=performance.now();
   const views=await Promise.all(peers.map(peer=>api(peer,'history',{...query,receiptDelta})));
   assert.ok(views.every(view=>view.page.length===0&&(view.receiptDelta===true)===receiptDelta));
   samples.push({receiptDelta,reads:store.reads,writes:store.writes,bytes:bytes(views),ms:Math.round(performance.now()-start)});
   responses.push(views);
  }
  const byUid=entries=>entries.toSorted((left,right)=>left.uid.localeCompare(right.uid));
  for(const [index,view] of responses[1].entries()){
   const baseline=responses[0][index];
   assert.equal(view.receiptVersion,baseline.receiptVersion);
   assert.deepEqual(byUid(view.cursors),byUid(baseline.cursors.filter(cursor=>cursor.epoch===full.epoch&&changedReaders.has(cursor.uid))));
   assert.equal(view.cursors.length,2);
  }
  assert.ok(samples[1].reads<samples[0].reads&&samples[1].bytes<samples[0].bytes);
  assert.ok(samples.every(sample=>sample.writes===0));
  console.log('60-device receipt-only catch-up, 2 changed readers',JSON.stringify(samples));
  const deltaQuery={...query,receiptDelta:true};
  assert.ok((await api(phone,'history',deltaQuery)).error);
  assert.equal((await api(a,'history',{...deltaQuery,epoch:full.epoch-1})).reset,true);
  await run('INSERT INTO team_timeout VALUES(?,?,unixepoch()+120)',room,restricted.s.uid);
  try{
   const limited=await api(restricted,'history',deltaQuery);
   assert.equal(limited.role,'reader');
   assert.equal(limited.receiptDelta,true);
   assert.equal(limited.cursors.length,2);
  }finally{await run('DELETE FROM team_timeout WHERE server=? AND uid=?',room,restricted.s.uid)}
  const freshQuery={...deltaQuery,receiptVersion:responses[1][0].receiptVersion};
  const replay=await api(a,'history',freshQuery);
  assert.equal(replay.cursors,undefined);
  const tooOld=await api(a,'history',{...freshQuery,receiptVersion:freshQuery.receiptVersion-17});
  assert.equal(tooOld.receiptDelta,undefined);
  assert.ok(tooOld.cursors.length>2);
  const handle=(await run('SELECT name FROM handles WHERE uid=?',firstReader.s.uid))[0].name;
  await run('UPDATE handles SET name=? WHERE uid=?','receipt-test',firstReader.s.uid);
  const renamed=await api(a,'history',freshQuery);
  assert.equal(renamed.receiptDelta,undefined);
  assert.ok(renamed.cursors.some(cursor=>cursor.uid===firstReader.s.uid&&cursor.name==='receipt-test'));
  await run('UPDATE handles SET name=? WHERE uid=?',handle,firstReader.s.uid);
  const beforeDelete=await api(a,'history',{...query,receiptVersion:null});
  await run('DELETE FROM channel_seen WHERE room=? AND uid=?',room,secondReader.s.uid);
  const deleted=await api(a,'history',{...deltaQuery,receiptVersion:beforeDelete.receiptVersion});
  assert.equal(deleted.receiptDelta,undefined);
  assert.ok(!deleted.cursors.some(cursor=>cursor.uid===secondReader.s.uid));
  const stale=await api(a,'show',{rolesRevision:known.rev-1});
  assert.deepEqual(stale.roles,known.roles);
  const retired=await api(phone,'show',{rolesRevision:known.rev,history:{room,after:beforeBurst.last,compactKeys:true}});
  assert.ok(retired.history?.error||retired.error);
 }

 const start=performance.now();
 const packet=await a.seal(full,'あ'.repeat(2000));
 const ms=Math.round(performance.now()-start);
 store.reset();
 await api(a,'publish',{post:packet,epoch:full.epoch,since:full.since,after:full.last});
 console.log('60 send',ms,JSON.stringify(packet).length,store.reads,store.writes);
 store.reset();
 const fetched=await api(extra,'history',{after:full.last,since:1,epoch:full.epoch});
 assert.equal((await extra.open(fetched.page[0])).length,2000);
 console.log('60 receive bytes/reads',JSON.stringify(fetched).length,store.reads);
 // Isolate duplicate catch-up cost, not six credentials on one account.
 for(const count of [2,6]){
  store.reset();
  const copies=await Promise.all(Array.from({length:count},()=>api(extra,'history',{after:full.last,since:1,epoch:full.epoch})));
  assert.ok(copies.every(v=>v.page[0].seq===fetched.page[0].seq));
  console.log('parallel catch-up requests, body bytes, reads, writes',count,copies.reduce((n,v)=>n+Buffer.byteLength(JSON.stringify(v)),0),store.reads,store.writes);
 }
 const seq=fetched.page[0].seq,fields={seq,epoch:full.epoch,seen:seq};
 {
  const notices=[];
  const initial=await api(a,'history');
  store.reset();
  const started=performance.now();
  const sendRead=peer=>dispatch(store,(...args)=>notices.push(args),peer.s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen:seq});
  const replies=await Promise.all([sendRead(last),sendRead(extra)]);
  const baseline=process.env.COVO_RECEIPT_BASELINE==='1';
  assert.ok(replies.every(reply=>reply.ok));
  const metrics={requests:2,reads:store.reads,writes:store.writes,notices:notices.length,ms:Math.round(performance.now()-started)};
  assert.equal(metrics.writes,baseline?4:3);
  assert.equal(metrics.notices,baseline?2:1);
  console.log('simultaneous sibling receipt',JSON.stringify(metrics));
  const restored=await api(a,'history',{after:initial.last,since:initial.since,epoch:initial.epoch,revision:initial.revision,emptyDelta:true});
  assert.equal(restored.cursors.filter(cursor=>cursor.uid===last.s.uid).length,1);
  assert.equal((await run('SELECT count(*) n FROM channel_seen WHERE room=? AND uid=? AND seq=?',room,last.s.uid,seq))[0].n,2);
  const denied=await dispatch(store,()=>assert.fail('retired device emitted a receipt'),phone.s,{op:'channel',cmd:'seen',room,epoch:full.epoch,seen:seq});
  assert.ok(denied.error);
 }
 const likes=await Promise.all([last,extra].map(user=>api(user,'like',{...fields,on:true})));
 assert.ok(likes.every(result=>result.mine));
 const info=await api(a,'activity',fields);
 assert.equal(info.version,1);assert.deepEqual(info.seen,['end']);assert.deepEqual(info.likes,['end']);
 const ownHistory=await api(a,'history');
 assert.deepEqual(ownHistory.page.find(row=>row.seq===seq).readers,['end']);
 assert.ok(ownHistory.page.filter(row=>row.epoch<full.epoch).every(row=>!(row.readers??[]).includes('end')));
 const unlike=await api(extra,'like',{...fields,on:false});assert.equal(unlike.version,2);assert.ok(!unlike.mine);
 assert.ok((await api(extra,'like',{...fields,bit:3,on:true})).error);
 for(const bit of [1,2,8192])await api(extra,'like',{...fields,bit,on:true});
 assert.deepEqual((await api(a,'activity',fields)).masks,[['end',8195]]);
 assert.deepEqual((await api(extra,'like',{...fields,bit:1,on:false})).masks,[['end',8194]]);
 for(const bit of [2,8192])await api(extra,'like',{...fields,bit,on:false});
 assert.deepEqual((await api(a,'activity',fields)).masks,[]);
 assert.ok((await api(extra,'like',{...fields,epoch:1,on:true})).error);
 assert.ok((await api(extra,'activity',{...fields,seq:1})).error);
 console.log('activity dedup, previous epoch and hidden post passed');
 store=await restart();
 assert.equal((await extra.open((await api(extra,'history')).page.at(-1))).length,2000);
 if(process.env.CHANNEL_LOAD)await (await import('../channel-budget.mjs')).measure({store,room,a,extra,packet,api,full});
 const newest=await api(a,'history');
 const gone=await a.seal(newest,'remove me');
 await send(a,gone);
 assert.ok((await api(extra,'like',{seq:newest.last+1,epoch:newest.epoch,on:true})).mine);
 const deleted=await control(a,'remove',gone.id,newest);
 assert.ok(deleted.reset);assert.equal((await run('SELECT count(*) n FROM channel_likes'))[0].n,0);
 assert.ok((await send(a,gone)).error);
 assert.equal((await run("SELECT body FROM channel_posts WHERE id=?",gone.id))[0].body,'');
 const n=(await run('SELECT max(seq) n FROM channel_posts'))[0].n;
 await run(`WITH RECURSIVE series(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM series WHERE x<101)
 INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted) SELECT ?1,?2+x,lower(hex(randomblob(16))),?3,?4,'data','{}','stub',unixepoch()-604801 FROM series`,room,n,newest.epoch,a.s.device);
 await run('UPDATE channel_posts SET posted=unixepoch()-604801 WHERE seq<=?',n);
 store.reset();const sweepStart=Date.now();
 const expired=await api(a,'history',{after:n+101,epoch:newest.epoch,since:newest.since,revision:deleted.revision,emptyDelta:true});
 assert.equal(expired.reset,true);
 assert.ok(store.writes>0);
 const pins=await api(a,'pins');
 console.log('aged sweep reads,writes,ms',store.reads,store.writes,Date.now()-sweepStart);
 assert.equal(pins.page[0].id,initial.id);
 assert.equal((await api(extra,'pins')).page.length,0);
 const reply=await sealPost(room,newest.epoch,newest.roster,a.keys,a.sign,'reply',initial.id);
 const sentReply=await send(a,reply);
 assert.equal(await a.open(sentReply.page.at(-1)),'reply');
 await assert.rejects(a.open({...sentReply.page.at(-1),reply:''}));
 assert.ok((await send(a,await sealPost(room,newest.epoch,newest.roster,a.keys,a.sign,'fail',gone.id))).error);
 const afterCleanup=await api(a,'history');
 assert.equal((await run("SELECT count(*) n FROM channel_posts WHERE body<>''"))[0].n,101);
 assert.equal((await run('SELECT pinned FROM channel_posts WHERE id=?',initial.id))[0].pinned,1);
 const unpin=await control(a,'pin',initial.id,afterCleanup,false);
 assert.equal((await api(a,'pins')).page.length,0);
 assert.equal((await run("SELECT count(*) n FROM channel_posts WHERE body<>''"))[0].n,101);
 assert.equal((await run("SELECT body FROM channel_posts WHERE id=?",initial.id))[0].body,initial.body);
 await control(a,'remove',initial.id,unpin);
 assert.equal((await run('SELECT reply FROM channel_posts WHERE id=?',reply.id))[0].reply,initial.id);
 console.log('reply protection, explicit withdrawal and pins passed');
 assert.equal((await run("SELECT count(*) n FROM channel_posts WHERE body<>''"))[0].n,100);
 assert.equal((await run("SELECT count(*) n FROM channel_posts WHERE body='' AND (boxes<>'{}' OR sig<>'')"))[0].n,0);
 store=await restart();
 assert.equal((await run("SELECT count(*) n FROM channel_posts WHERE body<>''"))[0].n,100);
 const keep=[a,replacement,last,extra];
 await run("UPDATE members SET role='out' WHERE room=? AND uid NOT IN ('user0','end')",room);
 await run('UPDATE guilds SET rev=rev+1 WHERE id=?',room);
 const v=await api(a,'history');
 const session=await createGroup(groupId(room,v.epoch),keep.map(x=>({session:x.s})));
 const outer=await stageChannelMessage(room,v,session.snapshot(0),a.keys,a.sign,'MLS テスト');
 await send(a,outer.post);
 const incoming=(await api(last,'history')).page.at(-1);
 const read=await receiveChannelMessage(room,v,session.snapshot(2),last.keys,last.agreement,incoming);
 assert.equal(read.line.text,'MLS テスト');
 const sleep=structuredClone(session.snapshot(2));
 const newPhone=await make('user0',a);
 for(const sql of src('channel-mls').split(';').filter(x=>x.trim()))await run(sql);
 const peers=[a,newPhone,last,extra];
 const browser=await chromium.launch();
 try{
  const js=(await build({entryPoints:['friends.mjs'],bundle:true,write:false,format:'iife',globalName:'app'})).outputFiles[0].text;
  const ctx=await browser.newContext();
  let page=await ctx.newPage();
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  const reload=async()=>{await page.goto('http://localhost/');await page.addScriptTag({content:js})};
  await reload();
  const vault=p=>({
   get:key=>page.evaluate(async([id,k])=>(await app.vault(id)).get(k),[p.s.device,key]),
   save:(key,data)=>page.evaluate(async([id,k,d])=>(await app.vault(id)).save(k,d),[p.s.device,key,data])
  });
  for(const p of keep)await reserve(room,p,vault(p),(kind,item)=>relay(store,p.s,room,v.epoch,kind,item));
  await registerChannelKey(store,newPhone.s);
  let renewed=await api(a,'history');
  assert.ok((await api(replacement,'history')).error);
  assert.ok((await send(a,outer.post)).error);
  renewed.roster=await run('SELECT c.uid,c.device,c.pub,k.agreement FROM channel_roster c JOIN channel_keys k USING(device) WHERE c.room=? ORDER BY device',room);
  const exchange=p=>async(kind,item)=>{
   if(kind==='reserve')return relay(store,p.s,room,renewed.epoch,kind,item);
   const result=await dispatch(store,()=>{},p.s,{op:'channel',cmd:'keys',room,epoch:renewed.epoch,kind,item});
   return result.error==='changed'&&kind==='recover'?null:result.value;
  };
  const resume=p=>enroll(room,renewed,p,vault(p),exchange(p));
  assert.equal(await resume(a),null);
  const keyRequest=(p,kind,opts={})=>dispatch(store,()=>{},p.s,{op:'channel',cmd:'keys',room,epoch:renewed.epoch,kind,...opts});
  store.reset();
  const originalJoin=await keyRequest(a,'join');
  const runQuery=store.run;
  let unnecessaryUpdates=0;
  store.run=function(sql,...params){
   if(sql.startsWith('UPDATE rooms SET epoch=epoch+1'))unnecessaryUpdates++;
   return runQuery.call(this,sql,...params);
  };
  const originalRecovery=await keyRequest(a,'recover');
  const separate={reads:store.reads,writes:store.writes};
  assert.deepEqual(originalJoin,{value:[]});
  assert.deepEqual(originalRecovery,{value:null,delay:0});
  store.reset();
  assert.deepEqual(await keyRequest(a,'join',{recoverPending:true}),{...originalJoin,recovery:originalRecovery});
  const combined={reads:store.reads,writes:store.writes};
  store.run=runQuery;
  assert.equal(unnecessaryUpdates,0,'no recovery update before a leader exists');
  assert.ok(combined.reads<separate.reads);
  assert.equal(combined.writes,separate.writes);
  console.log('pending join D1 rows outside the unchanged join batch',JSON.stringify({separate,combined}));
  assert.deepEqual(await keyRequest(a,'join',{recoverPending:true,epoch:renewed.epoch-1}),{error:'changed'});
  assert.deepEqual(await keyRequest(replacement,'join',{recoverPending:true}),{error:'membership'});
  console.log('combined pending join matches separate recovery and rejects retired devices and stale epochs');
  await reserve(room,newPhone,vault(newPhone),exchange(newPhone));
  // Lose the elected sender after its first commit. Roll forward once,
  // even when two survivors request recovery together.
  await assert.rejects(enroll(room,renewed,newPhone,vault(newPhone),async(kind,item)=>{
   const r=await exchange(newPhone)(kind,item);
   if(kind==='1')throw Error('lost leader');
   return r;
  }),/lost leader/);
  const abandoned=renewed.epoch;
  assert.equal(await exchange(a)('recover'),null);
  await run('UPDATE channel_leaders SET started=started-121');
  await run('UPDATE channel_relay SET created=created-121');
  const recovered=await Promise.all([a,last].map(p=>recoverEnrollment(renewed,exchange(p),()=>api(p,'history'))));
  assert.deepEqual(recovered.map(r=>r.epoch),[abandoned+1,abandoned+1]);
  assert.deepEqual(await relay(store,newPhone.s,room,abandoned,'1'),[]);
  renewed=await api(a,'history');
  renewed.roster=await run('SELECT c.uid,c.device,c.pub,k.agreement FROM channel_roster c JOIN channel_keys k USING(device) WHERE c.room=? ORDER BY device',room);
  console.log('MLS stalled leader, competing survivors and stale commit passed');
  // No other participant runs enrollment until after the sender has sent both posts.
  let crashed=false;
  await assert.rejects(enroll(room,renewed,a,vault(a),async(kind,item)=>{
   const result=await exchange(a)(kind,item);
   if(kind==='1'){
    crashed=true;
    const cdp=await page.context().newCDPSession(page);
    await Promise.race([cdp.send('Page.crash').catch(()=>{}),page.waitForEvent('crash')]);
    throw Error('crashed after commit');
   }
   return result;
  }),/crashed after commit/);
  assert.ok(crashed);
  const old=page;
  page=await old.context().newPage();await old.close();
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await reload();store=await restart();
  const code=(await build({entryPoints:['channel-enrollment.mjs'],bundle:true,write:false,format:'iife',globalName:'mls'})).outputFiles[0].text;
  const second=await ctx.newPage();
  await second.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));
  await second.goto('http://localhost/');await second.addScriptTag({content:js});
  await ctx.exposeFunction('exchange',exchange(a));
  await ctx.exposeFunction('signPacket',b=>a.sign(Uint8Array.from(b)));
  const tabs=await Promise.all([page,second].map(async tab=>{
   await tab.addScriptTag({content:code});
   return tab.evaluate(async({room,renewed,s})=>{
    const session=await mls.enrollInTab(room,renewed,{s,sign:b=>window.signPacket([...b])},await app.vault(s.device),window.exchange);
    return session.state;
   },{room,renewed,s:a.s});
  }));
  assert.ok(tabs[0]);assert.equal(tabs[0],tabs[1]);await second.close();
  assert.ok(await resume(a));
  assert.equal((await run('SELECT count(*) n FROM channel_relay WHERE epoch=?',renewed.epoch))[0].n,3);
  assert.equal((await run('SELECT count(*) n FROM channel_packages WHERE epoch IS NOT NULL'))[0].n,8);
  assert.equal((await run("SELECT count(*) n FROM channel_packages WHERE payload LIKE '%privatePackage%'"))[0].n,0);
  console.log('MLS offline package claim and renderer crash passed');
  await run('UPDATE channel_leaders SET started=started-121');await run('UPDATE channel_relay SET created=created-121');
  assert.equal(await exchange(last)('recover'),null);
  assert.equal((await relay(store,replacement.s,room,renewed.epoch,'join')).length,0);
  assert.equal((await run("SELECT count(*) n FROM channel_relay WHERE payload LIKE '%privatePackage%'"))[0].n,0);
  await reload();
  let author=await resume(a);
 for(const text of ['offline1','offline2']){
  const m=await stageChannelMessage(room,renewed,author,a.keys,a.sign,text);
  author.state=m.state;await vault(a).save('channel-mls/'+groupId(room,renewed.epoch),{ready:author});await send(a,m.post);
 }
 store=await restart();
 await reload();const offline=await resume(last);
 const delayed=await api(last,'history',{since:renewed.since,epoch:renewed.epoch,after:incoming.seq});
 assert.equal(delayed.page.length,2);
 await assert.rejects(receiveChannelMessage(room,renewed,sleep,last.keys,last.agreement,delayed.page[0]));
 for(const [i,m] of delayed.page.entries()){
  const r=await receiveChannelMessage(room,renewed,offline,last.keys,last.agreement,m);
  assert.equal(r.line.text,'offline'+(i+1));offline.state=r.state;
  await vault(last).save('channel-mls/'+groupId(room,renewed.epoch),{ready:offline});
  await reload();assert.equal((await resume(last)).state,r.state);
 }
 await assert.rejects(receiveChannelMessage(room,renewed,offline,last.keys,last.agreement,delayed.page[0]));
  async function measureFirstOpen(bundled){
   const rev=(await api(a,'show')).rev;
   const channel=(await api(a,'channelAdd',{rev,title:'初回準備計測'})).created;
   assert.ok(channel);
   const history=await api(a,'history',{room:channel});
   assert.equal(history.poolJoin,true);
   assert.ok(history.roster.length>1);
   const pool=[];
   await reserve(channel,a,vault(a),(_,item)=>pool.push(item));
   const fields={op:'channel',cmd:'keys',room:channel,epoch:history.epoch};
   const results=[];
   let requests=0,requestBytes=0,responseBytes=0;
   const send=async payload=>{
    requests++;requestBytes+=Buffer.byteLength(JSON.stringify(payload));
    const response=await dispatch(store,()=>{},a.s,payload);
    responseBytes+=Buffer.byteLength(JSON.stringify(response));results.push(response);
   };
   store.reset();
   const start=performance.now();
   if(!bundled)await send({...fields,kind:'pool',item:pool});
   await send({...fields,kind:'join',recoverPending:true,...(bundled?{pool}:{})});
   const metrics={requests,requestBytes,responseBytes,ms:Math.round(performance.now()-start),reads:store.reads,writes:store.writes};
   if(bundled)assert.deepEqual(results,[{value:[],recovery:{value:null,delay:0},poolAccepted:true}]);
   else assert.deepEqual(results,[{ok:true},{value:[],recovery:{value:null,delay:0}}]);
   assert.equal((await api(a,'history',{room:channel,epoch:history.epoch})).poolJoin,undefined);
   assert.deepEqual(await dispatch(store,()=>{},a.s,{...fields,kind:'join',pool:[...pool,...pool]}),{error:'membership'});
   return metrics;
  }
  const measures={separate:[],bundled:[]};
  for(let i=0;i<5;i++){
   for(const bundled of i%2?[true,false]:[false,true]){
    measures[bundled?'bundled':'separate'].push(await measureFirstOpen(bundled));
   }
  }
  for(const [i,bundled] of measures.bundled.entries()){
   const separate=measures.separate[i];
   assert.equal(bundled.requests,1);
   assert.equal(separate.requests,2);
   assert.ok(bundled.requestBytes+bundled.responseBytes<separate.requestBytes+separate.responseBytes);
   assert.ok(bundled.reads<separate.reads);
   assert.equal(bundled.writes,separate.writes);
  }
  console.log('first channel preparation, JSON bytes and D1 rows outside unchanged join batch',JSON.stringify(measures));
 }finally{await browser.close()}
 console.log('MLS replacement, offline replay and restart passed');
 await isolated(async(_,runtime)=>{
  const kv=await runtime.getKVNamespace('MEDIA');
  const media=await channelFiles(store,kv,true,false,{thumbnails:true});
  const legacy=await channelFiles(store,kv,false);
  const view=await api(a,'history');
  const bytes=new Uint8Array(48*1024*1024);bytes[0]=1;bytes[bytes.length-1]=7;
  const thumb=new Uint8Array(12288).fill(7);
  const {text,parts,preview}=await encodeFile(room,0,new File([bytes],'一時ファイル.bin'),new Blob([thumb]));
  const post=await a.seal(view,text);await send(a,post);
  const meta=await last.open((await api(last,'history')).page.at(-1));
  const get=(p,i)=>media.get(p.s,room,post.id,0,i);
  const upload=i=>media.put(a.s,room,post.id,0,i,parts[i]);
  const uploadPreview=()=>media.put(a.s,room,post.id,0,-1,preview);
  await assert.rejects(uploadPreview(),/denied/);
  assert.equal(await media.get(last.s,room,post.id,0,0,true),undefined);
  assert.equal(await media.get(last.s,room,post.id,0,-1,true),null);
  await assert.rejects(media.get({...last.s,pub:'different-device-key'},room,post.id,0,0,true),/denied/);
  await run("INSERT INTO media_usage VALUES('put',unixepoch()/86400,799)");
  const digest=Buffer.from(await crypto.subtle.digest('SHA-256',parts[0])).toString('hex');
  const status=(session=a.s,hash=digest)=>media.status(session,room,post.id,0,0,hash);
  assert.equal(await status(),false);
  await upload(0);await assert.rejects(get(last,1));await upload(0);
  assert.equal(await status(),true);
  assert.equal(await status(a.s,'0'.repeat(64)),false);
  await assert.rejects(status(last.s),/denied/);
  await run("INSERT INTO next_limits VALUES(?,'attachment',unixepoch()+60)",a.s.uid);
  await assert.rejects(status(),/denied/);
  await run('DELETE FROM next_limits WHERE uid=?',a.s.uid);
  await assert.rejects(upload(1),/media-limit/);
  assert.equal((await kv.list()).keys.length,1);
  await run("UPDATE media_usage SET day=day-1 WHERE op='put'");
  await upload(1);
  assert.equal((await run("SELECT used FROM media_usage WHERE op='put'"))[0].used,1);
  console.log('KV daily budget, idempotence and UTC reset passed');
  await assert.rejects(get(replacement,0));
  const result=await openFile(room,meta,[await get(last,0),await get(last,1)]);
  assert.equal(result.size,bytes.length);
  assert.deepEqual(await crypto.subtle.digest('SHA-256',await result.arrayBuffer()),await crypto.subtle.digest('SHA-256',bytes));
  assert.equal((await kv.list()).keys.length,2);
  await assert.rejects(legacy.get(last.s,room,post.id,0,-1),/part/);
  await assert.rejects(media.put(a.s,room,post.id,0,-1,new ArrayBuffer(32785)),/size/);
  assert.equal((await legacy.get(last.s,room,post.id,0,0)).byteLength,parts[0].byteLength);
  await run("UPDATE media_usage SET used=400 WHERE op='put'");
  await assert.rejects(uploadPreview(),/media-limit/);
  assert.equal((await run("SELECT used FROM media_usage WHERE op='put'"))[0].used,400);
  assert.equal((await kv.list()).keys.length,2);
  await run("UPDATE media_usage SET used=1 WHERE op='put'");
  await uploadPreview();await uploadPreview();
  assert.equal((await run("SELECT used FROM media_usage WHERE op='put'"))[0].used,2);
  assert.equal((await kv.list()).keys.length,3);
  assert.deepEqual(new Uint8Array(await (await openThumb(room,meta,await get(last,-1))).arrayBuffer()),thumb);
  await assert.rejects(get(replacement,-1),/denied/);
  const stored=await run('SELECT part,expires FROM channel_parts WHERE room=? AND post=? ORDER BY part',room,post.id);
  assert.equal(stored[0].part,-1);
  assert.equal(stored[0].expires,stored[1].expires);
  assert.equal(stored[1].expires,Number.MAX_SAFE_INTEGER);
  await run('UPDATE channel_parts SET expires=unixepoch()-1 WHERE room=? AND post=? AND part=-1',room,post.id);
  await assert.rejects(get(last,-1),/denied/);
  assert.equal((await get(last,1)).byteLength,parts[1].byteLength);
  await run('UPDATE channel_parts SET expires=? WHERE room=? AND post=? AND part=-1',stored[0].expires,room,post.id);
  await run('UPDATE channel_parts SET expires=unixepoch()-1 WHERE room=? AND post=? AND part=0',room,post.id);
  await assert.rejects(get(last,-1),/denied/);
  await run('UPDATE channel_parts SET expires=? WHERE room=? AND post=? AND part=0',stored[1].expires,room,post.id);
  const cutoff=await channelFiles(store,{async get(...args){
   const part=await kv.get(...args);
   await run('UPDATE users SET cutoff=? WHERE uid=?',last.s.at,last.s.uid);
   return part;
  }},false,false,{thumbnails:true});
  await assert.rejects(cutoff.get(last.s,room,post.id,0,0),/denied/);
  for(const part of [0,-1])await assert.rejects(media.get(last.s,room,post.id,0,part,true),/denied/);
  assert.equal((await media.get({...last.s,at:last.s.at+1},room,post.id,0,0)).byteLength,parts[0].byteLength);
  assert.equal((await get(a,-1)).byteLength,preview.byteLength);
  await run('UPDATE users SET cutoff=0 WHERE uid=?',last.s.uid);
  const race=await channelFiles(store,{async get(...args){
   const part=await kv.get(...args);const current=await api(a,'history');
   const removed=await control(a,'remove',post.id,current);assert.ok(removed.reset);return part;
  }},true,false,{thumbnails:true});
  await assert.rejects(race.get(last.s,room,post.id,0,-1),/denied/);
  await assert.rejects(get(last,1));await assert.rejects(get(last,-1));await assert.rejects(upload(0));
  await media.prune(room);
  assert.equal((await kv.list()).keys.length,0);
  const fresh=await api(a,'history');
  const image=await encodeFile(room,0,new File([bytes.slice(0,16384)],'after.bin'),new Blob([thumb]));
  const next=await a.seal(fresh,image.text);await send(a,next);
  await run("INSERT INTO channel_parts VALUES(?, 'limit',0,0,'limit',unixepoch()+600,1,805306368)",room);
  await assert.rejects(media.put(a.s,room,next.id,0,0,image.parts[0]),/denied/);
  await run("UPDATE channel_parts SET expires=unixepoch()-1 WHERE post='limit'");
  await media.put(a.s,room,next.id,0,0,image.parts[0]);
  await assert.rejects(media.get(last.s,room,next.id,0,-1),/denied/);
  await media.put(a.s,room,next.id,0,-1,image.preview);
  assert.equal((await run("SELECT * FROM channel_parts WHERE post='limit'")).length,0);
  console.log('storage cap and expiration passed');
  for(const p of [last,extra])for(const part of [0,-1])await media.get(p.s,room,next.id,0,part);
  await editOther();
  for(const p of [last,extra]){
   for(const part of [0,-1])await assert.rejects(media.get(p.s,room,next.id,0,part),/denied/);
   assert.ok((await api(p,'history')).error);
  }
  await media.get(a.s,room,next.id,0,0);
  console.log('Thumbnails use the original expiry and access checks, survive duplicate upload, and are cleaned up with the original');
  console.log('two banned devices denied attachment, owner retained access');
  console.log('session cutoff during a media read denies the old session and preserves fresh and peer access');
  console.log('48MiB encrypted channel attachment, resume, retired device, cancel during read and KV cleanup passed');
 },{kvNamespaces:['MEDIA'],kvPersist:false});
 async function editOther(){
  await api(a,'ban',{target:'end',rev:(await api(a,'show')).rev});
  const active=await api(a,'history');
  await assert.rejects(stageChannelMessage(room,active,session.snapshot(0),a.keys,a.sign,'stale'),/membership/);
  assert.ok((await send(a,outer.post)).error);
  assert.ok((await api(last,'history')).error);
 }
 console.log('channel checks passed, MLS staged roundtrip and membership denial');
},{restartLab:true});

{
 const {applyReceipt}=await import('../channel-ui.mjs');
 const reader={seen:9,actor:'reader',actorUid:'reader-id'};
 const row=(seq,epoch,actor)=>({seq,epoch,actor,name:'old-handle',read:new Set()});
 const earlier=[row(2,4,'author'),row(3,4,'reader-id'),row(4,3,'author'),row(10,4,'author')];
 applyReceipt(earlier,reader,4);
 applyReceipt(earlier,reader,4);
 assert.deepEqual(earlier.map(line=>[...line.read]),[['reader'],[],[],[]]);
 console.log('replayed channel receipt remains limited to its observed epoch, reader and sequence');
}
