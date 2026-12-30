import {isolated} from '../fixture.mjs';
import {dispatch} from '../direct-core.mjs';
import {control} from '../control.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const file=f=>readFileSync(f,'utf8');
await isolated(async(store,mf,restart)=>{
 const schema=file('direct.sql').slice(file('direct.sql').indexOf('CREATE TABLE handles'))+'\n'+file('guild.sql');
 for(const sql of schema.split(/;\s*(?=CREATE |$)/).filter(x=>x.trim()))await store.run(sql);
 const run=(...args)=>store.run(...args);
 for(const sql of [
 "INSERT INTO users(uid) VALUES('a'),('b')",
 "INSERT INTO devices(id,uid,pub) VALUES('aa','a','x'),('bb','b','y'),('cc','a','z')",
 "INSERT INTO handles VALUES('a','alice','aa'),('b','bob','bb')",
 "INSERT INTO rooms(id,epoch,frozen) VALUES('dm',1,0)",
 "INSERT INTO members(room,uid,role,since) VALUES('dm','a','member',1),('dm','b','member',1)",
 "INSERT INTO friends VALUES('dm','a','b','[\"a\",\"b\"]','','yes')",
 "INSERT INTO links VALUES('dm','a','cc','{}',NULL)"
 ])await run(sql);
 const base={uid:'a',device:'aa',pub:'x',parent:'aa',parentPub:'x',at:10};
 const id=crypto.randomUUID();
 const post=(n)=>run("INSERT INTO events(room,seq,raw_id,actor,epoch,kind,target,wire) VALUES('dm',?,?,'a',1,'post','','cipher')",n,n===1?id:crypto.randomUUID());
 const invoke=(op,data={},fields={})=>dispatch(store,()=>{},base,{op,data,room:'dm',...fields});
 const pin=()=>invoke('dmAction',{},{cmd:'pin',id,on:true,epoch:1});
 const limit=(revision,hours)=>control(store.db,'owner',{cmd:'limit',uid:'a',feature:'send',hours,revision});
 await run(file('channel-activity.sql').match(/CREATE TABLE dm_seen[^;]+/)[0]);
 await run(file('channel-activity.sql').match(/CREATE TABLE dm_hearts[^;]+/)[0]);
 await run(file('reaction-mask.sql').match(/ALTER TABLE dm_hearts[^;]+/)[0]);
 await post(1);await pin();await pin();
 const seen=()=>dispatch(store,()=>{},{uid:'b',parent:'bb',parentPub:'y',device:'bb',pub:'y',at:10},{op:'dmAction',room:'dm',cmd:'seen',epoch:1,id});
 assert.equal((await seen()).cursor,1);
 assert.equal((await seen()).cursor,undefined);
 assert.equal((await run('SELECT * FROM dm_seen')).length,1);
 const pull={after:1,epoch:1};
 store.reset();
 const baseline=await invoke('pull',{},pull);
 const baselineRead=store.reads;
 store.reset();
 const compact=await invoke('pull',{},{...pull,rc:1});
 assert.deepEqual(baseline.reads,[{uid:'b',seq:1}]);
 assert.deepEqual(compact.rc,[0,1]);
 assert.deepEqual({...compact,rc:undefined,reads:baseline.reads},{...baseline,rc:undefined});
 assert.equal(store.reads,baselineRead);
 assert.equal(store.writes,0);
 const bytes=value=>Buffer.byteLength(JSON.stringify(value));
 const beforeBytes=bytes(baseline),afterBytes=bytes(compact)+bytes({...pull,rc:1})-bytes(pull);
 assert.ok(afterBytes<beforeBytes);
 console.log('DM receipt transfer including request overhead',beforeBytes,afterBytes,'D1 rows',store.reads,store.writes);
 console.log('DM seen and duplicate OK');
 assert.equal((await run('SELECT * FROM next_dm_pins')).length,1);
 await limit(0,1);await assert.rejects(()=>limit(0,0));await assert.rejects(()=>post(2),/feature restricted/);
 await limit(1,0);await post(2);
 await run("UPDATE events SET wire='' WHERE seq=1");
 assert.equal((await run('SELECT * FROM next_dm_pins')).length,0);
 await assert.rejects(pin);
 const servers=['srv/'+crypto.randomUUID()];
 await invoke('folder',{id:'one',on:false,name:'テスト',color:'#ab1234',servers});
 await invoke('folder',{id:'one',on:true});
 assert.deepEqual(JSON.parse((await run('SELECT definition FROM next_folders'))[0].definition).servers,servers);
 assert.equal((await run('SELECT collapsed FROM next_folders'))[0].collapsed,1);
 assert.equal((await invoke('rename',{previous:'alice',name:'bob'})).error,'changed');
 await invoke('rename',{previous:'alice',name:'alice2'});
 assert.equal((await run("SELECT name FROM handles WHERE uid='a'"))[0].name,'alice2');
 const relation=(action,room='dm')=>invoke('relation',{peer:'b',action,room});
 await assert.rejects(()=>relation('remove','old'));
 assert.equal((await run('SELECT * FROM friends')).length,1);
 let attempted=false;
 const staleSend=()=>dispatch({...store,run,write:()=>{attempted=true}},()=>{},base,{op:'send',room:'dm',event:{kind:'post',room:'dm'}});
 await relation('remove');
 await assert.rejects(staleSend);assert.equal(attempted,false);
 assert.equal((await run('SELECT * FROM access')).length,0);
 await assert.rejects(()=>invoke('pull',{},{after:0,epoch:1}));
 await assert.rejects(()=>invoke('pull',{},{after:0,epoch:1,rc:1}));
 for(const [feature,sql] of [
  ['friend',"INSERT INTO friends VALUES('attempt','a','b','pair','',NULL)"],
  ['invite',"INSERT INTO guild_invites VALUES('missing','b','a','ticket',unixepoch()+60)"]
 ]){
  await run("INSERT INTO next_limits VALUES('a',?,unixepoch()+60)",feature);
  await assert.rejects(()=>run(sql),/feature restricted/);
 }
 await run("UPDATE next_limits SET until=unixepoch()-1");
 await run("INSERT INTO friends VALUES('attempt','a','b','pair','',NULL)");
 await run("DELETE FROM friends");
 await run("INSERT INTO friends VALUES('pending','b','a',?,'',NULL)",JSON.stringify(['a','b']));
 assert.equal((await invoke('rename',{previous:'alice2',name:'alice3'})).error,'changed');
 await relation('block');assert.equal((await run('SELECT * FROM blocks')).length,1);
 await relation('unblock');assert.equal((await run('SELECT * FROM friends')).length,0);
 console.log('contacts, stale actions, folders, pin deletion, send restrictions passed');
});
