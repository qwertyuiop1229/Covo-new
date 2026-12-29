// Five independent disposable profiles: two users with two devices plus a
// replacement. The local harness owns room provisioning and the D1 transport.
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {isolated,seed,channel} from '../fixture.mjs';
import {signedBytes} from '../store.mjs';
import {payload} from '../swap.mjs';
import {advance,confirmation} from '../handover.mjs';
const js=(await build({entryPoints:['browser-store.mjs'],bundle:true,format:'esm',write:false})).outputFiles[0].contents;
const host=createServer((req,res)=>{
 if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<script type=module src="/client.js"></script>')}
 else if(req.url==='/client.js'){res.setHeader('Content-Type','text/javascript');res.end(js)}
 else res.writeHead(404).end();
});
host.listen(0,'127.0.0.1');await once(host,'listening');
const origin='http://127.0.0.1:'+host.address().port;
const base=mkdtempSync(join(tmpdir(),'covo-40j-'));
const room='dm/multi/swap';
const profiles=['a','b','a','b','b'].map((uid,i)=>{
 const session={uid,device:crypto.randomUUID(),at:100};
 const scope=JSON.stringify([uid,session.device,room]);
 const p={session,scope,i};
 p.call=(op,...args)=>p.page.evaluate(([op,args])=>window.lab[op](...args),[op,args]);
 p.sign=async bytes=>Buffer.from(await p.call('sign',Array.from(bytes)));
 p.event=async(room,kind,target,wire,id,epoch)=>{
  const e={room,kind,target,wire,id,epoch};
  e.sig=(await p.sign(signedBytes(session,e))).toString('base64url');return e;
 };
 return p;
});
async function stop(){
 await Promise.all(profiles.map(async p=>{await p.ctx?.close();p.ctx=null;p.page=null}));
}
async function start(store){
 for(const p of profiles){
  const {i,session,scope}=p;
  const ctx=p.ctx=await chromium.launchPersistentContext(join(base,'profile'+i),{
   headless:true,args:['--disable-background-networking'],viewport:i>=2?{width:390,height:844}:{width:1280,height:800}});
  await ctx.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=p.page=ctx.pages()[0]??await ctx.newPage();
  await page.exposeFunction('labPull',async(s,after,epoch)=>{
   assert.equal(s,scope);
   try{return await store.pull(session,room,after,epoch)}
   catch(e){if(e.message==='denied')return null;throw e}
  });
  await page.exposeFunction('labWrite',async(s,{id,wire,epoch})=>{
   assert.equal(s,scope);
   // Do not re-enter this page while invoking the transport bridge.
   const event={id,room,wire,epoch,kind:'post',target:''};
   const sig=await p.sign(signedBytes(session,event));
   return store.write(session,{...event,sig:sig.toString('base64url')});
  });
  await page.goto(origin);await page.waitForFunction(()=>!!window.lab);
  const pub=Buffer.from(await p.call('identity')).toString('base64url');
  if(session.pub)assert.equal(session.pub,pub);
  session.pub=pub;
 }
}
try{
 await isolated(async store=>{
  await start(store);
  const [a,b,c,old,next]=profiles,live=[a,b,c,old],future=[a,b,c,next];
  await seed(store,[a,b],room,3);
  for(const {session:s} of [c,old])await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
  const group=await channel(room,[...live]);
  async function previousWave(round){
   const posts=await Promise.all(live.map((p,i)=>group.send(i,round+i)));
   await Promise.all(posts.map((e,i)=>store.write(live[i].session,e)));
   for(const [i,p] of live.entries()){
    const received=await store.pull(p.session,room,round==='one'?0:4);
    assert.equal(received.length,4);
    for(const e of received){
     const sender=posts.findIndex(x=>x.id===e.id);
     if(i!==sender)assert.equal(await group.read(i,e),round+sender);
    }
   }
  }
  await previousWave('one');
  const revision=(await store.run('SELECT rev FROM policy'))[0].rev;
  await previousWave('two');
  const stale=await group.send(3,'never commit');
  await group.replace(3,next);
  const packets=await Promise.all(future.map(async(p,i)=>{
   await p.call('provision',p.scope,group.snapshot(i),8);
   const bytes=Buffer.from(await p.call('snapshotBytes',p.scope));
   return {device:p.session.device,hash:createHash('sha256').update(bytes).digest('hex'),bytes};
  }));
  async function ticket(after){
   const plan={id:crypto.randomUUID(),rooms:[{room,after,before:3,leaves:packets.map(({device,hash})=>({device,hash}))}]};
   const request={plan,revision,kept:b.session,old:old.session.device,next:next.session};
   request.proofs=await Promise.all([b.sign(payload(request)),next.sign(payload(request))]);
   return {request,packages:[packets]};
  }
  await assert.rejects(advance(store,await ticket(4)),/new messages/);
  await store.pull(old.session,room);
  const task=await ticket(8);
  assert.equal(await advance(store,task),'frozen');
  await assert.rejects(store.write(old.session,stale),/denied/);
  await assert.rejects(b.call('send',b.scope,'during'),/rotation/);
  await store.run("UPDATE members SET role='reader' WHERE room=? AND uid='b'",room);
  await stop();await start(store);
  for(const p of future){
   assert.deepEqual(await p.call('installed',p.scope,5,8),future.map(q=>q.session.device).sort());
   const hash=createHash('sha256').update(Buffer.from(await p.call('snapshotBytes',p.scope))).digest('hex');
   assert.equal(hash,task.request.plan.rooms[0].leaves.find(l=>l.device===p.session.device).hash);
  }
  const proof=await next.sign(confirmation(task.request.plan));
  assert.equal(await advance(store,task,true,proof),'done');
  await assert.rejects(store.pull(old.session,room),/denied/);
  await assert.rejects(next.call('send',next.scope,'new3'),/denied/);
  const held=await next.call('retry',next.scope);
  assert.ok(held.id);
  await store.run("UPDATE members SET role='member' WHERE room=? AND uid='b'",room);
  async function wave(label,count){
   const ids=await Promise.all(future.map(async(p,i)=>{
    if(label==='new'&&p===next){
     await store.write(next.session,await next.event(room,'post','',held.wire,held.id,5));
     return held.id;
    }
    return p.call('send',p.scope,label+i);
   }));
   assert.equal(new Set(ids).size,4);
   const views=await Promise.all(future.map(p=>p.call('sync',p.scope)));
   for(const view of views){
    assert.equal(view.after,8+count);assert.equal(view.texts.length,count);
    assert.deepEqual(view,views[0]);assert.equal(view.pending,false);
    assert.deepEqual(view.texts.slice(-4).sort(),future.map((p,i)=>label+i));
   }
  }
  await wave('new',4);
  await stop();await start(store);
  await wave('again',8);
  assert.equal((await store.run('SELECT count(*) n FROM events'))[0].n,16);
  console.log('5 profiles, 2 full restarts, concurrent send across rotation, stale cursor rejected, read-only enforced, 16 unique posts');
 });
}finally{await stop();host.close();rmSync(base,{recursive:true,force:true,maxRetries:10,retryDelay:200})}
