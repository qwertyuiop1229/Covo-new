import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from '../fixture.mjs';
import {channelFiles} from '../channel-files.mjs';
import {dispatch} from '../direct-core.mjs';
import {registerChannelKey} from '../channel.mjs';
import {sealPost,openPost,rewrapPage} from '../channel-crypto.mjs';
import {encode} from '../../src/crypto/deviceKeys.ts';
const src=name=>readFileSync(name+'.sql','utf8');
const room='srv/'+crypto.randomUUID();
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

 const a=await make('owner'),phone=await make('owner',a),other=await make('other');
 for(const x of [a,other]){
  await run('INSERT INTO users(uid) VALUES(?)',x.s.uid);
  await run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',x.s.device,x.s.uid,x.s.pub);
  await run('INSERT INTO handles VALUES(?,?,?)',x.s.uid,x.s.uid,x.s.device);
  await registerChannelKey(store,x.s);
 }
 await api(a,'create',{title:'一般'});
 const initial=await api(a,'history');
 const post=await a.seal(initial,'端末追加前の投稿');
 await api(a,'publish',{post,epoch:initial.epoch});
 assert.equal((await api(a,'history')).page.length,1);
 const objects=new Map();
 const media=await channelFiles(store,{
  async put(tag,data,options){assert.equal(options.expiration,undefined);objects.set(tag,data)},
  async get(tag){return objects.get(tag)},
  async delete(tag){objects.delete(tag)}
 },true,false,{thumbnails:true});
 const parts=[0,-1];
 for(const part of parts)await media.put(a.s,room,post.id,0,part,new ArrayBuffer(128+part));
 await run('UPDATE channel_posts SET posted=unixepoch()-345600 WHERE room=? AND id=?',room,post.id);
 const events=[];
 const list=x=>dispatch(store,(...args)=>events.push(args),x.s,{op:'list',channels:true});
 await list(phone);
 const sync=x=>dispatch(store,(...args)=>events.push(args),x.s,{op:'channel',cmd:'syncHistory'});
 assert.equal((await sync(phone)).pending,true);
 assert.deepEqual((await sync(phone)).sources,[a.s.device]);
 const login=x=>dispatch(store,()=>{},x.s,{op:'list',channels:true,syncHistory:true});
 assert.equal((await login(phone)).historyPending,true);
 assert.deepEqual((await dispatch(store,()=>{},a.s,{op:'list',channels:true,syncHistory:true})).historyTargets,[phone.s.device]);
 assert(events.some(e=>e[1]==='channel-sync/'+phone.s.device));
 assert.deepEqual((await list(a)).historyTargets,[phone.s.device]);
 assert.equal((await api(phone,'history')).page.length,0);
 for(const part of parts)await assert.rejects(media.get(phone.s,room,post.id,0,part),/denied/);
 const send=fields=>dispatch(store,(...args)=>events.push(args),a.s,{op:'channel',cmd:'handoff',target:phone.s.device,...fields});
 store.reset();
 assert.deepEqual((await send({})).rooms,[room]);
 const batch=await send({room});
 assert.equal(batch.page.length,1);
 assert(!batch.page[0].body);
 const items=await rewrapPage(room,batch.page,a.keys,a.agreement,phone.s.device,batch.agreement);
 assert.equal((await send({room,items,target:other.s.device})).written,0);
 assert.equal((await send({room,items})).written,1);
 console.log('One-post transfer including one denied cross-user write',store.reads,store.writes,JSON.stringify(batch).length,JSON.stringify(items).length);
 assert.equal((await send({room,items})).written,0);
 assert.deepEqual((await send({})).rooms,[]);
 assert.equal((await login(phone)).historyPending,undefined);
 assert.equal((await login(a)).historyTargets,undefined);
 const view=await api(phone,'history');
 assert.equal(await phone.open(view.page[0]),'端末追加前の投稿');
 for(const part of parts){
  assert.equal((await media.get(phone.s,room,post.id,0,part)).byteLength,128+part);
  await assert.rejects(media.get(other.s,room,post.id,0,part),/denied/);
 }
 const seq=view.page[0].seq;
 for(const [bit,on,expected] of [[2,true,2],[4,true,6],[2,false,4],[4,false,0]]){
  const activity=await api(phone,'like',{seq,bit,on,epoch:view.epoch});
  assert(!activity.error);
  assert.equal((await run('SELECT coalesce(sum(mask),0) n FROM channel_likes WHERE room=? AND seq=?',room,seq))[0].n,expected);
 }
 assert.equal((await api(a,'remove',{id:post.id,epoch:view.epoch,revision:view.revision})).error,undefined);
 assert.equal((await api(phone,'history')).page.length,0);
 assert.equal((await send({room,items})).written,0);
 await run('CREATE TABLE IF NOT EXISTS team_cleanup(tag TEXT PRIMARY KEY,expires INTEGER NOT NULL) WITHOUT ROWID');
 await media.clean(room,post.id);
 assert.equal(objects.size,0);
 const current=await api(a,'history');
 for(let i=0;i<65;i++){
  const entry=await a.seal(current,'履歴'+i);
  const posted=await api(a,'publish',{post:entry,epoch:current.epoch});
  assert(!posted.error);
 }
 const next=await make('owner',a);next.s.approvedSlot=2;
 await registerChannelKey(store,next.s);
 const transfer=fields=>send({room,target:next.s.device,...fields});
 store.reset();
 const first=await transfer({});
 assert.equal(first.page.length,64);assert(first.more);
 const wrapped=await rewrapPage(room,first.page,a.keys,a.agreement,next.s.device,first.agreement);
 const res=await Promise.all([transfer({items:wrapped}),transfer({items:wrapped})]);
 assert.equal(res.reduce((n,r)=>n+r.written,0),64);
 console.log('64-post transfer with concurrent duplicate commit',store.reads,store.writes,JSON.stringify(first).length,JSON.stringify(wrapped).length);
 const remaining=await transfer({before:first.page.at(-1).seq});
 assert.equal(remaining.page.length,1);
 assert.equal((await transfer({})).page.length,1);
 const last=await rewrapPage(room,remaining.page,a.keys,a.agreement,next.s.device,remaining.agreement);
 const messages=await api(next,'history');
 assert.equal(await next.open(messages.page.at(-1)),'履歴64');
 const back=page=>api(next,'history',{epoch:messages.epoch,revision:messages.revision,since:messages.since,before:page.first,cursors:'page'});
 const middle=await back(messages),oldest=await back(middle);
 const retained=[...oldest.page,...middle.page,...messages.page];
 assert.equal(retained.length,64);
 assert.deepEqual(await Promise.all(retained.map(row=>next.open(row))),Array.from({length:64},(_,i)=>'履歴'+(i+1)));
 await run('UPDATE members SET since=? WHERE room=? AND uid=?',current.epoch+1,room,a.s.uid);
 assert.equal((await transfer({items:last})).written,0);
 assert.equal((await transfer({})).page.length,0);
 await run('UPDATE members SET since=? WHERE room=? AND uid=?',current.since,room,a.s.uid);
 assert.equal((await transfer({})).page.length,1);
 await run('UPDATE channel_keys SET retired=1 WHERE device=?',next.s.device);
 assert.equal((await transfer({items:last})).written,0);
 assert.equal((await transfer({})).page.length,0);
 console.log('Multiple pages, interrupted resume, concurrent deliveries, revoked destination passed');
 console.log('Channel handoff, old message, reaction toggle, isolation, deletion, replay passed');
});
