import {channelFiles} from '../channel-files.mjs';
import {erase} from '../erase.mjs';
import {isolated} from '../fixture.mjs';
import {dispatch} from '../direct-core.mjs';
import {control} from '../control.mjs';
import {authorize} from '../authority.mjs';
import {storageAction} from '../storage-actions.mjs';
import {inspectStorage} from '../storage-inspection.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const file=f=>readFileSync(f,'utf8');
await isolated(async(store,mf,restart)=>{
 const schema=file('direct.sql').slice(file('direct.sql').indexOf('CREATE TABLE handles'))+'\n'+['guild','channel','channel-activity','channel-files','reaction-mask','direct-archive','direct-history','dm-retention'].map(f=>file(f+'.sql')).join('\n');
 for(const sql of schema.split(/;\s*(?=ALTER |CREATE |$)/).filter(x=>x.trim()))await store.run(sql);
 const run=(...args)=>store.run(...args);
 for(const sql of [
 "INSERT INTO users(uid) VALUES('a'),('b')",
 "INSERT INTO devices(id,uid,pub) VALUES('aa','a','x'),('bb','b','y'),('cc','a','z')",
 "INSERT INTO handles VALUES('a','alice','aa'),('b','bob','bb')",
 "INSERT INTO rooms(id,epoch,frozen) VALUES('dm/multi/test',1,0)",
 "INSERT INTO members(room,uid,role,since) VALUES('dm/multi/test','a','member',1),('dm/multi/test','b','member',1)",
 "INSERT INTO friends VALUES('dm/multi/test','a','b','[\"a\",\"b\"]','','yes')",
 "INSERT INTO links VALUES('dm/multi/test','a','cc','{}',NULL)"
 ])await run(sql);
 const base={uid:'a',device:'aa',pub:'x',parent:'aa',parentPub:'x',at:10};
 const id=crypto.randomUUID();
 const post=(n)=>run("INSERT INTO events(room,seq,raw_id,actor,epoch,kind,target,wire) VALUES('dm/multi/test',?,?,'a',1,'post','','cipher')",n,n===1?id:crypto.randomUUID());

 const actor={...base,at:Math.floor(Date.now()/1000)},body={confirmation:'アカウントを削除'};
 await post(1);
 await assert.rejects(()=>erase(store,base,body));
 await assert.rejects(()=>erase(store,actor,{}));
 assert.equal((await erase(store,actor,body,true)).error,'deletion-operator');
 await run("INSERT INTO rooms VALUES('srv/test',NULL,1,0)");
 await run("INSERT INTO members VALUES('srv/test','a','member',1)");
 assert.equal((await erase(store,actor,body)).error,'deletion-server-membership');
 await run("DELETE FROM members WHERE room='srv/test'");
 await run("UPDATE events SET wire=? WHERE seq=1",JSON.stringify({device:'aa'}));
 const room='dm/multi/test';
 const reader={uid:'b',device:'bb',pub:'y',at:10};
 const mediaKv=await mf.getKVNamespace('MEDIA');
 const trial=await channelFiles(store,mediaKv,false,true,{thumbnails:true});
 await assert.rejects(trial.put(base,room,id,0,-1,new ArrayBuffer(33)),/denied/);
 const original=new ArrayBuffer(100);
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',original)).toString('hex');
 assert.equal(await trial.status(base,room,id,0,0,digest),false);
 await trial.put(base,room,id,0,0,original);
 assert.equal(await trial.status(base,room,id,0,0,digest),true);
 await assert.rejects(trial.status(reader,room,id,0,0,digest),/denied/);
 assert.equal(await trial.get(reader,room,id,0,-1,true),null);
 const duringCutoff=await channelFiles(store,{
  async get(...args){
   const bytes=await mediaKv.get(...args);
   await run('UPDATE users SET cutoff=? WHERE uid=?',reader.at,reader.uid);
   return bytes;
  }
 },false,true,{thumbnails:true});
 await assert.rejects(duringCutoff.get(reader,room,id,0,0),/denied/);
 for(const part of [0,-1])await assert.rejects(trial.get(reader,room,id,0,part,true),/denied/);
 assert.equal((await trial.get({...reader,at:reader.at+1},room,id,0,0)).byteLength,100);
 assert.equal((await trial.get(base,room,id,0,0)).byteLength,100);
 await run('UPDATE users SET cutoff=0 WHERE uid=?',reader.uid);
 await trial.put(base,room,id,0,-1,new ArrayBuffer(33));
 assert.equal((await trial.get(reader,room,id,0,-1)).byteLength,33);
 await run("UPDATE devices SET revoked=1 WHERE id='bb'");
 for(const part of [0,-1])await assert.rejects(trial.get(reader,room,id,0,part),/denied/);
 await run("UPDATE devices SET revoked=0 WHERE id='bb'");
 const adminFlags={readStorage:true,deleteStorage:true,deleteMessages:true};
 const [entry]=(await inspectStorage(store.db,{op:'list',kind:'attachment'},adminFlags)).entries;
 assert.equal(entry.bytes,133);
 assert.equal(entry.expiresAt,null);
 const deletes=await storageAction(store.db,'operator',null,adminFlags,{
  op:'delete',reference:entry.actions.reference,reason:'thumbnail test cleanup',requestId:crypto.randomUUID(),
 });
 assert.equal(deletes.cleanupTags.length,2);
 await assert.rejects(trial.status(base,room,id,0,0,digest),/denied/);
 for(const part of [0,-1])await assert.rejects(trial.get(reader,room,id,0,part),/denied/);
 await trial.sweep(deletes.cleanupTags);
 assert.equal((await mediaKv.list()).keys.length,0);
 console.log('DM thumbnail and original share device revocation, console deletion and KV cleanup');

 await run("UPDATE rooms SET frozen=0 WHERE id=?",room);
 const interruptedPost=crypto.randomUUID();
 await run("INSERT INTO events(room,seq,raw_id,actor,epoch,kind,target,wire) VALUES(?,3,?,'a',1,'post','',?)",
  room,interruptedPost,JSON.stringify({device:'aa'}));
 await run("INSERT INTO channel_parts VALUES('dm/multi/test','p',0,0,'tag',unixepoch()+600,1,20)");
 const delayed=new Set();
 const interrupted=await channelFiles(store,{
  async put(tag){
   assert.deepEqual((await erase(store,actor,body)).peers,['b']);
   delayed.add(tag);
  },async delete(tag){delayed.delete(tag)}
 },false,true);
 await assert.rejects(()=>interrupted.put(base,room,interruptedPost,0,0,new ArrayBuffer(64)),/denied/);
 assert.equal(delayed.size,0);
 assert.equal((await run("SELECT count(*) n FROM team_cleanup"))[0].n,0);
 assert.equal((await run("SELECT * FROM handles"))[0].uid,'b');
 for(const t of ['events','friends','members','channel_parts'])assert.equal((await run('SELECT * FROM '+t)).length,0);
 assert.equal((await run("SELECT tag FROM next_erase_files WHERE tag='tag'"))[0].tag,'tag');
 assert.deepEqual(await run("SELECT id FROM rooms WHERE id LIKE 'dm/%'"),[]);
 assert.deepEqual(await run("SELECT id FROM devices WHERE uid='a'"),[]);
 const objects=new Set();
 for(let i=0;i<18;i++){
  objects.add('part'+i);
  await run("INSERT INTO next_erase_files VALUES('a',?,unixepoch()+600)",'part'+i);
 }
 const bad=await channelFiles(store,{delete:async()=>{throw Error('network')}},false,true);
 await assert.rejects(()=>bad.eraseBatch('a'),/network/);
 const files=await channelFiles(store,{delete:async k=>objects.delete(k)},false,true);
 assert.ok(await files.eraseBatch('a'));
 assert.equal(await files.eraseBatch('a'),false);
 assert.equal(objects.size,0);
 assert.deepEqual(await run("SELECT * FROM next_erase_files"),[]);
 let reads=0,writes=0,queries=0;
 const measured={prepare:sql=>({bind:(...args)=>({all:async()=>{
  const result=await store.db.prepare(sql).bind(...args).all();
  reads+=result.meta.rows_read;
  writes+=result.meta.rows_written;
  queries++;
  return result;
 }})})};
 const page=(cursor,kind)=>control(measured,'admin',{cmd:'storage',data:{op:'list',cursor,kind}});
 for(let i=0;i<31;i++)await run("INSERT INTO channel_parts VALUES('test',?,0,0,'opaque',unixepoch()+500,1,30)",String(i));
 await run("INSERT INTO channel_parts VALUES('test','0',0,1,'extra',unixepoch()+500,1,20)");
 const first=await page(),last=await page(first.next);
 assert.equal(first.entries[0].bytes,50);assert.equal(first.entries.length,30);
 assert.equal(last.next,null);assert.equal(last.entries.length,1);
 assert.equal(new Set([...first.entries,...last.entries].map(x=>x.id)).size,31);
 const image='data:image/webp;base64,YWJjZA==';
 await run("INSERT INTO next_profiles VALUES('b',1,?)",JSON.stringify({avatarUrl:image,bannerUrl:image}));
 await run("INSERT INTO server_art VALUES('srv/fixture','e0','e','b','wave','','','image/webp','YWI='),('srv/fixture','s0','s','b','wave','','','image/webp','YQ==')");
 await run("INSERT INTO servers(id,owner) VALUES('srv/fixture','b')");
 await run("INSERT INTO guilds(id,title,icon) VALUES('srv/fixture','fixture',?)",image);
 reads=writes=queries=0;
 const mixed=await page(),mixedLast=await page(mixed.next);
 console.log('storage two mixed pages queries, rows read, written',queries,reads,writes);
 assert.equal(writes,0);
 assert.deepEqual(mixed.entries.slice(0,5).map(({kind,bytes})=>[kind,bytes]),[['avatar',4],['banner',4],['serverIcon',4],['emoji',2],['sticker',1]]);
 assert.equal(mixed.entries[0].expiresAt,null);
 assert.equal(new Set([...mixed.entries,...mixedLast.entries].map(x=>x.id)).size,36);
 assert.doesNotMatch(JSON.stringify(mixed),/YWJjZA==|image\/webp|opaque/);
 const byKind=kind=>page(undefined,kind);
 reads=writes=queries=0;
 assert.equal((await byKind('banner')).entries.length,1);
 assert.equal(queries,1);
 assert.equal(writes,0);
 console.log('storage banner refresh rows read, written',reads,writes);
 await assert.rejects(()=>byKind('unknown'),/invalid/);
 await assert.rejects(()=>control(store.db,'admin',{cmd:'storage',data:{op:'list',kind:'banner',cursor:mixed.next}}),/invalid/);
 await run("UPDATE next_profiles SET profile=json_remove(profile,'$.bannerUrl') WHERE uid='b'");
 assert.equal((await byKind('banner')).entries.length,0);
 assert.equal((await byKind('avatar')).entries.length,1);
 const flags={readStorage:true,openStorage:true,deleteStorage:true,deleteMessages:true};
 const list=async kind=>(await inspectStorage(measured,{op:'list',kind},flags)).entries;
 const avatar=(await list('avatar'))[0].actions.reference;
 const imageAction={op:'open',reference:avatar};
 const deleteAction={op:'delete',reference:avatar,reason:'test cleanup',requestId:crypto.randomUUID()};
 await assert.rejects(()=>authorize(store.db,'operator',Math.floor(Date.now()/1000),{active:{booleanValue:true},readStorage:{booleanValue:true}},{cmd:'storage',data:imageAction}),/access/);
 await assert.rejects(()=>storageAction(store.db,'operator',null,{readStorage:true},imageAction),/access/);
 await assert.rejects(()=>storageAction(store.db,'operator',null,{readStorage:true,openStorage:true},deleteAction),/access/);
 assert.equal((await storageAction(store.db,'operator',null,flags,imageAction)).base64,'YWJjZA==');
 const attachment=(await list('attachment'))[0].actions.reference;
 await assert.rejects(()=>storageAction(store.db,'operator',null,flags,{op:'open',reference:attachment}),/access/);
 await assert.rejects(()=>storageAction(store.db,'operator',null,{...flags,deleteMessages:false},{...deleteAction,reference:attachment}),/access/);
 await run("UPDATE next_profiles SET version=2 WHERE uid='b'");
 await assert.rejects(()=>storageAction(store.db,'operator',null,flags,deleteAction),/changed/);
 assert.equal((await byKind('avatar')).entries.length,1);
 const current={...deleteAction,reference:(await list('avatar'))[0].actions.reference};
 await storageAction(store.db,'operator',null,flags,current);
 await storageAction(store.db,'operator',null,flags,current);
 assert.equal((await byKind('avatar')).entries.length,0);
 assert.equal((await run("SELECT count(*) n FROM next_audit WHERE action='platformStorageDeleted' AND target='b'"))[0].n,1);
 console.log('storage rights, encrypted access denial, stale selection and idempotent deletion passed');
 console.log('storage categories, byte totals, renewal and pagination passed');
 assert.ok((await erase(store,actor,body)).ok);
 await assert.rejects(()=>dispatch(store,()=>{},actor,{op:'register',name:'again'}));
 console.log('erase transaction and replay passed');
},{kvNamespaces:['MEDIA'],kvPersist:false});
