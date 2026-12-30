import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {NextPush,desktopArrivals} from '../../chat-lab/next-push.ts';

const lab=new URL('../../chat-lab/',import.meta.url);
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('package.json',lab))('miniflare');
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',modules:true,compatibilityDate:'2026-11-01',
 script:'export default {fetch(){return new Response(null,{status:403})}}',d1Databases:['LAB'],durableObjectsPersist:false}));
const subscribers=new DatabaseSync(':memory:');
try{
 const d1=await mf.getD1Database('LAB');
 const schema=['direct','guild','channel','channel-retention','channel-activity'].map(name=>readFileSync(new URL(name+'.sql',lab),'utf8')).join('\n').replace(/^--.*$/gm,'');
 await d1.batch(schema.split(/;\s*(?=ALTER |CREATE |DROP |INSERT INTO policy|$)/).filter(q=>q.trim()).map(q=>d1.prepare(q)));
 const setup=[
  "INSERT INTO users(uid) VALUES('u'),('p')",
  "INSERT INTO devices(id,uid,pub) VALUES('sender','p','z')",
  "INSERT INTO servers(id,owner) VALUES('srv/1','p'),('chn/1','p')",
  "INSERT INTO guilds(id,title) VALUES('srv/1','general'),('chn/1','child')",
  "INSERT INTO team_channels VALUES('chn/1','srv/1',NULL)",
  "INSERT INTO rooms(id,server,epoch) VALUES('chn/1','chn/1',1),('dm/1',NULL,1)",
  "INSERT INTO members VALUES('chn/1','u','member',1),('dm/1','u','member',1),('dm/1','p','member',1)",
  "INSERT INTO channel_keys VALUES('sender','p',0,'z','c',0)",
  "INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(1,'dm/1','post','p',1,'post','','body')"
 ];
 for(const sql of setup)await d1.prepare(sql).run();
 let reads=0,writes=0,queries=0;
 const db={prepare:sql=>({bind:(...args)=>({all:async()=>{
  const result=await d1.prepare(sql).bind(...args).all();
  reads+=result.meta.rows_read;writes+=result.meta.rows_written;queries++;
  return result;
 }})})};
 const tasks=[],state={storage:{sql:{exec:(sql,...args)=>{
  const rows=subscribers.prepare(sql).all(...args);
  return {toArray:()=>rows};
 }}},waitUntil:task=>tasks.push(task)};
 const push=new NextPush(state,db);
 const endpoint='https://fcm.googleapis.com/fcm/send/1234567890123456';
 const settings=(op,data)=>push.settings('u','d1',{op,endpoint,...data});
 const boxes={};
 for(let n=1;n<=6;n++){
  const device='d'+n;
  await d1.prepare("INSERT INTO devices(id,uid,pub) VALUES(?,'u',?)").bind(device,device).run();
  await d1.prepare("INSERT INTO channel_keys VALUES(?,'u',?,?,?,0)").bind(device,n-1,device,device).run();
  boxes[device]=device;
  if(n!==2&&n!==6)continue;
  if(n===2)await d1.prepare("INSERT INTO handles VALUES('u','user','d1'),('p','peer','sender')").run();
  await d1.prepare("INSERT OR REPLACE INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig) VALUES('chn/1',1,'post',2,'sender','body',?,'sig')").bind(JSON.stringify(boxes)).run();
  for(const mode of ['web','desktop','linked','lost']){
   push.purge('u');
   if(mode!=='desktop')await settings('save',{prefs:{quiet:false,dm:true,group:true,muted:[]}});
   if(mode==='linked'||mode==='lost'){
    const {token}=await settings('desktopOffer');
    assert.ok((await push.settings('u','d2',{op:'desktopPair',token})).paired);
   }
   let sent=0,arrived=0;
   push.send=async()=>{sent++;return true};
   const socket={readyState:1,deserializeAttachment:()=>({uid:'u',device:'d2',at:100,desktop:true}),send:value=>{
    arrived++;
    const {receipt}=JSON.parse(value).desktopArrival;
    if(mode==='linked')push.acknowledge(receipt,socket);
   }};
   reads=writes=queries=0;
   for(const room of ['dm/1','chn/1']){
    const issue=push.schedule(room,1,['u']);
    await desktopArrivals(db,mode==='web'?[]:[socket],room,1,['u'],issue);
   }
   await Promise.all(tasks.splice(0));
   assert.equal(sent,mode==='web'||mode==='lost'?2:0);
   assert.equal(arrived,mode==='web'?0:2);
   assert.equal(writes,0);
   assert.equal(queries,mode==='lost'?4:2);
   assert.ok(reads<=(mode==='lost'?52:28),'Check for unnecessary lookups across devices');
   console.log(JSON.stringify({devices:n,mode,queries,reads,writes,sent,arrived}));
  }
 }
 await d1.prepare("UPDATE members SET role='out' WHERE room='chn/1' AND uid='u'").run();
 await d1.prepare("INSERT INTO members VALUES('chn/1','p','owner',1)").run();
 for(const count of [1,10,29]){
  const statements=[];
  for(let i=0;i<count;i++){
   const uid='m'+i;
   if(boxes[uid])continue;
   boxes[uid]=uid;
   statements.push(d1.prepare("INSERT INTO users(uid) VALUES(?)").bind(uid),
    d1.prepare("INSERT INTO devices(id,uid,pub) VALUES(?,?,?)").bind(uid,uid,uid),
    d1.prepare("INSERT INTO handles VALUES(?,?,?)").bind(uid,uid,uid),
    d1.prepare("INSERT INTO members VALUES('chn/1',?,'member',1)").bind(uid),
    d1.prepare("INSERT INTO channel_keys VALUES(?,?,0,?,?,0)").bind(uid,uid,uid,uid));
  }
  await d1.batch(statements);
  await d1.prepare("UPDATE channel_posts SET boxes=? WHERE room='chn/1'").bind(JSON.stringify(boxes)).run();
  const users=Array.from({length:count},(_,i)=>'m'+i);
  for(const online of new Set([1,count])){
   const delivered=new Set();
   const sockets=users.slice(0,online).map(uid=>({readyState:1,deserializeAttachment:()=>({uid,device:uid,at:100,desktop:true}),send:()=>delivered.add(uid)}));
   reads=writes=queries=0;
   await desktopArrivals(db,sockets,'chn/1',1,users);
   assert.equal(delivered.size,online);
   assert.equal(queries,1);
   assert.equal(writes,0);
   assert.ok(reads<=online*15+5,'Avoid increasing the original group fanout cost');
   console.log(JSON.stringify({count,online,queries,reads,writes}));
  }
 }
}finally{subscribers.close();await mf.dispose()}
