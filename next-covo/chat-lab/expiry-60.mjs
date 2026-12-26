import {relay,until} from './socket.mjs';
import {seed,channel} from './fixture.mjs';
import {install} from './expiry.mjs';
import assert from 'node:assert/strict';
import {encode} from '../../src/crypto/deviceKeys.ts';
import {setTimeout as pause} from 'node:timers/promises';
import {writeFileSync} from 'node:fs';
const sample=process.argv.includes('--sample');
const full=sample||process.argv.includes('--7200');
const prefix=sample?'sample-40k12':full?'full-40k8':'hour-40k4';
const hour=full||process.argv.includes('--hour');
const clients=await Promise.all(Array.from({length:60},async(_,i)=>{
 const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const session={uid:'u'+i%30,device:crypto.randomUUID().replaceAll('-','').slice(0,22),at:100,pub:encode(await crypto.subtle.exportKey('spki',publicKey))};
 const {signedBytes}=await import('./store.mjs');
 return {session,async event(room,kind,target,wire,id,epoch){
  const e={room,kind,target,wire,id:kind==='read'?session.uid+':'+target:id,epoch};
  return {...e,sig:encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,signedBytes(session,e)))};
 }};
}));
const rooms=['expiry/a','expiry/b','expiry/c'];
await relay(clients,rooms,true,async({store,open,command})=>{
 const jobs=[];
 for(const room of rooms){
  await seed(store,clients.slice(0,30),room,59);
  await store.run("INSERT INTO servers VALUES(?,?,0)",room,clients[0].session.uid);
  await store.run('UPDATE rooms SET server=? WHERE id=?',room,room);
  if(!jobs.length)for(const {session:s} of clients.slice(30))await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
  await install(store,room);
  const m=await channel(room,clients);
  const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
  const bytes=()=>peers.reduce((sum,p)=>sum+p.stats().tx+p.stats().rx,0);
  const initial=bytes(),setup=await command(room,'metrics');
  console.log(room,setup);
  jobs.push(async()=>{
   const start=performance.now();
   let count=0;
   const snapshots=[],waves=[],delays=[];
   let last=0;
   for(let i=0;i<(sample?60:hour?2400:30);i++){
    if(hour){
     await pause(Math.max(0,start+i*1500-performance.now()));
     if(!full&&performance.now()-start>=3600000)break;
     if(i%60===0){
      snapshots.push({i,elapsed:Math.round(performance.now()-start),bytes:bytes()-initial});
      console.log(room,snapshots.at(-1));
      writeFileSync(prefix+'-'+room.at(-1)+'.json',JSON.stringify(snapshots));
     }
    }
    const author=i%60;
    const e=await m.send(author,'test '+i);
    peers[author].send(e);
    await until(()=>peers.every(p=>p.events.at(-1)?.id===e.id),'delivery');
    await Promise.all(peers.map(async(p,j)=>{
     if(j!==author)assert.equal(await m.read(j,p.events.at(-1)),'test '+i);
    }));
    const pending=await Promise.all(clients.map(c=>c.event(room,'read',e.id,'',null,59)));
    const sentAt=performance.now();
    for(let j=0;j<30;j++){
     if(j===i%30)continue;
     if(i%2&&j===15)await pause(full&&i%10===9?720:350);
     peers[j].send(pending[j]);peers[j+30].send(pending[j+30]);
    }
    await until(()=>peers.every(p=>p.reads.get(e.id)?.size===29),'receipt');
    delays.push(Math.round(performance.now()-sentAt));
    if(full){
     assert.ok(peers.every(p=>p.after===peers[0].after));
     waves.push(peers[0].after-last-1);last=peers[0].after;
    }
    count++;
    if(hour)for(const p of peers){
     assert.equal(p.events.length,1);
     assert.equal(p.reads.get(e.id).has(clients[author].session.uid),false);
     p.events.length=0;p.reads.clear();p.acks.clear();
    }
   }
   if(hour&&!sample)await pause(Math.max(0,start+3600000-performance.now()));
   const ms=Math.round(performance.now()-start),sent=bytes()-initial;
   if(full)assert.equal(count,sample?60:2400);
   const talk=await command(room,'metrics');
   await pause(1200);assert.equal(bytes()-initial,sent);
   for(const p of peers){assert.deepEqual(p.errors,[]);assert.equal(p.events.length,hour?0:30)}
   const cursors=peers.map(p=>p.after);
   for(const p of peers)p.ws.terminate();
   await pause(400);
   const resumed=await Promise.all(cursors.map((seq,i)=>open(i,room,seq)));
   for(const p of resumed)assert.equal(p.events.length,0);
   if(full)writeFileSync(prefix+'-waves-'+room.at(-1)+'.json',JSON.stringify(waves));
   return {delays,head:cursors[0],room,count,initial,setup,ms,sent,talk,reopen:await command(room,'metrics'),reopenBytes:resumed.reduce((n,p)=>n+p.stats().rx+p.stats().tx,0)};
  });
 }
 const results=await Promise.all(jobs.map(fn=>fn()));
 console.log(results);writeFileSync(hour?prefix+'.json':'expiry-60.json',JSON.stringify(results,null,2));
});
