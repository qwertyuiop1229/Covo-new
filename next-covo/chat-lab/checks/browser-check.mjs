import {checkCrash} from '../crash-album.mjs';
import {attachStorage} from '../expiry-assets.mjs';
import {encodeFile,resumeUpload} from '../media-file.mjs';
import {createHash} from 'node:crypto';
let mediaRequest;
import {relay,until} from '../socket.mjs';
import {install,resume,week,pin,pinData} from '../expiry.mjs';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {client,seed,isolated,dm,channel} from '../fixture.mjs';

const js=(await build({entryPoints:['browser-store.mjs'],bundle:true,format:'esm',write:false})).outputFiles[0].contents;
const wasm=readFileSync('../../node_modules/@kinsh/vodozemac-wasm/pkg-web/kinsh_vodozemac_wasm_bg.wasm');
const host=createServer((req,res)=>{
 if(req.url.startsWith('/media/')){
  res.setHeader('Cache-Control','no-store');
  if(!mediaRequest||req.headers['sec-fetch-site']!=='same-origin'){res.writeHead(403).end();return}
  mediaRequest(req.url).then(({data,expires})=>{
   res.setHeader('X-Lab-Expires',String(expires));
   res.end(Buffer.from(data));
  })
   .catch(e=>res.writeHead(e.message==='lost'?503:403).end());
  return;
 }
 if(req.url==='/lab-sw.js'){
  res.setHeader('Content-Type','text/javascript');
  res.end("self.addEventListener('notificationclick',event=>event.notification.close());");return;
 }
 const [type,data]=req.url==='/'?['text/html','<script type=module src="/client.js"></script>']:
  req.url==='/client.js'?['text/javascript',js]:['application/wasm',wasm];
 res.setHeader('Content-Type',type);res.end(data);
});
host.listen(0,'127.0.0.1');await once(host,'listening');
const origin='http://127.0.0.1:'+host.address().port;
const profile=mkdtempSync(join(tmpdir(),'covo-lab-'));
let proc,browser,page;
async function stop(){
 if(proc?.exitCode===null&&!proc.signalCode){
  const done=once(proc,'exit');
  proc.kill('SIGKILL');await done;
 }
}
async function start(pull){
 proc=spawn(chromium.executablePath(),['--headless','--disable-background-networking','--no-first-run',
  '--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {stdio:['ignore','ignore','pipe'],windowsHide:true});
 const endpoint=await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('startup')),15000);
  proc.stderr.on('data',data=>{
   const url=String(data).match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+/);
   if(url){clearTimeout(timer);resolve(url[0])}
  });
 });
 browser=await chromium.connectOverCDP(endpoint);
 page=await browser.contexts()[0].newPage();
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 page.on('pageerror',err=>console.error(err.message.slice(0,120)));
 await page.exposeFunction('labPull',pull);
 await page.goto(origin);
 await page.waitForFunction(()=>!!window.lab,null,{timeout:5000});
}
const call=(op,...args)=>page.evaluate(([op,args])=>window.lab[op](...args),[op,args]);
try{
 await checkCrash(start,stop,()=>page);
 await isolated(async store=>{
  const [a,b]=await Promise.all(['u0','u1'].map(client)),peers=[a,b],rooms=new Map();
  let offline=false;
  const pull=async(scope,after)=>{
   if(offline)return false;
   const {room}=rooms.get(scope);
   try{return await store.pull(b.session,room,after)}
   catch(e){if(e.message==='denied')return null;throw e}
  };
  await start(pull);
  for(const room of ['dm/browser','lab/browser']){
   await seed(store,peers,room);
   const m=await (room.startsWith('dm/')?dm:channel)(room,peers);
   const scope=JSON.stringify([b.session.uid,b.session.device,room]);
   rooms.set(scope,{room,m});
   await call('provision',scope,m.snapshot(1));
   await assert.rejects(call('sync',JSON.stringify([a.session.uid,a.session.device,room])),/unavailable/);
   const first=await m.send(0,'secret-40g');
   await store.write(a.session,first);
   await assert.rejects(call('sync',scope,true));
   assert.equal((await call('inspect',scope,'secret-40g')).rev,0);
   assert.deepEqual((await call('sync',scope)).texts,['secret-40g']);
   const doomed=await m.send(0,'withdraw');
   await store.write(a.session,doomed);
   assert.equal((await call('sync',scope)).texts.length,2);
   rooms.get(scope).doomed=doomed.id;
   const msg=await call('prepare',scope,'before-crash');
   rooms.get(scope).sent=await b.event(room,'post','',msg.wire,msg.id);
   if(room.startsWith('dm/'))await store.write(b.session,rooms.get(scope).sent);
   assert.ok((await call('inspect',scope,'secret-40g')).encrypted);
  }
  await stop();
  for(const {room,m,doomed} of rooms.values()){
   await store.write(a.session,await a.event(room,'remove',doomed));
   await store.write(a.session,await m.send(0,'offline'));
  }
  await start(pull);
  for(const [scope,{room,m,sent}] of rooms){
   offline=true;await assert.rejects(call('sync',scope),/offline/);offline=false;
   const resumed=await call('sync',scope);
   assert.equal(resumed.pending,!room.startsWith('dm/'));
   if(resumed.pending){
    assert.deepEqual(resumed.texts,['secret-40g','offline']);
    assert.deepEqual(await call('retry',scope),{id:sent.id,wire:sent.wire});
   }
   const seq=await store.write(b.session,sent);
   assert.equal(await store.write(b.session,sent),seq);
   const fromB=async id=>(await store.pull(a.session,room)).find(e=>e.id===id);
   assert.equal(await m.read(0,await fromB(sent.id)),'before-crash');
   const ack=await call('sync',scope);
   assert.ok(!ack.pending);assert.deepEqual(ack.texts.slice().sort(),['before-crash','offline','secret-40g']);
   const msg=await call('prepare',scope,'after-crash');
   await store.write(b.session,await b.event(room,'post','',msg.wire,msg.id));
   assert.equal(await m.read(0,await fromB(msg.id)),'after-crash');
   await store.write(a.session,await m.send(0,'reply'));
   const last=await call('sync',scope);
   assert.deepEqual(last.texts.slice(-2),['after-crash','reply']);
   assert.deepEqual(await call('sync',scope),last);
   console.log(room,'abort, hard kill, withdrawal, offline, exact retry, ratchet round trip OK');
  }
  const tab=await browser.contexts()[0].newPage();
  await tab.setViewportSize({width:390,height:844});
  await tab.exposeFunction('labPull',pull);
  await tab.goto(origin);
  await tab.waitForFunction(()=>!!window.lab);
  for(const p of [page,tab]){
   await p.exposeFunction('labWrite',async(scope,{id,wire})=>{
    const {room}=rooms.get(scope);
    return store.write(b.session,await b.event(room,'post','',wire,id));
   });
  }
  for(const [scope,{m,room}] of rooms){
   const after=(await call('sync',scope)).after;
   const ids=await Promise.all(Array.from({length:12},(_,i)=>[tab,page][i%2].evaluate(
    ([s,i])=>window.lab.send(s,'tab-'+i),[scope,i])));
   assert.equal(new Set(ids).size,12);
   const rows=await store.pull(a.session,room,after);
   assert.equal(rows.length,12);
   for(const e of rows)assert.equal(await m.read(0,e),'tab-'+ids.indexOf(e.id));
   const last=await call('sync',scope);
   assert.deepEqual(await tab.evaluate(s=>window.lab.sync(s),scope),last);
   console.log(room,'12 concurrent sends from two tabs, identical history');
  }
  // Close the sending tab after IndexedDB commit but before transmission.
  for(const [scope,{room,m}] of rooms){
   const doomed=await browser.contexts()[0].newPage();
   await doomed.exposeFunction('labPull',pull);
   let prepared;
   const ready=new Promise(resolve=>{prepared=resolve});
   await doomed.exposeFunction('labWrite',async(s,packet)=>{
    prepared(packet);
    await new Promise(resolve=>doomed.once('close',resolve));
   });
   await doomed.goto(origin);
   await doomed.waitForFunction(()=>!!window.lab);
   const sending=doomed.evaluate(s=>window.lab.send(s,'held'),scope).catch(()=>{});
   const packet=await ready;
   await doomed.close();await sending;
   await assert.rejects(call('send',scope,'second'),/pending/);
   assert.deepEqual(await call('retry',scope),packet);
   const event=await b.event(room,'post','',packet.wire,packet.id);
   const seq=await store.write(b.session,event);
   assert.equal(await m.read(0,(await store.pull(a.session,room,seq-1))[0]),'held');
   assert.equal((await call('sync',scope)).pending,false);
   const id=await call('send',scope,'next');
   const [next]=await store.pull(a.session,room,seq);
   assert.equal(next.id,id);assert.equal(await m.read(0,next),'next');
   console.log(room,'sender tab closed, pending protected, explicit retry and next send OK');
  }
  {
   const room='dm/multi/expiry/browser',scope=JSON.stringify([b.session.uid,b.session.device,room]);
   await seed(store,peers,room);await install(store,room);
   const m=await channel(room,peers);
   rooms.set(scope,{room,m});
   let time=Date.now();
   const expose=(target=page)=>target.exposeFunction('labValidate',async(key,entries)=>{
    assert.equal(key,scope);
    const cache=new Map(entries.map(([seq,id])=>[seq,{id}]));
    await resume(store,b.session,room,cache,time);
    return Array.from(cache,([seq,p])=>[seq,p.pinned||p.referenced]);
   });
   await expose();
   await call('provision',scope,m.snapshot(1));
   const top=await m.send(0,'pinned'),parent=await m.send(0,'parent');
   await store.write(a.session,top);await store.write(a.session,parent);
   await pin(store,a.session,room,top.id,true,0,await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},a.key,pinData(a.session,room,top.id,true,0)));
   for(let i=0;i<10;i++)await store.write(a.session,await m.send(0,'keep-'+i));
   const old=await m.send(0,'expired');
   const removed=await m.send(0,'retracted');
   await store.write(a.session,old);await store.write(a.session,removed);
   for(let i=10;i<201;i++)await store.write(a.session,await m.send(0,'keep-'+i));
   const child=await m.send(0,'reply');
   await store.write(a.session,await a.event(room,'post',parent.id,child.wire,child.id));
   const cached=(await call('sync',scope)).texts;
   assert.ok(cached.length===202&&cached.includes('expired')&&cached.includes('retracted'));
   await stop();
   await store.write(a.session,await a.event(room,'remove',removed.id));
   time+=week*5;
   await start(pull);await expose();
   const expected=['pinned','parent',...Array.from({length:99},(_,i)=>'keep-'+(102+i)),'reply'];
   assert.deepEqual((await call('sync',scope)).texts,expected);
   await stop();await start(pull);await expose();
   assert.deepEqual((await call('sync',scope)).texts,expected);
   for(const q of ['retracted','expired'])assert.deepEqual(await call('search',scope,q),[]);
   for(const q of ['pinned','parent'])assert.deepEqual(await call('search',scope,q),[q]);
   const second=await page.context().newPage();
   await second.exposeFunction('labPull',pull);await expose(second);
   await second.goto(origin);await second.waitForFunction(()=>!!window.lab);
   await page.bringToFront();
   await call('view',scope);
   assert.ok((await page.locator('body').textContent()).includes('pinned'));
   await page.context().grantPermissions(['notifications'],{origin});
   await page.evaluate(async()=>{await navigator.serviceWorker.register('/lab-sw.js');await navigator.serviceWorker.ready});
   const alerts=()=>page.evaluate(async()=>(await (await navigator.serviceWorker.ready).getNotifications()).length);
   const url=await call('preview',scope,1,[1,2,3]);
   const usable=u=>page.evaluate(async u=>fetch(u).then(r=>r.ok,()=>false),u);
   assert.ok(await usable(url));
   assert.ok(await call('alert',scope,1));assert.ok(await call('alert',scope,2));
   assert.equal(await alerts(),2);
   await store.write(a.session,await a.event(room,'remove',top.id));
   await second.evaluate(s=>window.lab.sync(s),scope);
   await page.waitForFunction(()=>!document.body.textContent.includes('pinned')&&document.body.textContent.includes('parent'),null,{timeout:3000});
   assert.equal(await usable(url),false);
   assert.equal(await alerts(),1);
   assert.equal(await call('alert',scope,1),false);
   await assert.rejects(call('preview',scope,1,[3]),/gone/);
   assert.deepEqual(await call('search',scope,'pinned'),[]);
   await store.run("INSERT INTO blocks VALUES('u0','u1')");
   await assert.rejects(second.evaluate(s=>window.lab.sync(s),scope),/denied/);
   await page.waitForFunction(()=>!document.body.textContent,null,{timeout:3000});
   assert.equal(await alerts(),0);
   console.log('live preview URL revoked, stale push suppressed, notifications closed on withdrawal and block');
   await store.run("DELETE FROM blocks WHERE uid='u0'");
   await second.close();
   console.log('DM live second tab withdrawal OK');
   console.log('expiry/browser two restarts, cached withdrawal and expiry removed, last 100 preserved');
  }
  await isolated(async(files,mf)=>{
   const kv=await mf.getKVNamespace('MEDIA');
   for(const room of ['dm/multi/expiry/big','expiry/big']){
    const scope=JSON.stringify([b.session.uid,b.session.device,room]);
    await seed(files,peers,room);await install(files,room);
    const media=files.media??await attachStorage(files,kv);
    const m=await channel(room,peers);
    let phone;
    async function bootPhone(){
    phone=await page.context().newPage();
    await phone.setViewportSize({width:390,height:844});
    await phone.exposeFunction('labPull',(_,cursor,epoch)=>files.pull(b.session,room,cursor,epoch));
    await phone.exposeFunction('labValidate',async(_,entries)=>{
     const cache=new Map(entries.map(([seq,id])=>[seq,{id}]));
     await resume(files,b.session,room,cache);return [...cache.keys()].map(seq=>[seq,false]);
    });
    await phone.goto(origin);await phone.waitForFunction(()=>!!window.lab);
    await phone.bringToFront();
    }
    await bootPhone();
    const op=(method,...args)=>phone.evaluate(([method,...args])=>window.lab[method](...args),[method,...args]);
    await op('provision',scope,m.snapshot(1));
    const bytes=Buffer.alloc(48*1024*1024,123);
    bytes.fill(96,24*1024*1024);
    // Valid 24-bit BMP fixture, exactly 48 MiB including its padded header.
    bytes.fill(0,0,12288);bytes.write('BM');
    for(const [offset,value] of [[2,bytes.length],[10,12288],[14,40],[18,4096],[22,4095],[34,bytes.length-12288]])
     bytes.writeUInt32LE(value,offset);
    bytes.writeUInt16LE(1,26);bytes.writeUInt16LE(24,28);
    const name='big-proof.bmp',expected=createHash('sha256').update(bytes).digest('hex');
    const {parts,text}=await encodeFile(room,0,new File([bytes],name));
    assert.equal(parts.length,2);
    const event=await m.send(0,text);
    await files.write(a.session,event);
    files.reset();
    await media.putPart(a.session,room,event.id,0,0,parts[0]);
    await assert.rejects(media.getPart(b.session,room,event.id,0,0),/denied/);
    await resumeUpload(media,a.session,room,event.id,0,parts);
    assert.equal((await kv.list()).keys.length,2);
    const upload=[files.reads,files.writes];
    let downloads=0;
    mediaRequest=async path=>{
     downloads++;
     assert.equal(path,'/media/'+event.id+'/0/'+(downloads===1?0:1));
     if(downloads===2)throw Error('lost');
     return media.getPart(b.session,room,event.id,0,Number(path.at(-1)));
    };
    await op('view',scope);
    assert.equal(await phone.locator('body').textContent(),name);
    assert.deepEqual(await op('search',scope,'proof'),[name]);
    assert.ok(await op('alert',scope,1));
    await assert.rejects(op('openAttachment',scope,1));
    await stop();await start(pull);
    await page.context().grantPermissions(['notifications'],{origin});
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/lab-sw.js');await navigator.serviceWorker.ready});
    await bootPhone();
    await op('view',scope);
    const [url,duplicate]=await Promise.all([op('openAttachment',scope,1),op('openAttachment',scope,1)]);
    assert.equal(url,duplicate);
    assert.equal(await op('openAttachment',scope,1),url);
    assert.equal(downloads,3);
    assert.deepEqual(await phone.evaluate(async src=>{
     const img=document.createElement('img');img.width=100;img.src=src;
     document.body.append(img);await img.decode();return [img.naturalWidth,img.naturalHeight];
    },url),[4096,4095]);
    const hash=await phone.evaluate(async u=>{
     const blob=await (await fetch(u)).arrayBuffer();
     return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',blob)),v=>v.toString(16).padStart(2,'0')).join('');
    },url);
    assert.equal(hash,expected);
    assert.equal((await kv.list()).keys.length,2);
    await files.write(a.session,await a.event(room,'remove',event.id));
    await op('receive',scope,{events:[{kind:'remove'}]});
    assert.deepEqual(await op('search',scope,'proof'),[]);
    assert.equal(await phone.locator('body').textContent(),'');
    assert.equal(await phone.evaluate(async()=>(await (await navigator.serviceWorker.ready).getNotifications()).length),0);
    assert.equal(await phone.evaluate(u=>fetch(u).then(()=>true,()=>false),url),false);
    assert.equal(await phone.locator('img').count(),0);
    await assert.rejects(op('openAttachment',scope,1),/gone/);
    await assert.rejects(media.getParts(b.session,room,event.id,0),/denied/);
    assert.equal((await kv.list()).keys.length,0);
    console.log(room,'48MiB two KV parts, SHA-256, URL, notifications, search and delete passed',upload);
    const album=await phone.evaluate(async room=>{
     const canvas=document.createElement('canvas');canvas.width=2100;canvas.height=360;
     const ctx=canvas.getContext('2d');const image=ctx.createImageData(canvas.width,canvas.height);
     let seed=42;
     for(let i=0;i<image.data.length;i+=4){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      image.data[i]=seed>>>24;image.data[i+3]=255;
     }
     ctx.putImageData(image,0,0);
     const blob=await new Promise(resolve=>canvas.toBlob(resolve));
     const files=Array.from({length:5},(_,i)=>new File([blob],'photo'+i+'.png',{type:'image/png'}));
     const {slots,text,previews}=await window.lab.prepareAlbum(room,files);
     const ref=document.createElement('canvas');ref.width=1920;ref.height=329;
     ref.getContext('2d').drawImage(canvas,0,0,1920,329);
     const previous=await new Promise(resolve=>ref.toBlob(b=>resolve(b.size),'image/webp',.82));
     return {text,previous,previews:previews.map(p=>Array.from(new Uint8Array(p))),original:blob.size,slots:slots.map(([p])=>Array.from(new Uint8Array(p)))};
    },room);
    console.log('WebP .82 versus .78 incl tag',album.previous,album.slots[0].length);
    assert.ok(album.slots.every(x=>x.length<album.original&&x.length<album.previous));
    const gallery=await m.send(0,album.text);const seq=await files.write(a.session,gallery);
    for(const [i,bytes] of album.slots.entries())await media.upload(a.session,room,gallery.id,i,Uint8Array.from(bytes).buffer,Uint8Array.from(album.previews[i]).buffer);
    let fetches=0;
    mediaRequest=async path=>{
     fetches++;
     const [, ,id,i,index]=path.split('/');
     return media.getPart(b.session,room,id,Number(i),Number(index));
    };
    await op('view',scope);
    await phone.locator('img').nth(4).waitFor({timeout:15000});
    assert.equal(await phone.locator('img').count(),5);
    assert.ok(await phone.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await phone.setViewportSize({width:1280,height:800});
    assert.ok(await phone.locator('img').first().evaluate(img=>img.width<=460));
    await phone.setViewportSize({width:390,height:844});
    await phone.locator('button').first().click({timeout:3000});
    await phone.locator('dialog img').click({timeout:3000});
    assert.equal(fetches,6);
    await phone.locator('button').first().click({timeout:3000});
    await phone.locator('dialog img').click({timeout:3000});
    assert.equal(fetches,6);
    console.log('preview bytes',album.previews[0].length);
    assert.equal((await op('search',scope,'photo4')).length,1);
    await files.write(a.session,await a.event(room,'remove',gallery.id));
    await op('receive',scope,{events:[{kind:'remove'}]});
    assert.equal(await phone.locator('img').count(),0);
    assert.equal((await kv.list()).keys.length,0);
    console.log(room,'album 5: original and compressed bytes',album.original,album.slots[0].length,seq);
    mediaRequest=null;await phone.close();
   }
  },{kvNamespaces:['MEDIA'],kvPersist:false});
  await relay(peers,['expiry/live'],true,async({store:live,open})=>{
   const room='expiry/live',scope=JSON.stringify([b.session.uid,b.session.device,room]);
   await seed(live,peers,room);await install(live,room);
   const m=await channel(room,peers);
   const phone=await page.context().newPage();
   await phone.setViewportSize({width:390,height:844});
   await phone.exposeFunction('labPull',(_,cursor,epoch)=>live.pull(b.session,room,cursor,epoch));
   await phone.exposeFunction('labValidate',async(_,entries)=>{
    const cache=new Map(entries.map(([seq,id])=>[seq,{id}]));
    await resume(live,b.session,room,cache);
    return Array.from(cache,([seq,p])=>[seq,p.pinned||p.referenced]);
   });
   await phone.goto(origin);await phone.waitForFunction(()=>!!window.lab);
   await phone.bringToFront();
   const op=(method,...args)=>phone.evaluate(([method,...args])=>window.lab[method](...args),[method,...args]);
   await op('provision',scope,m.snapshot(1));
   const [from,to]=await Promise.all([open(0,room),open(1,room)]);
   const posts=[];
   for(let i=0;i<103;i++){
    const event=await m.send(0,'live-'+i);
    from.send(event);posts.push(event);
    await until(()=>to.events.at(-1)?.id===event.id,'delivery');
   }
   await op('view',scope);
   const preview=await op('preview',scope,1,[1,2,3]);
   assert.ok(await op('alert',scope,1));
   const notify=async(run)=>{
    const received=new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(Error('missing invalidate')),5000);
     to.ws.once('message',data=>{clearTimeout(timer);resolve(JSON.parse(data))});
    });
    run();await op('receive',scope,await received);
   };
   await live.run('UPDATE events SET posted=posted-?',week+5000);
   await live.run('UPDATE maintenance SET due=0');
   await notify(()=>to.ws.send('resume'));
   assert.equal(await phone.evaluate(url=>fetch(url).then(()=>true,()=>false),preview),false);
   assert.equal(await phone.evaluate(async()=>(await (await navigator.serviceWorker.ready).getNotifications()).length),0);
   const removal=await a.event(room,'remove',posts[3].id);
   await notify(()=>from.send(removal));
   assert.deepEqual((await phone.locator('body').textContent()).split('\n'),posts.slice(4).map((_,i)=>'live-'+(i+4)));
   assert.deepEqual(await op('search',scope,'live-0'),[]);
   console.log('390px relay deletion and expiry to visible list, notifications, preview and search passed');
   await phone.close();
  });
  await page.bringToFront();
  const scope=[...rooms.keys()][0];
  await call('view',scope);
  assert.ok((await page.locator('body').textContent()).includes('secret-40g'));
  await call('prepare',scope,'held offline');
  await page.context().setOffline(true);
  await page.waitForFunction(()=>!navigator.onLine&&!document.body.textContent);
  await assert.rejects(call('retry',scope),/offline/);
  const started=performance.now();
  const long=process.argv.includes('--long');
  if(long)await new Promise(done=>setTimeout(done,30000));
  await store.run('UPDATE devices SET revoked=1 WHERE id=?',b.session.device);
  if(long)await new Promise(done=>setTimeout(done,2670000));
  await assert.rejects(call('view',scope),/offline/);
  assert.equal(await page.locator('body').textContent(),'');
  await page.context().setOffline(false);
  await page.waitForFunction(()=>navigator.onLine);
  await assert.rejects(call('view',scope),/denied/);
  assert.equal(await page.locator('body').textContent(),'');
  await assert.rejects(call('retry',scope),/unavailable/);
  console.log('offline ms',Math.round(performance.now()-started),'revoked: no display or resend');
  await stop();
  await start(pull);
  const [one,two]=rooms.keys();
  await assert.rejects(call('sync',one),/unavailable/);
  assert.equal(await call('inspect',one,''),null);
  await call('tamper',two);
  await assert.rejects(call('sync',two),/OperationError/);
  console.log('revocation and ciphertext tamper rejected');
 });
}finally{
 await stop();host.close();
 rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
}
