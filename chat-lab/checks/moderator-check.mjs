import {syncAdmission} from '../admission-sync.mjs';
import {finishSession} from '../session-finish.mjs';
import {moderate,submitCase,config,permitted,statusFor} from '../moderator.mjs';

import {isolated} from '../fixture.mjs';
import {authorize} from '../authority.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
await isolated(async store=>{
 const schema=readFileSync('direct.sql','utf8');
 for(const sql of schema.slice(schema.indexOf('CREATE TABLE handles')).split(/;\s*(?=ALTER |CREATE |$)/).filter(x=>x.trim()))await store.run(sql);
 await store.run(readFileSync('guild.sql','utf8').match(/CREATE TABLE IF NOT EXISTS next_account_expiry[^;]+/)[0]);
 await store.run(readFileSync('direct-archive.sql','utf8').split(';')[0]);
 let read=0,write=0;
 const track=r=>{read+=r.meta.rows_read;write+=r.meta.rows_written;return r};
 const record=label=>{console.log(label,read,write);read=write=0};
 const db={
  prepare(sql){
   const wrap=stmt=>({stmt,bind:(...args)=>wrap(stmt.bind(...args)),all:async()=>track(await stmt.all()),first:async()=>track(await stmt.all()).results[0]??null});
   return wrap(store.db.prepare(sql));
  },
  batch:async list=>(await store.db.batch(list.map(x=>x.stmt))).map(track)
 };
 const at=Math.floor(Date.now()/1000)-1;
 await store.run("INSERT INTO users(uid) VALUES('a'),('b')");
 await store.run("INSERT INTO devices(id,uid,pub) VALUES('aa','a','x'),('bb','b','y')");
 const s={uid:'a',device:'aa',pub:'x',at};

 await store.run("INSERT INTO rooms(id,epoch) VALUES('dm/multi/test',1)");
 await store.run("INSERT INTO members VALUES('dm/multi/test','a','member',0),('dm/multi/test','b','member',0)");
 await store.run("INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(1,'dm/multi/test','post1','b',1,'post','','ciphertext')");
 const run=(cmd,data={},rest={})=>moderate(db,'admin',{cmd,data,...rest},{manageServers:true});
 const input={room:{kind:'dm',thread:'dm/multi/test'},reason:'spam',target:{id:'post1',author:'b',excerpt:'test'},context:[]};
 const {id}=await submitCase(db,s,input);record('submit');
 assert.equal((await submitCase(db,s,input)).duplicate,true);
 await assert.rejects(submitCase(db,s,{...input,target:{...input.target,author:'a'}}));
 await assert.rejects(submitCase(db,{...s,uid:'b'},input));
 await assert.rejects(submitCase(db,s,{...input,target:{...input.target,id:'missing'}}));
 await assert.rejects(submitCase(db,s,{...input,target:{...input.target,author:'fake'}}));
 await store.run("UPDATE events SET wire='' WHERE id='post1'");
 await assert.rejects(submitCase(db,s,input));
 record('interleaved negative tests');
 const page=await run('reports',{op:'list'});assert.equal(page.entries.length,1);assert.ok(!JSON.stringify(page).includes('test'));
 record('report summaries');
 assert.equal((await run('reports',{op:'open',id})).target.excerpt,'test');
 const update={op:'update',id,status:'reviewing',revision:0};
 await run('reports',update);await assert.rejects(run('reports',update));
 const request=()=>({reason:'qa',requestId:crypto.randomUUID()});
 await store.run("CREATE TABLE channel_keys(device TEXT,uid TEXT,retired INTEGER)");
 const counts=await run('recovery',{uid:'a',...request()});
 assert.equal(counts.backup,'absent');
 await store.run("INSERT INTO channel_keys SELECT id,uid,revoked FROM devices WHERE uid='a'");
 await store.run("INSERT INTO channel_keys VALUES('server-only','a',0),('old-phone','a',1)");
 const additional=await run('recovery',{uid:'a',...request()});
 assert.equal(additional.activeDevices,counts.activeDevices+1);
 assert.equal(additional.revokedDevices,counts.revokedDevices+1);
 await store.run("INSERT INTO dm_archive VALUES('dm/multi/test','a',1,1,1,'encrypted')");
 assert.equal((await run('recovery',{uid:'a',...request()})).backup,'absent');
 await store.run("UPDATE events SET wire='ciphertext' WHERE id='post1'");
 assert.equal((await run('recovery',{uid:'a',...request()})).backup,'configured');
 await assert.rejects(run('recovery',{uid:'missing',...request()}));
 record('mixed');
 const settings=await config(db);record('no policy');
 assert.deepEqual(await run('operations',{op:'tester',id:'a'}),{uid:'a'});
 record('one tester lookup');
 assert.deepEqual(await run('operations',{op:'tester',id:'missing'}),{uid:null});
 for(const [key,op,cmd] of [['dmPins','dmAction','pin'],['roles','guild','grant'],['friendAccept','accept'],['reaction','channel','like'],['channelSend','channel','publish'],['profile','profile'],['diagnostics','diagnostic']]){
  const c={...settings,maintenance:{...settings.maintenance,[key]:true}};
  assert.equal(permitted(c,'a',{op,cmd}),false,key);
  assert.equal(permitted(c,'a',{op:'list'}),true);
  assert.equal(permitted({...c,maintenanceAudience:'except',testers:['a']},'a',{op,cmd}),true);
 }

 await assert.rejects(run('operations',{op:'save',settings:{...settings,testers:['invalid@example.test']},...request()}),/operations-invalid/);
 assert.equal((await config(db)).revision,settings.revision);
 settings.maintenance.send=true;settings.maintenance.registration=true;
 const save={op:'save',settings,...request()};
 await run('operations',save);await run('operations',save);
 await assert.rejects(run('operations',{...save,...request()}));
 await assert.rejects(run('operations',{...save,reason:'altered'}));
 for(let i=0;i<5;i++)await assert.rejects(syncAdmission(store.db,{fetch:async()=>new Response(null,{status:503})}));
 let sent=0;
 await syncAdmission(store.db,{fetch:async(url,o)=>{
  sent++;assert.equal(JSON.parse(o.body).paused,true);
  const updated=await config(db);updated.maintenance.registration=false;
  await run('operations',{op:'save',settings:updated,maintenanceIntent:'edit',...request()});
  return new Response();
 }});
 const service={fetch:async(url,o)=>{sent++;assert.equal(JSON.parse(o.body).paused,false);return new Response()}};
 const readOps=()=>moderate(store.db,'admin',{cmd:'operations',data:{op:'read'}},{manageOperations:true},pending=>syncAdmission(store.db,service,pending));
 assert.equal((await readOps()).maintenance.registration,false);
 await readOps();
 assert.equal(sent,2);
 const state=await config(db);
 assert.equal(permitted(state,'a',{op:'send',event:{kind:'post'}}),false);
 assert.equal(permitted(state,'a',{op:'channel',cmd:'publish'}),false);
 assert.equal(permitted(state,'a',{op:'pull'}),true);
 const snapshot=structuredClone(state);
 const end=Date.now()+3600000;
 snapshot.maintenance={...snapshot.maintenance,all:true};
 snapshot.maintenanceUntil=end;
 snapshot.notice={title:'停止予定',text:'試験',start:Date.now()-1000,end:end+1000,audience:'test'};
 snapshot.testers=['a'];
 await assert.rejects(run('operations',{op:'save',settings:snapshot,maintenanceIntent:'start',...request()}),/operations-conflict/);
 await run('operations',{op:'save',settings:snapshot,maintenanceIntent:'edit',...request()});
 assert.equal((await store.run('SELECT paused FROM next_admission WHERE id=1'))[0].paused,end);
 const timed=await config(db);
 for(const op of ['app','list','pull','send','channel','guild','file','register','reports'])assert.equal(permitted(timed,'a',{op,now:end+100}),false,op);
 assert.equal(statusFor(timed,'a').notice.title,'停止予定');
 assert.equal(statusFor(timed,'b').notice,null);
 assert.equal(statusFor(timed,'a').maintenanceUntil,end);
 const near=Date.now()+500;
 await store.run("UPDATE next_ops SET config=json_set(config,'$.maintenanceUntil',?) WHERE id=1",near);
 assert.equal(permitted(await config(db),'a',{op:'app'}),false);
 await new Promise(resolve=>setTimeout(resolve,Math.max(0,near-Date.now())+20));
 const expired=await config(db);
 assert.equal(permitted(expired,'a',{op:'app'}),true);
 assert.equal(permitted(expired,'a',{op:'register'}),true);
 assert.equal(Object.values((await run('operations',{op:'read'})).maintenance).some(Boolean),false);
 console.log('entire app restriction, stale start, trusted deadline and tester notice passed');
 for(const audience of ['only','except']){
  const before=await config(db);
  const next={...before,maintenance:{...before.maintenance,all:true},maintenanceUntil:null,
   maintenanceAudience:audience,testers:['a']};
  await run('operations',{op:'save',settings:next,maintenanceIntent:audience==='only'?'start':'edit',...request()});
  const saved=await config(db),stopped=audience==='only'?'a':'b',allowed=stopped==='a'?'b':'a';
  for(const op of ['app','register','file','channel']){
   assert.equal(permitted(saved,stopped,{op}),false);
   assert.equal(permitted(saved,allowed,{op}),true);
  }
  assert.equal(statusFor(saved,stopped).maintenance.all,true);
  assert.equal(statusFor(saved,allowed).maintenance.all,false);
  await syncAdmission(store.db,{fetch:async(_,o)=>{
   assert.deepEqual(JSON.parse(o.body).scope,{audience,accounts:['a']});
   return new Response();
  }});
 }
 const clear=await config(db);clear.maintenance.all=false;clear.maintenance.send=false;clear.rollout.dm='except';
 await run('operations',{op:'save',settings:clear,maintenanceIntent:'release',...request()});
 const rollout=await config(db);
 assert.equal(permitted(rollout,'a',{op:'pull'}),false);
 assert.equal(permitted(rollout,'b',{op:'pull'}),true);
 clear.rollout.dm='all';
 await run('operations',{op:'save',settings:{...clear,revision:rollout.revision},...request()});
 console.log('maintenance allowlist and blocklist, admission sync, and rollout exclusion passed');
 const yes={booleanValue:true};
 for(const cmd of ['reports','recovery','operations','serverEdit','servers'])await assert.rejects(authorize(db,'a',at,{active:yes,manageAccounts:yes},{cmd}));
 await assert.rejects(authorize(db,'a',at,{active:yes,readReports:yes},{cmd:'reports',data:update}));
 await store.run(readFileSync('guild.sql','utf8').split(';')[0]);
 await store.run("INSERT INTO servers VALUES('srv/1','b',0)");
 await store.run("INSERT INTO guilds(id,title) VALUES('srv/1','qa')");
 const expected=(await run('servers')).servers[0].management;
 const change={type:'overview',overview:{name:'qa2',accentColor:'#123456',description:'abc'}};
 await run('serverEdit',{expected,change,...request()},{uid:'srv/1'});
 await assert.rejects(run('serverEdit',{expected,change,...request()},{uid:'srv/1'}));
 assert.equal((await run('servers')).servers[0].name,'qa2');
 await store.run("INSERT INTO rooms(id,server,epoch) VALUES('srv/1','srv/1',2)");
 await store.run("INSERT INTO members VALUES('srv/1','a','member',2)");
 await store.run("INSERT INTO channel_keys VALUES('bb','b',0)");
 await store.run("CREATE VIEW channel_roster AS SELECT uid,device,pub,since,room FROM access");
 await store.run("CREATE TABLE team_channels(id TEXT,server TEXT)");
 await store.run("CREATE TABLE channel_posts(room TEXT,id TEXT,device TEXT,body TEXT,epoch INTEGER,boxes TEXT)");
 await store.run(`INSERT INTO channel_posts VALUES('srv/1','post2','bb','body',1,'{"aa":"box"}')`);
 const mls={...input,room:{kind:'mls',channel:'srv/1'},target:{...input.target,id:'post2'}};
 await assert.rejects(submitCase(db,s,mls));
 await store.run('UPDATE channel_posts SET epoch=2');
 await assert.rejects(submitCase(db,s,{...mls,context:[input.target]}));
 const submitted=await submitCase(db,s,mls);
 assert.ok(submitted.id);
 await store.run("UPDATE members SET role='out' WHERE room='srv/1'");
 await assert.rejects(submitCase(db,s,mls));
 let n=0;
 const ok={fetch:async()=>new Response()},fail={fetch:async()=>{throw Error('offline')}};
 assert.equal(await finishSession({fetch:async()=>++n===1?new Response(null,{status:503}):new Response()},ok,'a',at),true);
 assert.equal(n,2);
 assert.equal(await finishSession(ok,fail,'a',at),false);
 assert.equal(await finishSession(fail,ok,'a',at),false);
 console.log('moderator tests passed');
});
