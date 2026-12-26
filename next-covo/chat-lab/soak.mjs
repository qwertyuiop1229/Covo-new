import {relay,until} from './socket.mjs';
import {client,seed,channel} from './fixture.mjs';
import {writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';

const timed=process.argv.includes('--timed');
const rooms=['red/general','blue/general','green/general'],n=20,count=process.argv.includes("--hour")?2400:120;
const clients=[];
for(let i=0;i<n;i++)clients.push(await client('u'+i));
const models=await Promise.all(rooms.map(room=>channel(room,clients)));
const percentile=(list,p)=>[...list].sort((a,b)=>a-b)[Math.ceil(list.length*p)-1];
await relay(clients,rooms,true,async({open,store,command})=>{
 const jobs=[];
 for(const [idx,room] of rooms.entries()){
  await seed(store,clients,room);
  const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
  const bytes=()=>peers.reduce((v,p)=>v+p.stats().rx+p.stats().tx,0);
  const opening=bytes(),setup=await command(room,'metrics');
  jobs.push(async()=>{
   const media=models[idx],begin=performance.now(),received=[],complete=[];
   let tx=0,restore=0,restoreCount=0;
   const ids=[],snapshots=[];
   for(let k=0;k<count;k++){
    const i=k%n,body='test '+idx+' '+k;
    const msg=await media.send(i,body);ids.push(msg.id);
    const readers=clients.map((_,j)=>j).filter(j=>j!==i);
    const receipts=await Promise.all(readers.map(j=>clients[j].event(room,'read',msg.id,'',undefined,n-1)));
    const start=bytes(),t=performance.now();
    peers[i].send(msg);
    await until(()=>peers.every(p=>p.events.at(-1)?.id===msg.id),'message');
    received.push(performance.now()-t);
    for(const j of readers)assert.equal(await media.read(j,peers[j].events.at(-1)),body);
    const group=k%10===9?1:k%2===0?19:5;
    const startRead=performance.now();
    for(let j=0;j<19;j+=group){
     if(timed&&j)await pause(Math.max(0,startRead+j*40-performance.now()));
     const end=Math.min(j+group,19);
     for(let r=j;r<end;r++)peers[readers[r]].send(receipts[r]);
     if(!timed||end===19)await until(()=>peers.every(p=>p.reads.get(msg.id)?.size===end),'reads');
    }
    for(const p of peers)for(const j of readers)assert.ok(p.reads.get(msg.id).has(clients[j].session.uid));
    complete.push(performance.now()-t);tx+=bytes()-start;
    for(const p of peers)assert.deepEqual(p.errors,[]);
    if(k%120===39||k%120===79){
     const j=idx,old=peers[j],after=old.after;
     old.ws.terminate();peers[j]=await open(j,room,after);
     const fresh=peers[j];
     assert.equal(fresh.events.length,0);
     restore+=fresh.stats().rx+fresh.stats().tx;restoreCount++;
    }
    if(k%120===119){
     const delta=await command(room,'metrics');
     console.log(room,k+1,Math.round(performance.now()-begin),delta);
     snapshots.push(delta);
    }
    await pause(Math.max(0,begin+(k+1)*1500-performance.now()));
   }
   for(const [j,p] of peers.entries())assert.deepEqual(p.events.map(e=>e.id),ids.slice(j===idx?count-40:0));
   const idle=bytes();await pause(1500);assert.equal(bytes(),idle);
   return {room,count,ms:performance.now()-begin,opening,setup,tx,restore,restoreCount,snapshots,metrics:snapshots.reduce((a,d)=>({reads:a.reads+d.reads,writes:a.writes+d.writes,sockets:d.sockets}),{reads:0,writes:0}),
    deliveryP50:percentile(received,.5),deliveryP95:percentile(received,.95),readP50:percentile(complete,.5),readP95:percentile(complete,.95)};
  });
 }
 const results=await Promise.all(jobs.map(job=>job()));
 const size=(await store.db.prepare('SELECT 1').all()).meta.size_after;
 results[0].databaseBytes=size;
 writeFileSync(`soak-40j-${timed?'timed':'serial'}-${count}.json`,JSON.stringify(results,null,2)+'\n');console.log(JSON.stringify(results));
});
