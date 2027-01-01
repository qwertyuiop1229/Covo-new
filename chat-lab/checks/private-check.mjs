import assert from 'node:assert/strict';
import {adapter} from '../private-admin.mjs';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../package.json',import.meta.url))('miniflare');
const code=(await build({entryPoints:['private-admin.mjs'],bundle:true,write:false,format:'esm'})).outputFiles[0].text;
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:true,script:code,compatibilityDate:'2026-01-01'}));
try{
 assert.equal((await mf.dispatchFetch('https://public.invalid/signer',{method:'POST'})).status,403);
 assert.equal((await mf.dispatchFetch('https://auth.internal/signer',{method:'POST',body:JSON.stringify({uid:'qa',revision:1,enabled:true})})).status,503);
 console.log('private Worker runs; public origin and missing secret rejected');
}finally{await mf.dispose()}
const now=Math.floor(Date.now()/1000);
const requests=[];
const fake=adapter(async(url,body)=>{
 requests.push([url,body]);
 return url.endsWith(':lookup')?{users:[{localId:'tester',validSince:String(now-2)}]}:{localId:'tester'};
});
const revoke=cutoff=>fake(new Request('https://auth.internal/revoke',{method:'POST',body:JSON.stringify({uid:'tester',cutoff})}));
assert.equal((await revoke(now-86400)).status,400);
assert.equal(requests.length,0);
assert.equal((await revoke(now)).status,204);
assert.equal(requests.length,2);
assert.ok(requests.every(([url])=>url.startsWith('https://identitytoolkit.googleapis.com/v1/projects/covo-talk/accounts:')));
assert.deepEqual(requests[1][1],{localId:'tester',validSince:String(now)});
console.log('private identity cutoff payload and stale denial passed');
const root='http://127.0.0.1:8793/v1/projects/demo-covo-40b/databases/(default)/documents';
const call=async(url,body,missing)=>{
 if(!url.startsWith(root))throw Error('local only');
 const res=await fetch(url,{signal:AbortSignal.timeout(6000),method:body?'POST':'GET',headers:{Authorization:'Bearer owner','content-type':'application/json'},body:JSON.stringify(body),redirect:'error'});
 if(res.status===404&&missing)return null;
 if(!res.ok)throw Error('local REST '+res.status);
 return JSON.parse((await res.text()).replaceAll('projects/demo-covo-40b/','projects/covo-talk/'));
};
const uid='offline-proof-'+crypto.randomUUID();
const path='reviewers/'+uid;
const doc={name:root.split('/v1/')[1]+'/'+path,fields:{active:{booleanValue:true},registrationSigner:{booleanValue:true}}};
const run=adapter((url,body,missing)=>{
 assert.ok(!body?.writes?.some(write=>write.delete),'The production Admin service has no document delete permission');
 return call(url.replace('https://firestore.googleapis.com/v1/projects/covo-talk', 'http://127.0.0.1:8793/v1/projects/demo-covo-40b'),body&&JSON.parse(JSON.stringify(body).replaceAll('projects/covo-talk/','projects/demo-covo-40b/')),missing);
});
const admission=settings=>run(new Request('https://auth.internal/admission',{method:'POST',body:JSON.stringify(settings)}));
const admissionDocs=['admission','admissionScope'].map(name=>root+'/serviceState/'+name);
try{
 const timed={revision:1,paused:true,until:Date.now()+60000,scope:{audience:'except',accounts:['tester']}};
 assert.equal((await admission(timed)).status,204);
 assert.equal((await admission(timed)).status,204);
 assert.equal(Date.parse((await call(admissionDocs[0])).fields.until.timestampValue),timed.until);
 assert.equal((await call(admissionDocs[1])).fields.audience.stringValue,'except');
 const stopped={revision:2,paused:true,until:null};
 assert.equal((await admission(stopped)).status,204);
 assert.equal((await call(admissionDocs[0])).fields.until.nullValue,null);
 assert.deepEqual((await call(admissionDocs[1])).fields,{revision:{integerValue:'2'}});
 const released={revision:3,paused:false,until:null};
 assert.equal((await admission(released)).status,204);
 assert.equal((await admission(released)).status,204);
 assert.equal((await call(admissionDocs[0])).fields.paused.booleanValue,false);
 console.log('REST timed stop, replay, indefinite stop, scope removal and release passed');
}finally{
 await call(root+':commit',{writes:admissionDocs.map(url=>({delete:url.split('/v1/')[1]}))});
}
const change=(revision,enabled)=>run(new Request('https://auth.internal/signer',{method:'POST',body:JSON.stringify({uid,revision,enabled})}));
await call(root+':commit',{writes:[{update:doc}]});
try{
 assert.equal((await change(1,true)).status,204);
 assert.equal((await call(root+'/'+path)).fields.registrationAllowed.booleanValue,true);
 assert.equal((await change(2,false)).status,204);
 await assert.rejects(change(1,true),/changed/);
 const fields=(await call(root+'/'+path)).fields;
 assert.ok(fields.active.booleanValue&&!fields.registrationAllowed.booleanValue);
 const parent=root.split('/v1/')[1]+'/applications/'+uid;
 const record=root.split('/v1/')[1]+'/keyRecovery/'+uid;
 const primary='p'.repeat(22);
 const idKey=id=>({mapValue:{fields:{deviceId:{stringValue:id}}}});
 await call(root+':commit',{writes:[{update:{name:parent,fields:{status:{stringValue:'approved'},keys:idKey(primary)}}}]});
 try{
  const ref=root.split('/v1/')[1]+'/secondDevice/'+uid;
  const old='a'.repeat(22),prior='b'.repeat(22),other='c'.repeat(22);
  const timestamp='2026-01-01T00:00:00.123456Z';
  const request=(op,device,id=old)=>run(new Request('https://auth.internal/'+op,{method:'POST',body:JSON.stringify({uid,device,old:id})}));
  const stop=(device,id=old)=>request('stopDevice',device,id);
  await call(root+':commit',{writes:[{update:{name:ref,fields:{
   status:{stringValue:'approved'},parentId:{stringValue:primary},keys:idKey(old),retired:{arrayValue:{values:[{stringValue:prior}]}},
   extras:{mapValue:{fields:{'2':{mapValue:{fields:{keys:idKey(other),status:{stringValue:'approved'},created:{timestampValue:timestamp}}}}}}}
  }}}]});
  try{
   await assert.rejects(stop('x'.repeat(22)),/access/);
   await assert.rejects(stop(primary,'z'.repeat(22)),/changed/);
   await assert.rejects(request('logoutDevice',old,other),/access/);
   const signedOut=(await (await request('logoutDevice',primary,other)).json()).signedOutAt;
   const row=(await call(root+'/secondDevice/'+uid)).fields;
   const extra=row.extras.mapValue.fields['2'].mapValue.fields;
   assert.equal(extra.signedOutAt.integerValue,String(signedOut));
   assert.equal(extra.created.timestampValue,timestamp);
   assert.ok(!row.signedOutAt);
   assert.equal((await stop(old)).status,204);
   assert.equal((await stop(primary)).status,204);
   assert.deepEqual((await call(root+'/secondDevice/'+uid)).fields.retired.arrayValue.values.map(x=>x.stringValue),[prior,old]);
   assert.ok((await call(root+'/streamControl/generation')).fields.changed.timestampValue);
   console.log('REST linked logout, preservation of signed timestamp, self removal and retry passed');
  }finally{await call(root+':commit',{writes:[{delete:ref}]})}
  // Exercise the REST transaction adapter, including its timestamp precision.
  const child='d'.repeat(22),pub='test-primary',grant={parentId:primary,old,method:'device',
   keys:{deviceId:child},signature:'s'.repeat(86),created:{seconds:now,nanoseconds:123456000}};
  const string=stringValue=>({stringValue});
  const stamp=new Date(now*1000).toISOString().replace('.000Z','.123456Z');
  const exchange=(patch={})=>run(new Request('https://auth.internal/exchangeDevice',{method:'POST',
    body:JSON.stringify({uid,device:primary,old,grant,at:now,pub,...patch})}));
  const rootKeys=idKey(primary);
  rootKeys.mapValue.fields.deviceSigningPublicKey=string(pub);
  await call(root+':commit',{writes:[{update:{name:parent,fields:{status:string('approved'),keys:rootKeys}}},
   {update:{name:ref,fields:{status:string('approved'),keys:idKey(old),parentId:string(primary),
    swap:{mapValue:{fields:{parentId:string(primary),method:string('device'),old:string(old),keys:idKey(child),
     status:string('pending'),created:{timestampValue:stamp}}}},
    extras:{mapValue:{fields:{'2':{mapValue:{fields:{keys:idKey(other),status:string('approved'),created:{timestampValue:timestamp}}}}}}}
   }}}]});
  try{
   assert.equal((await exchange({device:old})).status,400);
   await assert.rejects(exchange({device:prior}),/access/);
   await assert.rejects(exchange({grant:{...grant,created:{...grant.created,nanoseconds:123000000}}}),/expired/);
   assert.equal((await exchange()).status,204);
   assert.equal((await exchange()).status,204);
   const result=(await call(root+'/secondDevice/'+uid)).fields;
   assert.equal(result.created.timestampValue,stamp);
   assert.equal(result.extras.mapValue.fields['2'].mapValue.fields.created.timestampValue,timestamp);
   assert.deepEqual(result.retired.arrayValue.values,[string(old)]);
   console.log('linked exchange: signer, request, retry and microseconds passed');
  }finally{await call(root+':commit',{writes:[{delete:ref}]})}
  const save=(id,previous,device=primary)=>run(new Request('https://auth.internal/backup',{method:'POST',body:JSON.stringify({uid,device,previous,backup:{id,version:1,code:{iv:'test',ciphertext:'fixture'}}})}));
  await assert.rejects(save('a',null,'other'),/access/);
  assert.equal((await save('a',null)).status,204);
  assert.equal((await save('a',null)).status,204);
  await assert.rejects(save('b',null),/changed/);
  assert.equal((await save('b','a')).status,204);
  assert.equal((await call(root+'/keyRecovery/'+uid)).fields.backup.mapValue.fields.id.stringValue,'b');
  console.log('REST backup conflict, device gate, retry, rotation passed');
 }finally{await call(root+':commit',{writes:[{delete:parent},{delete:record}]})}
 console.log('private REST transaction granted, revoked, stale replay rejected');
}finally{await call(root+':commit',{writes:[{delete:doc.name}]})}
