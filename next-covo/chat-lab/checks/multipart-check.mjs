import {isolated,client,channel,seed} from '../fixture.mjs';
import {install} from '../expiry.mjs';
import {attachStorage} from '../expiry-assets.mjs';
import {encodeFile,openFile} from '../media-file.mjs';
import assert from 'node:assert/strict';
const [a,b]=await Promise.all(['a','b'].map(client));
const room='dm/multi/expiry/parts';
const chunk=24*1024*1024;
await assert.rejects(encodeFile(room,0,{size:chunk*2+1}),/size/);
await assert.rejects(encodeFile(room,5,{size:1}),/slot/);
const {text,parts}=await encodeFile(room,0,new File([new Uint8Array(chunk+1)],'part.bin'));
await assert.rejects(openFile(room,text,parts.slice(1)),/incomplete/);
await assert.rejects(openFile(room,text,[...parts].reverse()));
await assert.rejects(openFile('other',text,parts));
const bad=parts[1].slice(0); new Uint8Array(bad)[0]^=1;
await assert.rejects(openFile(room,text,[parts[0],bad]));
await isolated(async (s,mf)=>{
 const kv=await mf.getKVNamespace('MEDIA');
 await seed(s,[a,b],room);await install(s,room);
 const model=await channel(room,[a,b]);
 const p=await model.send(0,text);await s.write(a.session,p);
 let failPut=2,failDelete=0;
 const media=await attachStorage(s,{
  put(...args){if(--failPut===0)return Promise.reject(Error('interrupted'));return kv.put(...args)},
  get(...args){return kv.get(...args)},
  delete(k){if(--failDelete===0)return Promise.reject(Error('interrupted'));return kv.delete(k)}
 });
 const send=()=>media.uploadParts(a.session,room,p.id,0,parts);
 const get=()=>media.getParts(b.session,room,p.id,0);
 await assert.rejects(send(),/interrupted/);
 await assert.rejects(get(),/denied/);
 assert.equal((await kv.list()).keys.length,0);
 const results=await Promise.allSettled([send(),send()]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await kv.list()).keys.length,2);
 assert.equal((await openFile(room,text,await get())).size,chunk+1);
 const used=async()=> (await s.run('SELECT used FROM media_budget'))[0].used;
 const before=await used();
 assert.equal(before,parts.reduce((n,p)=>n+p.byteLength,0));
 await s.run('UPDATE media_budget SET ceiling=used+2048');
 const race=await Promise.allSettled([1,2].map(slot=>media.upload(a.session,room,p.id,slot,new ArrayBuffer(2048))));
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 assert.equal(await used(),before+2048);
 assert.equal((await kv.list()).keys.length,3);
 failDelete=2;
 await s.write(a.session,await a.event(room,'remove',p.id,'',undefined,1));
 await assert.rejects(get(),/denied/);
 assert.equal((await kv.list()).keys.length,1);
 assert.equal(await media.drain(),1);
 assert.equal((await kv.list()).keys.length,0);
 assert.equal(await used(),0);
 console.log('multipart boundaries, interruption, duplicate send, tamper and delete retry OK');
},{kvNamespaces:['MEDIA'],kvPersist:false});
