import {entries,openFile} from './media-file.mjs';
// Disposable test peers only. Never expose fixture state via a network endpoint.
import {install,resume} from './expiry.mjs';
import {attachStorage} from './expiry-assets.mjs';
import {isolated,client,seed,channel} from './fixture.mjs';
import {valid} from '../admission/approval.ts';
import {checkDevice} from '../admission/device-proof.ts';
import {doc,getDoc} from 'firebase/firestore';
import assert from 'node:assert/strict';
export async function labHost(env,origin){
 let release,ready;
 const done=new Promise(resolve=>release=resolve);
 const opened=new Promise(resolve=>ready=resolve);
 let media;
 const runner=isolated(async(db,mf)=>{ready({db,mf});await done},{kvNamespaces:['MEDIA'],kvPersist:false});
 const {db:store,mf}=await Promise.race([opened,runner]);
 const rooms=new Map();
 let chain=Promise.resolve();
 const serial=fn=>{const task=chain.then(fn);chain=task.catch(()=>{});return task};
 const namespace=JSON.stringify([origin,'demo-covo-40b-(default)']);
 const uploads=[];let cut=false;
 return {interrupt(){cut=true},async verifyAlbum(originals){
  const [room,g]=[...rooms].find(([,g])=>g.album);
  assert.deepEqual(uploads,[0,1,2,3,4]);
  assert.equal(g.album.texts.length,originals.length);
  for(const [i,text] of g.album.texts.entries()){
   const file=await openFile(room,text,await media.getParts(g.peer.session,room,g.album.id,i));
   assert.deepEqual(Buffer.from(await file.arrayBuffer()),Buffer.from(originals[i]));
  }
 },async close(){release();await runner},async attach(page,pin){
  let session,check;
  await page.exposeFunction('enterLab',async(token,proof,device)=>{
   const lookup=await fetch('http://127.0.0.1:9097/identitytoolkit.googleapis.com/v1/accounts:lookup?key=demo-key',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token})});
   const {users:[u]}=await lookup.json();
   assert.ok(u.emailVerified&&!u.disabled);
   const uid=u.localId;
   const auth=env.authenticatedContext(uid,{email:u.email,email_verified:true,firebase:{sign_in_provider:'password',identities:{}}}).firestore();
   let primary,old;
   const current=async()=>{
    const a=(await getDoc(doc(auth,'applications/'+uid))).data();
    assert.ok(a.email===u.email&&await valid(pin(),namespace,uid,a));
    primary=a.keys.deviceId;
    if(a.keys.deviceId===device)return a.keys.deviceSigningPublicKey;
    const b=(await getDoc(doc(auth,'secondDevice/'+uid))).data();
    assert.ok(b.email===u.email&&b.parentId===a.keys.deviceId&&b.keys.deviceId===device);
    assert.ok(await valid(b.method==='admin'?pin():a.keys.deviceSigningPublicKey,JSON.stringify(['Covo link v1',namespace,b.method,b.parentId,...(b.old?[b.old]:[])]),uid,b));
    old=b.old;return b.keys.deviceSigningPublicKey;
   };
   const pub=await current();
   assert.ok(await checkDevice(proof,token,pub));
   session={uid,device,pub,at:100,rooms:['dm/multi/expiry/'+primary,'expiry/'+primary]};
   await serial(async()=>{
    assert.equal(await current(),pub);
    if(primary===device){
     for(const room of session.rooms)if(!rooms.has(room)){
      const peer=await client('peer'+primary),pair=[peer,{session}];
      await seed(store,pair,room);await install(store,room);
      media??=await attachStorage(store,await mf.getKVNamespace('MEDIA'));
      const m=await channel(room,pair);
      rooms.set(room,{peer,m,pair,steps:[],sources:new Map(),after:0,epoch:1});
     }
     return;
    }
    const groups=session.rooms.map(r=>rooms.get(r));
    if(groups.every(g=>g?.pair[2]?.session.device===device))return;
    assert.ok(groups.every(g=>g&&g.pair[2]?.session.device===old));
    assert.equal((await store.run("SELECT count(*) n FROM rooms WHERE id IN (?,?) AND frozen=0",...session.rooms))[0].n,2);
    const rev=(await store.run('SELECT rev FROM policy'))[0].rev;
    const sql=(q,...args)=>store.db.prepare(q).bind(...args);
    const ops=[sql("INSERT INTO policy(id,rev) SELECT 1,0 WHERE (SELECT rev FROM policy WHERE id=1)<>?",rev)];
    if(old)ops.push(sql("UPDATE devices SET revoked=1 WHERE id=? AND uid=? AND revoked=0",old,uid));
    ops.push(sql("INSERT INTO devices(id,uid,pub) VALUES(?,?,?)",device,uid,pub));
    for(const [i,g] of groups.entries()){
     const room=session.rooms[i];
     const [{head}]=await store.run('SELECT head FROM room_head WHERE room=?',room);
     const next=g.epoch+(old?2:1);
     if(old)await g.m.replace(2,{session});else await g.m.add({session});
     assert.equal(g.m.snapshot(2).group.epoch,next);
     ops.push(sql("UPDATE rooms SET frozen=0,epoch=? WHERE id=? AND epoch=? AND frozen=? AND (SELECT head FROM room_head WHERE room=?)=?",next,room,g.epoch,Number(!!old),room,head),
      sql("INSERT INTO policy(id,rev) SELECT 1,0 WHERE changes()<>1"));
     g.steps.push({from:g.epoch,state:g.m.snapshot(1),after:head});
     g.after=head;g.epoch=next;
    }
    assert.equal(await current(),pub);
    await store.db.batch(ops);
   });
   check=async scope=>{const room=JSON.parse(scope)[2];assert.ok(session.rooms.includes(room)&&scope===JSON.stringify([uid,device,room])&&await current()===pub);return room};
   return session;
  });
  await page.exposeFunction('joinLab',(scope,epoch)=>serial(async()=>{
   const room=await check(scope),g=rooms.get(room);
   const i=g.pair.findIndex(c=>c.session.device===session.device);
   assert.ok(i>0);
   const [grant]=await store.run("SELECT epoch FROM access WHERE room=? AND device=? AND frozen=0 AND uid=? AND pub=?",room,session.device,session.uid,session.pub);
   assert.equal(grant.epoch,g.epoch);
   if(epoch===g.epoch)return null;
   if(epoch==null)return {state:g.m.snapshot(i),after:g.after};
   const steps=g.steps.filter(s=>s.from>=epoch);
   assert.ok(i===1&&steps[0]?.from===epoch);
   return {steps};
  }));
  await page.exposeFunction('labPull',async(scope,after)=>{
   const room=await check(scope);
   return (await store.pull(session,room,after)).map(e=>({...e,source:rooms.get(room).sources.get(e.id)}));
  });
  await page.exposeFunction('labValidate',async(scope,lines)=>{
   const cache=new Map(lines.map(([seq,id])=>[seq,{id}]));
   await resume(store,session,await check(scope),cache);
   return [...cache.keys()].map(seq=>[seq,false]);
  });
  await page.exposeFunction('mediaLab',async(scope,op,id,i,part,thumb,n,digest)=>{
   const room=await check(scope);
   if(op==='progress')return media.progress(session,room,id,i);
   const bytes=Uint8Array.from(part).buffer,t=thumb?Uint8Array.from(thumb).buffer:undefined;
   if(op==='part')return media.putPart(session,room,id,i,n,bytes,digest,t);
   await media.upload(session,room,id,i,bytes,t);
   uploads.push(i);
   if(cut&&i===2){cut=false;throw Error('ack lost')}
  });
  await page.exposeFunction('commitLab',(scope,e)=>serial(async()=>{
   const room=await check(scope);assert.equal(room,e.room);
   const {peer,m}=await rooms.get(room);
   const before=(await store.run('SELECT head FROM room_head WHERE room=?',room))[0].head;
   const seq=await store.write(session,e);
   if(seq<=before)return;
   rooms.get(room).sources.set(e.id,session.device);
   const line=await m.read(0,{...e,seq,actor:session.uid});
   const texts=entries(line);
   if(texts.length){assert.ok(!rooms.get(room).album);rooms.get(room).album={id:e.id,texts}}
   await store.write(peer.session,await m.send(0,texts.length?'画像の投稿を受信':'受信 '+line));
  }));
 }};
}
