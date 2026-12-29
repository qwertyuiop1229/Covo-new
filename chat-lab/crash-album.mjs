import {attachStorage} from './expiry-assets.mjs';
import {install,resume} from './expiry.mjs';
import {channel,client,seed,isolated} from './fixture.mjs';
import {entries,openFile,openThumb} from './media-file.mjs';
import assert from 'node:assert/strict';
export async function checkCrash(start,stop,getPage){
 await isolated(async(s,mf)=>{
  const [a,b]=await Promise.all(['sender','reader'].map(client));
  const room='expiry/restart';
  const scope=JSON.stringify([a.session.uid,a.session.device,room]);
  await seed(s,[a,b],room);await install(s,room);
  const m=await channel(room,[a,b]);
  const kv=await mf.getKVNamespace('MEDIA');
  const media=await attachStorage(s,kv);
  let page,cut=true,decoded,losePost=true;
  const sent=[];
  async function boot(){
   await start((_,after)=>s.pull(a.session,room,after));
   page=getPage();
   await page.exposeFunction('labValidate',async(_,lines)=>{
    const cache=new Map(lines.map(([seq,id])=>[seq,{id}]));
    await resume(s,a.session,room,cache);
    return [...cache.keys()].map(seq=>[seq,false]);
   });
   await page.exposeFunction('labWrite',async(_,{id,wire})=>{
    const p=await a.event(room,'post','',wire,id);
    const seq=await s.write(a.session,p);
    decoded=await m.read(1,{...p,actor:'sender',seq});
    if(losePost){losePost=false;throw Error('post ack lost')}
   });
   await page.exposeFunction('uploadProgress',(id,i)=>media.progress(a.session,room,id,i));
   await page.exposeFunction('upload',async(id,i,part,thumb)=>{
    sent.push(i);
    await media.upload(a.session,room,id,i,Uint8Array.from(part).buffer,thumb?Uint8Array.from(thumb).buffer:undefined);
    if(i===2&&cut){cut=false;throw Error('ack lost')}
   });
  }
  await boot();
  await page.evaluate(scope=>window.lab.provision(scope.name,scope.data),{name:scope,data:m.snapshot(0)});
  const id=await page.evaluate(async({scope,room})=>{
   const canvas=document.createElement('canvas');canvas.width=640;canvas.height=640;
   const ctx=canvas.getContext('2d');
   const files=[];
   for(let i=0;i<5;i++){
    ctx.fillStyle='hsl('+i*70+' 70% 50%)';ctx.fillRect(0,0,640,640);
    const blob=await new Promise(r=>canvas.toBlob(r));
    files.push(new File([blob],i+'.png',{type:blob.type}));
   }
   const album=await window.lab.prepareAlbum(room,files,false);
   const id=await window.lab.queueAlbum(scope,album);
   return id;
  },{scope,room});
  const run=()=>page.evaluate(({scope,id})=>window.lab.finishAlbum(scope,id,{
   progress:(_,room,id,i)=>window.uploadProgress(id,i),
   upload:(_,room,id,i,part,thumb)=>window.upload(id,i,[...new Uint8Array(part)],thumb?[...new Uint8Array(thumb)]:null)
  }),{scope,id});
  await stop();await boot();
  assert.equal((await s.pull(b.session,room)).length,0);
  await page.evaluate(scope=>window.lab.view(scope,{}),scope);
  const button=page.getByRole('button',{name:'送信を再開'});
  assert.equal(await button.count(),1);
  assert.equal((await s.pull(b.session,room)).length,0);
  await button.click();
  await page.getByText(/送信できませんでした/).waitFor();
  await stop();await boot();
  assert.equal((await s.pull(b.session,room)).length,1);
  await assert.rejects(run(),/ack lost/);
  await stop();await boot();
  assert.deepEqual(sent,[0,1,2]);
  assert.equal((await page.evaluate(scope=>window.lab.pendingUploads(scope),scope)).length,1);
  await Promise.all([run(),run()]);
  assert.deepEqual(sent,[0,1,2,3,4]);
  assert.equal((await page.evaluate(scope=>window.lab.pendingUploads(scope),scope)).length,0);
  assert.equal(entries(decoded).length,5);
  for(const [i,t] of entries(decoded).entries()){
   const image=await openFile(room,t,await media.getParts(b.session,room,id,i));
   const thumb=await openThumb(room,t,(await media.getPart(b.session,room,id,i,-1)).data);
   assert.ok(image.size>thumb.size);
  }
  assert.equal((await s.pull(b.session,room)).length,1);
  await s.write(a.session,await a.event(room,'remove',id));
  assert.equal((await kv.list()).keys.length,0);
  console.log('Chromium hard kill after third upload ACK lost, concurrent resume, 5 originals + 5 previews exactly once, deleted');
  await stop();
 },{kvNamespaces:['MEDIA'],kvPersist:false});
}
