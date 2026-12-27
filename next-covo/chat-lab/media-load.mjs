import {isolated,seed,channel} from './fixture.mjs';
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
 return {session,async event(room,kind,target,wire,id,epoch){
  const e={room,kind,target,wire,id,epoch};
  return {...e,sig:encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,signedBytes(session,e)))};
 }};
}));
const room='expiry/media';
await isolated(async(store,mf)=>{
 await seed(store,clients.slice(0,30),room,59);
 for(const {session:s} of clients.slice(30))await store.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',s.device,s.uid,s.pub);
 await install(store,room);
 const metrics={kvGet:0,kvPut:0,kvDelete:0,up:0,down:0,files:0,previewBytes:0};
 const baseline={kvGet:0,kvPut:0,down:0};
 const kv=await mf.getKVNamespace('MEDIA');
 const media=await attachStorage(store,{
  async put(k,p,opt){metrics.up+=p.byteLength;metrics.kvPut++;return kv.put(k,p,opt)},
  async get(k,t){metrics.kvGet++;const p=await kv.get(k,t);metrics.down+=p.byteLength;return p},
  async delete(k){metrics.kvDelete++;return kv.delete(k)}
 });
 const model=await channel(room,clients);
 store.reset();
 for(let n=0;n<=6;n++){
  const big=n===6,author=clients[n],size=big?48*1024*1024:128*1024;
  const files=[];
  for(let j=0;j<(big?1:5);j++){
   const body=new Uint8Array(size);body[0]=n;body[size-1]=j;
   files.push(await encodeFile(room,j,new File([body],'fixture-'+n+'.bin'),new Blob([new Uint8Array(12288)])));
  }
  const text=big?files[0].text:albumText(files.map(f=>f.text));
  const p=await model.send(n,text);
  const seq=await store.write(author.session,p);
  metrics.files+=files.length;
  for(const [slot,f] of files.entries()){
   baseline.kvGet+=clients.length*f.parts.length;
   baseline.kvPut+=f.parts.length;
   baseline.down+=clients.length*f.parts.reduce((sum,part)=>sum+part.byteLength,0);
   await resumeUpload(media,author.session,room,p.id,slot,f.parts,f.preview);
  }
  for(const [i,{session:s}] of clients.entries()){
   const decoded=i===n?text:await model.read(i,{...p,seq,actor:author.session.uid});
   assert.equal(decoded,text);
   for(const [slot,meta] of entries(decoded).entries()){
    const preview=await media.getPart(s,room,p.id,slot,-1);
    assert.equal((await openThumb(room,meta,preview.data)).size,12288);
    metrics.previewBytes+=preview.data.byteLength;
    const live=new Map([[seq,{id:p.id}]]);
    await store.pull(s,room,seq,59);
    await resume(store,s,room,live);
    assert.ok(live.has(seq));
    // Three out of sixty endpoints additionally open each full file.
    if((i+n+slot)%20!==0)continue;
    const parts=[];
    for(let k=0;k<files[slot].parts.length;k++)parts.push((await media.getPart(s,room,p.id,slot,k)).data);
    const file=await openFile(room,meta,parts);
    const cache=new Map([[seq,{id:p.id}]]);
    await store.pull(s,room,seq,59);
    await resume(store,s,room,cache);
    assert.ok(cache.has(seq));
    assert.equal(file.size,size);
    assert.equal(new Uint8Array(await file.slice(-1).arrayBuffer())[0],slot);
   }
  }
  const [{used}]=await store.run('SELECT used FROM media_budget');
  metrics.peak=Math.max(metrics.peak??0,used);
  console.log('received',n,metrics.kvGet);
  const remove=await author.event(room,'remove',p.id,'',crypto.randomUUID(),59);
  await store.write(author.session,remove);
  await assert.rejects(media.getPart(clients[59].session,room,p.id,0,0),/denied/);
  assert.equal((await kv.list()).keys.length,0);
 }
 assert.equal((await store.run('SELECT used FROM media_budget'))[0].used,0);
 assert.equal(metrics.kvGet,1956);
 Object.assign(metrics,{reads:store.reads,writes:store.writes,baseline,originalBytes:metrics.down-metrics.previewBytes});
 writeFileSync('media-load-40k8.json',JSON.stringify(metrics,null,2));console.log(metrics);
},{kvNamespaces:['MEDIA'],kvPersist:false});
