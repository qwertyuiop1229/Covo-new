import {approvalChannel} from '../approval-channel.mjs';
import {payload} from '../swap.mjs';
import {chromium} from 'playwright';
import {build} from 'esbuild';
const script=(await build({entryPoints:['rejoin-screen.mjs'],bundle:true,write:false,format:'iife',globalName:'Lab'})).outputFiles[0].text;
import {isolated,client,seed,channel} from '../fixture.mjs';
import {install} from '../expiry.mjs';
import {installRepair} from '../commit-repair.mjs';
import {approve} from '../swap.mjs';
import {sealEndpoint,advance,confirmDevice} from '../handover.mjs';
import {resumeOrRejoin,installRejoin} from '../rejoin.mjs';
import {encryptMlsMessage} from '../../../src/crypto/mlsGroup.ts';
import assert from 'node:assert/strict';
for(const room of ['expiry/gap','dm/multi/expiry/gap'])await isolated(async store=>{
 const [a,b,c,d,f,g]=await Promise.all(['a','b','a','b','b','a'].map(client));
 await seed(store,[a,b],room,3);
 for(const {session:s} of [c,d])await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
 await install(store,room);await installRepair(store);
 const people=[a,b,c,d],log=[];
 const model=await channel(room,people.slice(),e=>log.push(e));
 const saved=model.snapshot(2);
 async function change(i,keeper,next){
  const before=model.snapshot(0).group.epoch,old=people[i],id=crypto.randomUUID();
  await model.replace(i,next);people[i]=next;
  const keys=await Promise.all(people.map(()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])));
  const packets=await Promise.all(people.map((u,j)=>sealEndpoint(keys[j],id,room,u.session.device,model.snapshot(j))));
  const step={room,before,after:(await store.run('SELECT coalesce(max(seq),0) n FROM events'))[0].n,changes:log.slice(-2),leaves:packets.map(({device,hash})=>({device,hash}))};
  const revision=(await store.run('SELECT rev FROM policy'))[0].rev,plan={id,rooms:[step]};
  const request=i===2?{kept:keeper.session,old:old.session.device,next:next.session,revision,plan,proofs:[null]}:await approve(keeper,old,next,revision,plan);
  if(i===2)request.proofs.push(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},next.key,payload(request)));
  const data={request,packages:[packets]};
  return {data,key:keys[i],proof:await confirmDevice(next,keys[i],data)};
 }
 const first=await change(3,b,f);
 await advance(store,first.data);await advance(store,first.data,true,first.proof);
 await store.write(a.session,await model.send(0,'missed'));
 await store.run('DELETE FROM commit_index');await store.run('DELETE FROM rotations');log.length=0;
 const resume=prepare=>resumeOrRejoin(store,c.session,room,saved,[],prepare);
 await assert.rejects(resume(),/trusted rejoin/);
 const pending=await change(2,a,g);
 await assert.rejects(resume(()=>({...pending,proof:new Uint8Array(64)})),/installation/);
 const request=pending.data.request;
 assert.equal(request.proofs[0],null);
 const browser=await chromium.launch({headless:true});
 let current;
 try{
  const page=await browser.newPage({viewport:room.startsWith('dm')?{width:390,height:720}:{width:1280,height:800},colorScheme:room.startsWith('dm')?'dark':'light'});
  const keeper=await browser.newPage({viewport:{width:360,height:700}});
  const hub=approvalChannel();
  const sign=bytes=>crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},a.key,bytes);
  let ticket;
  for(const p of [keeper,page])await p.addScriptTag({content:script});
  await keeper.exposeFunction('answer',(id,yes)=>hub.decide(a.session,id,yes,sign));
  await page.exposeFunction('begin',async()=>{
   ticket=await hub.start(g.session,request,
    info=>keeper.evaluate(info=>{Lab.showApproval(document.body,{...info,decide:yes=>window.answer(info.id,yes)})},info),
    async signed=>{
     pending.data.request=signed;
     current=await resume(()=>pending);return current;
    });
   return {code:ticket.code,id:ticket.id};
  });
  await page.exposeFunction('waitForAnswer',id=>ticket.id===id?ticket.ready:null);
  await page.exposeFunction('abortTicket',id=>hub.cancel(g.session,id));
  await page.evaluate(()=>{Lab.showRejoin(document.body,{request:async()=>{
   const t=await window.begin();return {...t,ready:window.waitForAnswer(t.id),cancel:()=>window.abortTicket(t.id)};
  },open:()=>document.body.textContent='open'})});
  await page.getByText('別の端末に確認を送る').click();
  await keeper.getByText('心当たりがない・断る').click();
  await page.getByText('もう一度確認する').click();
  await page.getByText('番号を見比べてください').waitFor();
  assert.equal(await keeper.locator('output').textContent(),await page.locator('output').textContent());
  for(const p of [keeper,page])assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight));
  await assert.rejects(hub.decide(b.session,ticket.id,true,sign),/denied/);
  await keeper.getByText('許可する',{exact:true}).click();
  await page.getByText('チャットを開く').click();
  await assert.rejects(hub.decide(a.session,ticket.id,true,sign),/denied/);
  assert.equal(await page.locator('body').textContent(),'open');
 }finally{await browser.close()}
 assert.deepEqual(current.lines,[]);assert.equal(current.after,1);
 assert.deepEqual(await installRejoin(store,c.session,room,pending),current);
 await assert.rejects(store.pull(c.session,room),/denied/);
 const id=crypto.randomUUID(),m=await encryptMlsMessage(room,current.state,current.group,id,'a','fresh');
 const wire=room.startsWith('dm/')?JSON.stringify({device:g.session.device,mls:m.wire}):m.wire;
 const e=await g.event(room,'post','',wire,id,current.group.epoch);
 const seq=await store.write(g.session,e);
 assert.equal(await model.read(1,{...e,actor:'a',seq}),'fresh');
 console.log(room,'no archive, invalid proof, signed rejoin, retry, revoked leaf, new post OK');
});
