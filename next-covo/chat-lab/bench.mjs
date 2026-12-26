import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {initializeTestEnvironment} from '@firebase/rules-unit-testing';
import {collection,doc,getDocsFromServer,limit,orderBy,query,serverTimestamp,setDoc,startAfter,writeBatch} from 'firebase/firestore';
import {isolated,client,seed,channel,dm} from './fixture.mjs';
import {verify} from './store.mjs';
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8793');
const projectId='demo-covo-lab';
const env=await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:8793,rules:readFileSync('benchmark.rules','utf8')}});
const results=[];
const sessions=new Map();
const cost=()=>({http:0,upload:0,download:0,gzip:0,reads:0,writes:0,dependencies:0});
const size=o=>Buffer.byteLength(JSON.stringify(o));
const percentile=(a,q)=>[...a].sort((a,b)=>a-b)[Math.ceil(a.length*q)-1];
async function compare(store,clients,room,rounds){
 const epoch=clients.length-1;
 const rid=room.replace('/','_'),direct=room.startsWith('dm/');
 await seed(store,clients,room);
 await env.withSecurityRulesDisabled(async ctx=>{
  const db=ctx.firestore(),b=writeBatch(db);
  for(const {session:s} of clients)b.set(doc(db,'lab',rid,'sessions',s.uid),{device:s.device,active:true,write:true,epoch});
  await b.commit();
 });
 const cryptoRoom=await (direct?dm:channel)(room,clients);
 for(const {session:s} of clients){
  if(!sessions.has(s.uid))sessions.set(s.uid,env.authenticatedContext(s.uid,{device:s.device}).firestore());
 }
 const cursor=new Map();
 const engines={
  D1:{
   write:(s,e)=>store.write(s,e),
   pull:(s,pos)=>store.pull(s,room,pos)
  },
  Shared:{write:(s,e)=>store.write(s,e)},
  Firestore:{
   async write(s,e){
    await verify(s,e);
    const {id,kind,target,wire,epoch}=e;
    const ref=doc(sessions.get(s.uid),'lab',rid,'events',id);
    await setDoc(ref,{actor:s.uid,kind,target,wire,epoch,seq:serverTimestamp()});
    stats.writes++;stats.dependencies+=kind==='read'?2:1;
   },
   async pull(s,pos){
    const items=await getDocsFromServer(query(collection(sessions.get(s.uid),'lab',rid,'events'),orderBy('seq'),
     ...(pos?[startAfter(cursor.get(s.uid))]:[]),limit(50)));
    if(items.size)cursor.set(s.uid,items.docs.at(-1));
    stats.reads+=Math.max(1,items.size);stats.dependencies++;
    return items.docs.map(d=>({...d.data(),id:d.id,seq:d.data().seq.toMillis()}));
   }
  }
 };
 let stats;

 const actions=[];
 // Both adapters receive exactly the same signed bytes. The 2-way fixture
 // includes the initial session packet and all other rounds reuse the session.
 for(let n=0;n<rounds*2;n++){
  const i=n%2;
  const post=await cryptoRoom.send(i,'短文'+n);
  const readers=clients.map((_,j)=>j).filter(j=>j!==i);
  const receipts=await Promise.all(readers.map(j=>clients[j].event(room,'read',post.id,'',undefined,epoch)));
  actions.push({post,i,readers,receipts});
  for(const j of readers)assert.equal(await cryptoRoom.read(j,{...post,actor:clients[i].session.uid,seq:n+1+epoch}),'短文'+n);
 }
 for(const [name,engine] of Object.entries(engines)){
  if(name==='Shared')await store.run('DELETE FROM events WHERE room=?',room);
  stats=cost();store.reset();
  const positions=clients.map(()=>0),seen=clients.map(()=>new Set()),times=[],firsts=[];
  const write=async(i,e)=>{
   stats.upload+=size(e);stats.http++;
   await engine.write(clients[i].session,e);stats.download+=size({id:e.id});
  };
  const pull=async i=>{
   const since=positions[i],rows=await engine.pull(clients[i].session,since);
   stats.http++;stats.upload+=size({room,since});stats.download+=size(rows);
   stats.gzip+=gzipSync(JSON.stringify(rows)).length;
   for(const r of rows){
    assert.ok(!seen[i].has(r.id));seen[i].add(r.id);positions[i]=r.seq;
   }
  };
  const dispatch=async indices=>{
   if(name!=='Shared')return Promise.all(indices.map(i=>pull(i)));
   for(const [after,ids] of Map.groupBy(indices,i=>positions[i])){
    const pages=await store.shared(ids.map(i=>clients[i].session),room,after);
    for(const [j,rows] of pages.entries()){
     const idx=ids[j];
     assert.ok(rows);
     const packed=rows.map(r=>r.kind==='read'?[r.seq,r.actor,r.target]:r);
     stats.download+=size(packed);stats.gzip+=gzipSync(JSON.stringify(packed)).length;
     for(const r of rows){
      assert.ok(!seen[idx].has(r.id));seen[idx].add(r.id);positions[idx]=r.seq;
     }
    }
   }
  };
  const every=()=>dispatch(clients.map((_,i)=>i));
  // Warm SDK connections, exclude provisioning and initial open.
  await every();
  stats=cost();store.reset();
  for(const {post,i,readers,receipts} of actions){
   const t=performance.now();
   await write(i,post);
   await dispatch(name==='Shared'?[i,...readers]:readers);
   firsts.push(performance.now()-t);
   await Promise.all(readers.map((j,k)=>write(j,receipts[k])));
   await every();
   times.push(performance.now()-t);
   for(const ids of seen)assert.ok(ids.has(post.id)&&receipts.every(r=>ids.has(r.id)));
  }
  const metrics=()=>({...stats,...(name!=='Firestore'?{reads:store.reads,writes:store.writes}:{})});
  const sample={name,room,n:clients.length,rounds,...metrics(),p50ms:percentile(times,.5),p95ms:percentile(times,.95),deliveryMs:percentile(firsts,.5)};
  stats=cost();store.reset();await every();
  sample.resume=metrics();
  results.push(sample);
  console.log(name,room,rounds,'rounds',sample.reads,sample.writes,sample.dependencies,'B',sample.upload+sample.download,'p50',sample.p50ms.toFixed(1),'resume',sample.resume.reads);
 }
}
try{
 await isolated(async store=>{
  const clients=[];
  for(let i=0;i<30;i++)clients.push(await client('u'+i));
  for(const [room,n,r] of [['dm/first',2,1],['lab/first',2,1],['dm/warm',2,10],['lab/warm',2,10],['ten/main',10,2],['twenty/main',20,2],['thirty/main',30,2]]){
   await compare(store,clients.slice(0,n),room,r);
  }
  await assert.rejects(store.run("INSERT INTO members VALUES('thirty/main','u30','member',1)"),/limit/);
  await assert.rejects(store.run("INSERT INTO members VALUES('dm/first','u3','member',1)"),/limit/);
  writeFileSync('results.json',JSON.stringify(results,null,2)+'\n');
 });
}finally{await env.cleanup()}
