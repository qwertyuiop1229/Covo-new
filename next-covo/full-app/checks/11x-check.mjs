import {check11z} from './11z-check.mjs';
import {check11y} from './11y-archive-check.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initializeApp,deleteApp} from 'firebase-admin/app';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {isolated} from '../../chat-lab/fixture.mjs';
import {dispatch} from '../../chat-lab/direct-core.mjs';
import {importLegacyServer,readLegacyFirestoreServer} from '../import-legacy-server.mjs';

assert.match(process.env.FIRESTORE_EMULATOR_HOST??'',/^(127\.0\.0\.1|localhost):\d+$/);
const app=initializeApp({projectId:'demo-covo-11x'});
try{
 const old=getFirestore(app);
 const id='server_'+crypto.randomUUID();
 const ref=old.collection('servers').doc(id);
 const inviteCode='legacy-'+id.slice(-12);
 const now=Date.now();
 const batch=old.batch();
 batch.set(ref,{ownerId:'old-owner',name:'旧Covoの部屋',description:'説明を保存',accentColor:'#354961'});
 batch.set(ref.collection('members').doc('old-owner'),{uid:'old-owner',role:'owner',roleIds:[]});
 batch.set(ref.collection('members').doc('old-staff'),{uid:'old-staff',role:'member',roleIds:['staff'],nickname:'スタッフ'});
 batch.set(ref.collection('members').doc('old-timeout'),{uid:'old-timeout',role:'member',roleIds:[],timeoutUntil:now+300000});
 batch.set(ref.collection('roles').doc('staff'),{name:'運営補佐',position:20,hoist:true,color:'#336699',permissions:{manageServer:true,createInvites:false,sendMessages:true}});
 batch.set(ref.collection('channels').doc('private'),{name:'スタッフ限定',type:'text',accessRoleId:'staff',topic:'権限維持'});
 batch.set(ref.collection('bans').doc('old-banned'),{uid:'old-banned'});
 batch.set(ref.collection('audit').doc('event'),{actorId:'old-owner',targetId:'old-banned',action:'serverBan',at:Timestamp.fromMillis(now)});
 batch.set(old.collection('invites').doc(inviteCode),{serverId:id,createdBy:'old-owner',createdAt:Timestamp.fromMillis(now),usedCount:28,maxUses:29});
 const history=ref.collection('channels').doc('private').collection('messages');
 batch.set(history.doc('a'),{authorId:'old-staff',content:'旧履歴のテスト',createdAt:Timestamp.fromMillis(now-2000)});
 batch.set(history.doc('b'),{authorId:'old-owner',content:'返信',replyToId:'a',createdAt:Timestamp.fromMillis(now-1000)});
 const mls=ref.collection('channels').doc('private').collection('mls').doc('state').collection('events');
 batch.set(mls.doc('c'),{kind:'message',wire:'fixture-ciphertext'});
 // Model the byte export from an authorized old device separately from the encrypted Firestore event.
 const attachmentExport=old.collection('trialAttachmentExports').doc(id);
 batch.set(attachmentExport,{bytes:Buffer.from([67,79,86,79,0,255])});
 await batch.commit();
 const historic=await history.get();
 const encrypted=await mls.get();
 const posts=[...historic.docs.map(doc=>({...doc.data(),id:doc.id,createdAt:doc.data().createdAt.toMillis()})),
  ...encrypted.docs.map(doc=>({...doc.data(),id:doc.id}))];
 const source=await readLegacyFirestoreServer(old,id);
 await isolated(async store=>{
  const file=name=>readFileSync(new URL('../../chat-lab/'+name+'.sql',import.meta.url),'utf8').replace(/^--.*$/gm,'');
  const schema=file('direct').slice(file('direct').indexOf('CREATE TABLE handles'))+'\n'+['guild','channel','channel-retention','channel-replies','channel-activity','reaction-mask','channel-mls','channel-files'].map(file).join('\n');
  for(const stmt of schema.split(/;\s*(?=ALTER |CREATE |$)/).filter(s=>s.trim()))await store.run(stmt);
  const people=['owner','staff','timeout','banned','guest','guest2'];
  for(const uid of people){
   await store.run('INSERT INTO users(uid) VALUES(?)',uid);
   await store.run("INSERT INTO devices(id,uid,pub) VALUES(?,?,'test')",uid,uid);
   await store.run('INSERT INTO handles VALUES(?,?,?)',uid,uid,uid);
  }
  const accounts=new Map(people.map(uid=>['old-'+uid,uid]));
  const input={target:'test',testStore:store,source,accounts};
  await assert.rejects(importLegacyServer({...input,target:'production'}));
  await assert.rejects(importLegacyServer({...input,accounts:new Map([['old-owner','owner']])}));
  assert.deepEqual(await store.run('SELECT id FROM guilds'),[]);
  const {room,channelIds}=await importLegacyServer(input);
  const call=(uid,cmd,extra={})=>dispatch(store,()=>{}, {uid,at:100,parent:uid,device:uid,pub:'test',parentPub:'test'},{op:'guild',cmd,room,...extra});
  const write=async(uid,cmd,fields={})=>call(uid,cmd,{rev:(await call(uid,'show')).rev,...fields});
  const staff=await call('staff','show');
  assert.equal(staff.description,'説明を保存');
  assert.equal(staff.people.find(p=>p.uid==='staff').nickname,'スタッフ');
  assert.equal(staff.power.manageServer,1);
  assert.equal(staff.power.invites,0);
  assert.equal(staff.channels[0].id,channelIds.get('private'));
  assert.equal(staff.channels[0].topic,'権限維持');
  assert.equal((await call('timeout','show')).channels.length,0);
  assert.ok((await call('timeout','show')).people.find(p=>p.uid==='timeout').timeout>=now+300000);
  assert.equal((await call('staff','audit')).rows[0].action,'serverBan');
  assert.ok((await call('timeout','audit')).error);
  assert.ok((await call('staff','shareCreate')).error);
  assert.ok((await call('banned','joinShared',{code:inviteCode})).error);
  assert.equal((await call('guest','sharePreview',{code:inviteCode})).preview.serverName,'旧Covoの部屋');
  await check11y({store,room,channel:channelIds.get('private'),legacyInvite:inviteCode,call,accounts,now,posts,attachmentBytes:(await attachmentExport.get()).data().bytes});
  if(process.env.COVO_11Z_TEST==='1'){
   await store.run('DELETE FROM legacy_trial_posts');
   await check11z({store,room,channel:channelIds.get('private'),legacyInvite:inviteCode,accounts,call,now,legacyServer:id});
  }
  const race=await Promise.all(['guest','guest2'].map(uid=>call(uid,'joinShared',{code:inviteCode})));
  assert.equal(race.filter(r=>r.room===room).length,1);
  const guest=race[0].room?'guest':'guest2';
  const outsider=guest==='guest'?'guest2':'guest';
  assert.equal((await call(guest,'joinShared',{code:inviteCode})).room,room);
  const withoutOverview=Object.create(store);
  withoutOverview.readBatch=async()=>{throw Error('simulated overview outage')};
  const joined=await dispatch(withoutOverview,()=>{},
   {uid:guest,at:100,parent:guest,device:guest,pub:'test',parentPub:'test'},
   {op:'guild',cmd:'joinShared',code:inviteCode,view:true});
  assert.deepEqual(joined,{room});
  assert.equal((await call(guest,'sharePreview',{code:inviteCode})).preview.serverId,room);
  assert.ok((await call(outsider,'joinShared',{code:inviteCode})).error);
  assert.equal((await call(guest,'show')).channels.length,0);
  assert.ok((await call(guest,'audit')).error);
  const newLink=(await call('owner','shareCreate')).code;
  assert.match(newLink,/^[\da-f]{32}$/);
  assert.equal((await call('owner','shareRevoke',{code:newLink})).ok,true);
  assert.ok((await call('guest','sharePreview',{code:newLink})).error);
  const expired=(await call('owner','shareCreate')).code;
  await store.run('UPDATE guild_share_links SET expires=1 WHERE code=?',expired);
  assert.ok((await call(outsider,'joinShared',{code:expired})).error);
  const base={topic:'',category:'会話'};
  const forum=(await write('owner','channelAdd',{...base,title:'フォーラム',kind:'forum'})).created;
  assert.ok((await write('owner','channelAdd',{...base,title:'ボイス',kind:'voice'})).error);
  assert.equal((await call(guest,'show')).channels.find(c=>c.id===forum).kind,'forum');
  const gate=(await call('owner','show')).roles[0].id;
  const restricted=await write('owner','channelAdd',{...base,title:'スタッフのフォーラム',kind:'forum',gate});
  assert.ok((await call('staff','show')).channels.some(c=>c.id===restricted.created));
  assert.ok(!(await call(guest,'show')).channels.some(c=>c.id===restricted.created));
  assert.ok((await write('guest','channelAdd',{title:'トピック',parent:forum,forumTopic:true})).created);
  assert.ok((await write('guest','channelAdd',{title:'不可',parent:channelIds.get('private'),forumTopic:true})).error);
  assert.ok((await write('timeout','channelAdd',{title:'不可',parent:forum,forumTopic:true})).error);
  assert.deepEqual((await call('owner','audit')).rows.slice(0,3).map(r=>r.action),['threadCreated','channelCreated','channelCreated']);
  await assert.rejects(importLegacyServer(input));
  assert.equal((await store.run('SELECT count(*) n FROM servers WHERE id LIKE \'srv/%\''))[0].n,1);
 });
 console.log('Firestore emulator → test D1: settings, role, timeout, ban, restricted channel, shared invite race/revoke, audit and forum passed');
}finally{await deleteApp(app)}
