import assert from 'node:assert/strict';
import {isolated} from '../fixture.mjs';
import {channelFiles} from '../channel-files.mjs';
await isolated(async(store,mf,restart)=>{
 const kv=await mf.getKVNamespace('MEDIA');
 await store.run('CREATE TABLE team_cleanup(tag TEXT PRIMARY KEY,expires INTEGER NOT NULL) WITHOUT ROWID');
 await store.run('CREATE TABLE channel_posts(room TEXT,id TEXT,body TEXT)');
 await store.run("INSERT INTO channel_posts VALUES('r','live','ciphertext')");
 const broken=await channelFiles(store,{delete:async tag=>{
  if(tag==='k2')throw Error('offline');
  await kv.delete(tag);
 }});
 for(let i=0;i<4;i++){
  await kv.put('k'+i,'encrypted');
  await store.run("INSERT INTO channel_parts VALUES('r',?,?,0,?,unixepoch()+500+?,1,9)",i===3?'live':'gone',i,'k'+i,i);
 }
 assert.equal(await broken.clean('r','live'),0);
 await assert.rejects(broken.clean('r','gone'),/offline/);
 assert.equal((await store.run("SELECT * FROM channel_parts WHERE post='gone'")).length,0);
 assert.deepEqual((await store.run('SELECT tag FROM team_cleanup')).map(x=>x.tag),['k2']);
 const resumed=await restart();
 const files=await channelFiles(resumed,{delete:async tag=>{assert.equal(tag,'k2');await resumed.testKv.delete(tag)}},false);
 assert.equal(await files.sweep(),1);
 assert.equal(await files.sweep(),0);
 for(const key of ['k0','k1','k2'])assert.equal(await resumed.testKv.get(key),null);
 assert.equal(await resumed.testKv.get('k3'),'encrypted');
}, {restartLab:true,kvNamespaces:['MEDIA']});
console.log('KV interrupted cleanup, D1 restart and replay passed');
