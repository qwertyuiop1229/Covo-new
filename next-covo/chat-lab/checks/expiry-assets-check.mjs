import {isolated,client,channel,seed} from '../fixture.mjs';
import {install,maintain,week} from '../expiry.mjs';
import {attachStorage,storage} from '../expiry-assets.mjs';
import assert from 'node:assert/strict';
const [a,b]=await Promise.all(['a','b'].map(client));
const room='dm/multi/expiry/assets';
await isolated(async (store,mf)=>{
 const kv=await mf.getKVNamespace('MEDIA');
 let reads=0,writes=0,deletes=0,fail=false,onPut,onGet;
 const instrument={
  async put(...args){writes++;await kv.put(...args);if(onPut)await onPut()},
  async get(...args){reads++;const data=await kv.get(...args);if(onGet)await onGet();return data},
  async delete(k){deletes++;if(fail)throw Error('interrupted');await kv.delete(k)}
 };
 await seed(store,[a,b],room);await install(store,room);
 const media=await attachStorage(store,instrument),model=await channel(room,[a,b]);
 const posts=[];
 for(let i=0;i<105;i++){
  const p=await model.send(0,'asset '+i);
  posts.push(p);await store.write(a.session,p);
 }
 const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
 const plain=new TextEncoder().encode('private fixture');
 const seal=async(id,slot)=>{
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const additionalData=new TextEncoder().encode(JSON.stringify([room,id,slot]));
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,plain);
  return new Uint8Array([...iv,...new Uint8Array(data)]).buffer;
 };
 const put=async(i,slot=0,s=a.session)=>media.upload(s,room,posts[i].id,slot,await seal(posts[i].id,slot));
 const get=i=>media.get(b.session,room,posts[i].id,0);
 const remove=async i=>store.write(a.session,await a.event(room,'remove',posts[i].id,'',undefined,1));
 await assert.rejects(put(0,0,b.session),/denied/);
 assert.equal(writes,0);
 for(let i=0;i<5;i++)await put(0,i);
 await put(1);await put(2);await put(104);
 const data=await get(0);
 const additionalData=new TextEncoder().encode(JSON.stringify([room,posts[0].id,0]));
 assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData},key,data.slice(12))),plain);
 await assert.rejects(put(0),/stale/);
 fail=true;await remove(0);
 await assert.rejects(get(0),/denied/);
 assert.equal(reads,1);assert.equal((await store.run('SELECT count(*) n FROM media WHERE gone=1'))[0].n,5);
 fail=false;store.media=storage(store,instrument);
 assert.equal(await store.media.drain(),5);
 onGet=()=>remove(1);await assert.rejects(get(1),/gone/);onGet=null;
 onPut=()=>remove(3);await assert.rejects(put(3),/stale/);onPut=null;
 await maintain(store,room,Date.now()+week+10000);
 await assert.rejects(get(2),/denied/);
 assert.ok(await get(104));
 assert.equal((await kv.list()).keys.length,1);
 await store.run('UPDATE media SET expires=unixepoch()-1');
 await assert.rejects(get(104),/denied/);
 await store.media.drain();
 assert.equal((await store.run('SELECT count(*) n FROM media'))[0].n,0);
 await put(103);
 assert.ok(await get(103));
 await store.run("INSERT INTO blocks VALUES('b','a')");
 await assert.rejects(get(103),/denied/);
 console.log('KV encrypted, five slots, withdrawal, retry, race, expiry, block OK',{reads,writes,deletes});
},{kvNamespaces:['MEDIA'],kvPersist:false});
