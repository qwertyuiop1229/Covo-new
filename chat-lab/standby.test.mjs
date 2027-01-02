import test from 'node:test';
import assert from 'node:assert/strict';
import {adminService} from './admin-service.mjs';

test('adding approval devices preserves sessions and writes only once per standby key',async()=>{
 const now=Math.floor(Date.now()/1000);
 const backup={pin:'extra',cert:'cert',iv:'nonce',box:'sealed'};
 const reviewer={active:true,registrationSigner:true,manageGrants:true,activePin:'original',standby:backup,recoveredAt:now-60};
 const changes=[];
 let reads=0;
 const handler=adminService({},{
  doc:path=>path,
  runTransaction:fn=>fn({
   get:async path=>{
    assert.equal(path,'reviewers/operator');
    reads++;
    return {data:()=>reviewer};
   },
   update:(path,patch)=>{
    assert.equal(path,'reviewers/operator');
    changes.push(patch);
    Object.assign(reviewer,patch);
   },
  }),
 });
 const add=(overrides={})=>handler(new Request('https://auth.internal/standby',{
  method:'POST',body:JSON.stringify({uid:'operator',mode:'add',at:now,active:'original',backup,cutoff:now,...overrides}),
 }));
 assert.equal((await add()).status,204);
 assert.equal((await add()).status,204);
 assert.equal(reads,2);
 assert.deepEqual(changes,[{additionalPin:'extra'}]);
 assert.equal(reviewer.activePin,'original');
 assert.equal(reviewer.recoveredAt,now-60);
 await assert.rejects(add({at:now-60}),/access/);
 await assert.rejects(add({backup:{...backup,iv:'old'}}),/changed/);
 await assert.rejects(add({active:'obsolete'}),/changed/);
 reviewer.registrationSigner=false;
 await assert.rejects(add(),/access/);
 assert.equal(changes.length,1);
});
