import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from '../fixture.mjs';
import {dispatch} from '../direct-core.mjs';

const file=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8');
await isolated(async store=>{
 const direct=file('direct.sql');
 const schema=direct.slice(direct.indexOf('CREATE TABLE handles'))+file('guild.sql')+file('profile-details.sql');
 for(const sql of schema.split(/;\s*(?=CREATE |$)/).filter(x=>x.trim()))await store.run(sql);
 const run=(...args)=>store.run(...args);
 for(const id of ['a','b','c','x','y']){
  await run('INSERT INTO users(uid) VALUES(?)',id);
  await run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',id,id,id);
  await run('INSERT INTO handles VALUES(?,?,?)',id,id,id);
 }
 const lookup=(peer,who='a',device=who,pub=who)=>dispatch(store,()=>{},{
  uid:who,device,pub,parent:who,parentPub:device===who?pub:who,at:1
 },{op:'profileDetails',data:{peer}});
 const connect=(room,sender,recipient,welcome)=>run('INSERT INTO friends(room,sender,recipient,pair,offer,welcome) VALUES(?,?,?,?,?,?)',
  room,sender,recipient,[sender,recipient].sort().join('/'),'draft',welcome);
 await connect('dm/ab','a','b',null);
 await connect('dm/ac','a','c','old');
 await connect('dm/bc','b','c','old');
 assert.deepEqual(await lookup('b'),{error:'unavailable'});
 assert.equal((await lookup('c')).accepted,null);
 await run("UPDATE friends SET welcome='accepted' WHERE room='dm/ab'");
 const accepted=(await lookup('b')).accepted;
 assert.ok(Math.abs(Date.now()/1000-accepted)<3);
 await run("UPDATE friends SET welcome='rekeyed' WHERE room='dm/ab'");
 assert.equal((await lookup('b')).accepted,accepted);
 assert.deepEqual((await lookup('b')).friends,['c']);
 await assert.rejects(lookup('b','a','a','wrong key'));
 async function guild(room,second){
  await run('INSERT INTO servers(id,owner) VALUES(?,?)',room,'a');
  await run('INSERT INTO guilds(id,title) VALUES(?,?)',room,room);
  await run('INSERT INTO rooms VALUES(?,?,1,0)',room,room);
  await run("INSERT INTO members VALUES(?,'a','owner',1),(?,?,'member',1)",room,room,second);
 }
 await guild('srv/shared','b');
 await guild('srv/private','x');
 assert.deepEqual((await lookup('b')).servers,['srv/shared']);
 await run("UPDATE members SET role='out' WHERE room='srv/shared' AND uid='b'");
 assert.deepEqual((await lookup('b')).servers,[]);
 assert.deepEqual((await lookup('x')).friends,[]);
 assert.deepEqual(await lookup('y'),{error:'unavailable'});
 await run("INSERT INTO blocks VALUES('c','b')");
 assert.deepEqual((await lookup('b')).friends,[]);
 await run("INSERT INTO blocks VALUES('b','a')");
 assert.deepEqual(await lookup('b'),{error:'unavailable'});
 await run("DELETE FROM blocks WHERE uid='b'");
 await run("UPDATE devices SET revoked=1 WHERE id='b'");
 assert.deepEqual(await lookup('b'),{error:'unavailable'});
 await run("DELETE FROM friends WHERE room='dm/ab'");
 assert.equal((await run("SELECT accepted FROM next_friend_since WHERE room='dm/ab'")).length,0);
 console.log('Profile details honor accepted dates, old rows, membership, blocks, revoked devices, and relationship deletion.');
});
