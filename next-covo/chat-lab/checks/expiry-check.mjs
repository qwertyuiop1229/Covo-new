import {isolated,client,seed,channel} from '../fixture.mjs';
import {resume,install,maintain,week,pin,pinData} from '../expiry.mjs';
import assert from 'node:assert/strict';
const room='expiry/general',users=[];
// Normal vault for active senders. Independent signing credentials for offline devices.
async function idle(uid){
 const {publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 return {session:{uid,device:crypto.randomUUID().replaceAll('-','').slice(0,22),pub:Buffer.from(await crypto.subtle.exportKey('spki',publicKey)).toString('base64url'),at:100}};
}
for(let i=0;i<30;i++)users.push(await (i<3?client:idle)('u'+i));
const phones=[];
for(const c of users)phones.push(await idle(c.session.uid));
await isolated(async store=>{
 await seed(store,users,room,59);
 for(const {session:s} of phones)await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
 assert.equal((await store.run('SELECT count(*) n FROM access WHERE room=?',room))[0].n,60);
 await install(store,room);
 const [owner,member]=users,m=await channel(room,users.concat(phones));
 const posts=[];
 for(let i=0;i<105;i++){
  const p=await m.send(0,'encrypted '+i);
  if(i===104)Object.assign(p,await owner.event(room,'post',posts[1].id,p.wire,p.id,59));
  await store.write(owner.session,p);posts.push(p);
 }
 const [first]=await store.run('SELECT posted FROM events WHERE seq=1');
 const sign=(c,id,on,v)=>crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},c.key,pinData(c.session,room,id,on,v));
 const target=posts[0].id;
 await assert.rejects(pin(store,member.session,room,target,true,0,await sign(member,target,true,0)),/denied/);
 await pin(store,owner.session,room,target,true,0,await sign(owner,target,true,0));
 await assert.rejects(pin(store,owner.session,room,target,false,0,await sign(owner,target,false,0)),/denied/);
 await store.write(owner.session,await owner.event(room,'remove',posts[2].id,'',undefined,59));
 await store.write(member.session,await member.event(room,'read',posts[3].id,'',undefined,59));
 await store.write(member.session,await member.event(room,'read',target,'',undefined,59));
 await store.run("UPDATE events SET posted=0 WHERE seq=5");
 const clock=first.posted+week;
 assert.equal((await maintain(store,room,clock-1)).expired,0);
 const offline=new Map(posts.map((p,i)=>[i+1,{...p}]));
 const result=await resume(store,phones[29].session,room,offline,clock+30*86400000);
 assert.ok(offline.get(1).pinned && offline.has(2) && !offline.has(3) && !offline.has(4));
 assert.equal(offline.size,103);
 console.log(result);assert.equal(result.expired,1);
 const live=async()=>new Set((await store.run("SELECT id FROM events WHERE kind='post' AND wire<>''")).map(e=>e.id));
 const ids=await live();
 for(const i of [0,1,4,5,104])assert.ok(ids.has(posts[i].id));
 for(const i of [2,3]){assert.ok(!ids.has(posts[i].id));await assert.rejects(store.write(owner.session,posts[i]),/denied/)}
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE kind='read'"))[0].n,1);
 await assert.rejects(store.write(member.session,await member.event(room,'read',posts[3].id,'',undefined,59)));
 store.reset();
 for(const c of users.concat(phones)){
  const rows=await store.pull(c.session,room);
  assert.equal(rows.length,50);
  const local=new Map(posts.map((p,i)=>[i+1,{...p}]));
  await resume(store,c.session,room,local,clock+30*86400000);
  assert.deepEqual(local,offline);
  assert.ok(rows.every(e=>![posts[2].id,posts[3].id].includes(e.id)||!e.wire));
 }
 console.log('60 restores including first page',store.reads,store.writes);
 const kept=await store.pull(phones[29].session,room);
 assert.equal(await m.read(59,kept[0]),'encrypted 0');
 assert.equal(await m.read(59,kept[1]),'encrypted 1');
 assert.equal(await m.read(59,kept[4]),'encrypted 4');
 const version=async()=>(await store.run('SELECT version FROM maintenance'))[0].version;
 const v=await version();assert.equal(v,3);
 await pin(store,owner.session,room,target,false,v,await sign(owner,target,false,v));
 await store.write(owner.session,await owner.event(room,'remove',posts[104].id,'',undefined,59));
 await store.write(owner.session,await m.send(0,'after expiry'));
 const next=await resume(store,owner.session,room,offline,clock+32*86400000);
 assert.equal(next.expired,2);
 assert.ok(!offline.has(1)&&!offline.has(2)&&!offline.has(105));
 await store.run('UPDATE devices SET revoked=1 WHERE id=?',phones[29].session.device);
 await assert.rejects(resume(store,phones[29].session,room,offline),/denied/);
 assert.equal(offline.size,0);
 console.log('60 device authorization checks, 60 MLS members, pin, reply, retract, age, replay passed');
});
