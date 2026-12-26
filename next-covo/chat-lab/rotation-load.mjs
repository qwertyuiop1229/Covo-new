import {approve} from './swap.mjs';
import {advance,confirmDevice,sealEndpoint} from './handover.mjs';
import {installRepair} from './commit-repair.mjs';
import {isolated,seed,channel,client} from './fixture.mjs';
import {install,resume} from './expiry.mjs';
import {attachStorage} from './expiry-assets.mjs';
import {openThumb,encodeFile,openFile,resumeUpload,albumText,entries} from './media-file.mjs';
import {encode} from '../../src/crypto/deviceKeys.ts';
import {signedBytes} from './store.mjs';
import {writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const clients=await Promise.all(Array.from({length:60},async(_,i)=>{
 const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const session={uid:'u'+i%30,device:crypto.randomUUID().replaceAll('-','').slice(0,22),at:100,pub:encode(await crypto.subtle.exportKey('spki',publicKey))};
 return {session,key:privateKey,async event(room,kind,target,wire,id,epoch){
  const e={room,kind,target,wire,id,epoch};
  return {...e,sig:encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,signedBytes(session,e)))};
 }};
}));
const room='expiry/swap';
await isolated(async(store,mf)=>{
 await seed(store,clients.slice(0,30),room,59);
 for(const {session:s} of clients.slice(30))await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
 await install(store,room);await installRepair(store);
 const people=clients.slice(),log=[];
 const model=await channel(room,people.slice(),e=>log.push(e));
 const media=await attachStorage(store,await mf.getKVNamespace('MEDIA'));
 const [f,g]=await Promise.all(['u1','u2'].map(client));
 store.reset();
 async function change(i,keeper,next){
  const before=model.snapshot(0).group.epoch,old=people[i],id=crypto.randomUUID();
  await model.replace(i,next);people[i]=next;
  const keys=await Promise.all(people.map(()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])));
  const packets=await Promise.all(people.map((u,j)=>sealEndpoint(keys[j],id,room,u.session.device,model.snapshot(j))));
  const step={room,before,after:(await store.run('SELECT coalesce(max(seq),0) n FROM events'))[0].n,changes:log.slice(-2),leaves:packets.map(({device,hash})=>({device,hash}))};
  const request=await approve(keeper,old,next,(await store.run('SELECT rev FROM policy'))[0].rev,{id,rooms:[step]});
  const data={request,packages:[packets]};
  return {data,key:keys[i],proof:await confirmDevice(next,keys[i],data)};
 }

 const p=await model.send(1,'before');await store.write(people[1].session,p);
 const file=await encodeFile(room,0,new File([new Uint8Array(24*1024*1024+1)],'part.bin'));
 const first=await media.putPart(people[1].session,room,p.id,0,0,file.parts[0]);
 const unsent=await model.send(31,'pre-swap queued');
 const retained=await model.send(3,'retained queued');
 const pending=await change(31,people[1],f);
 await advance(store,pending.data);
 await assert.rejects(store.write(clients[31].session,unsent));
 await store.run("UPDATE members SET role='reader' WHERE uid='u1'");
 await advance(store,pending.data,true,pending.proof);
 await assert.rejects(media.putPart(people[1].session,room,p.id,0,1,file.parts[1],first),/denied/);
 await assert.rejects(store.pull(clients[31].session,room),/denied/);
 await assert.rejects(store.write(f.session,await model.send(31,'not allowed')),/denied/);
 await assert.rejects(store.write(clients[31].session,unsent));
 await assert.rejects(store.write(f.session,unsent));
 await assert.rejects(store.write(people[3].session,retained));
 assert.equal((await store.run("SELECT count(*) n FROM events WHERE id IN (?,?)",unsent.id,retained.id))[0].n,0);
 const msg=await model.send(0,'after');
 const seq=await store.write(people[0].session,msg);
 for(let i=1;i<60;i++){
  assert.equal((await store.pull(people[i].session,room,seq-1))[0].id,msg.id);
  assert.equal(await model.read(i,{...msg,actor:'u0',seq}),'after');
 }
 const second=await change(32,people[2],g);
 await advance(store,second.data);
 await store.run("UPDATE members SET role='ban' WHERE uid='u2'");
 await assert.rejects(advance(store,second.data,true,second.proof));
 for(const u of [g,clients[32],people[2]])await assert.rejects(store.pull(u.session,room),/denied/);
 assert.equal((await store.run('SELECT frozen FROM rooms'))[0].frozen,1);
 const result={reads:store.reads,writes:store.writes};
 console.log('60 endpoints, downgrade, stale part denied, new post x59, BAN freezes swap',result);
 writeFileSync('rotation-load9.json',JSON.stringify(result));
},{kvNamespaces:['MEDIA'],kvPersist:false});
