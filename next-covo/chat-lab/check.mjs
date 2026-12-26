import assert from 'node:assert/strict';
import {isolated,channel,dm,client,seed} from './fixture.mjs';
import {encodeSecureMessageAction,decodeSecureMessageAction} from '../../src/utils/secureMessageActions.ts';
await isolated(async s=>{
 const [a,b,c,b2]=await Promise.all(['alice','bob','carol','bob'].map(client));
 const A=a.session,B=b.session,C=c.session;
 const denied=promise=>assert.rejects(promise,/denied|signature|cursor|envelope|MLS/);
 for(const room of ['lab/chat','dm/ab']){
  const direct=room.startsWith('dm/');
  await seed(s,[a,b],room);
  const m=await (direct?dm:channel)(room,[a,b]);
  const e=await m.send(0,'秘密のテスト投稿');
  await denied(s.write(B,e));
  await denied(s.write(A,{...e,wire:e.wire+'x'}));
  const retries=await Promise.all(Array.from({length:6},()=>s.write(A,e)));
  assert.equal(new Set(retries).size,1);
  const history=await s.pull(B,room);
  assert.equal(history.length,1);
  assert.ok(!JSON.stringify(history).includes('秘密のテスト投稿'));
  assert.equal(await m.read(1,history[0]),'秘密のテスト投稿');
  await denied(s.pull(C,room));
  const reply=await m.send(1,'返信');
  await s.write(B,reply);
  assert.equal(await m.read(0,(await s.pull(A,room,history[0].seq))[0]),'返信');
  const r=await b.event(room,'read',e.id);
  await s.write(B,r);
  await denied(s.write(A,await a.event(room,'read',e.id)));
  for(const on of [true,false]){
   const text=encodeSecureMessageAction({type:'reaction',target:e.id,emoji:'👍',on});
   const action=await m.send(1,text,e.id);
   await s.write(B,action);
   const stored=(await s.pull(A,room)).at(-1);
   assert.ok(!stored.wire.includes('👍'));
   assert.equal(decodeSecureMessageAction(await m.read(0,stored)).on,on);
  }
  await denied(s.write(B,await b.event(room,'remove',e.id)));
  await s.write(A,await a.event(room,'remove',e.id));
  await denied(s.write(A,e));
  await denied(s.write(B,r));
  assert.equal((await s.pull(B,room)).filter(x=>x.wire).length,1);
  assert.equal((await s.pull(B,room)).at(-1).kind,'remove');
  if(direct){
   await s.run("INSERT INTO blocks VALUES('bob','alice')");
   await denied(s.pull(A,room));await denied(s.pull(B,room));
   await denied(s.write(A,await m.send(0,'blocked')));
   await s.run('DELETE FROM blocks');
  }else{
   await denied(s.role(B,room,'alice','ban'));
   await s.role(A,room,'bob','reader');
   await denied(s.write(B,await m.send(1,'read only')));
   await s.role(A,room,'bob','member');
   await s.role(A,room,'bob','ban');
   await denied(s.pull(B,room));
   const stale=await m.send(0,'old epoch');
   await denied(s.write(A,stale));
   const epoch=await m.remove('bob');
   await s.run('UPDATE rooms SET epoch=?,frozen=0 WHERE id=? AND epoch=1 AND frozen=1',epoch,room);
   await denied(s.write(A,stale));
   const fresh=await m.send(0,'new epoch');
   await s.write(A,fresh);
   await assert.rejects(m.read(1,{...fresh,actor:A.uid}));
   assert.equal((await s.shared([A,B],room))[1],null);
  }
  console.log(room,'encrypted roundtrip + reactions + withdrawal passed');
 }
 const room='lab/pages';
 await seed(s,[a,b,c],room);
 const m=await channel(room,[a,b,c]);
 await denied(s.role(C,room,'alice','ban'));
 await s.role(A,room,'bob','mod');
 await denied(s.role(B,room,'carol','mod'));
 await s.role(B,room,'carol','reader');
 await s.role(B,room,'carol','member');
 await s.role(A,room,'bob','member');
 await denied(s.role(B,room,'carol','reader'));
 const posts=[];
 for(let i=0;i<107;i++){
  const e=await m.send(0,'line '+i);posts.push(e);
  await s.write(A,e);
 }
 let rows=[],after=0;
 for(;;){
  const page=await s.pull(B,room,after);rows.push(...page);
  if(page.length<50)break;
  after=page.at(-1).seq;
 }
 assert.deepEqual(rows.map(r=>r.id),posts.map(e=>e.id));
 for(const [i,row] of rows.entries())assert.equal(await m.read(1,row),'line '+i);
 await s.run('INSERT INTO devices VALUES(?,?,?,0)',b2.session.device,'bob',b2.session.pub);
 await assert.rejects(s.run("INSERT INTO devices VALUES('third','bob','fake',0)"),/limit/);
 await s.run('UPDATE members SET since=3 WHERE room=? AND uid=?',room,'carol');
 assert.deepEqual((await s.shared([C],room))[0],[]);
 await s.run('UPDATE members SET since=1 WHERE room=? AND uid=?',room,'carol');
 const ids=await Promise.all([b,b2].map(async x=>s.write(x.session,await x.event(room,'read',posts[0].id,'',undefined,2))));
 assert.equal(ids[0],ids[1]);
 await s.write(B,await b.event(room,'read',posts[2].id,'',undefined,2));
 assert.deepEqual((await s.pull(A,room,rows.at(-1).seq)).map(r=>r.target),[posts[0].id,posts[2].id]);
 await s.run('UPDATE users SET cutoff=100 WHERE uid=?','bob');
 await denied(s.pull(B,room));
 await s.run('UPDATE users SET cutoff=0 WHERE uid=?','bob');
 await s.run('UPDATE devices SET revoked=1 WHERE id=?',b2.session.device);
 await denied(s.pull(b2.session,room));
 const shared=await s.shared([B,b2.session],room);
 assert.equal(shared[1],null);
 assert.deepEqual(shared[0],await s.pull(B,room));
 assert.equal((await s.pull(B,room)).length,50);
 await denied(s.pull(B,room,-1));
 await denied(s.write(b2.session,await b2.event(room,'read',posts[3].id,'',undefined,2)));
 await denied(s.write(A,await m.send(0,'pending rekey')));
 await s.role(C,room,'carol','out');await denied(s.pull(C,room));
 await s.run("UPDATE users SET disabled=1 WHERE uid='bob'");
 await denied(s.pull(B,room));
 assert.equal((await s.shared([B],room))[0],null);
 await s.run("UPDATE servers SET closed=1 WHERE id='lab'");
 await denied(s.pull(A,room));
 console.log('107 messages, 3 pages, read gaps, duplicate devices, cutoff, revocation, leave, shutdown passed');
});
