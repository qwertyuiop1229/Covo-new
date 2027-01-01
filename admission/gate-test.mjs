import assert from 'node:assert/strict';
import {build} from 'esbuild';
const js=(await build({stdin:{contents:"export * from './gate';export {prove} from './device-proof';export {sign} from './approval';export {createDeviceVault,unlockDeviceVault,encode} from '../src/crypto/deviceKeys'",resolveDir:process.cwd()},write:false,platform:'browser',format:'esm',bundle:true})).outputFiles[0];
const {prove,sign,deliver,createDeviceVault,unlockDeviceVault,encode}=await import('data:text/javascript;base64,'+Buffer.from(js.contents).toString('base64'));
const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
const pin=encode(await crypto.subtle.exportKey('spki',pair.publicKey));
const scope=JSON.stringify(['https://covo-talk.web.app','covo-talk-(default)']);
const uid='example',email='example@example.com',now=Math.floor(Date.now()/1000);
const secret=crypto.randomUUID(),vault=await createDeviceVault(uid,secret),keys=vault.publicKeys;
const {deviceSigningKey}=await unlockDeviceVault(vault,secret);
const entry={email,provider:'password',keys,created:{seconds:now,nanoseconds:123456000}};
const signature=await sign(pair.privateKey,scope,uid,entry);
const fields={email:{stringValue:email},provider:{stringValue:entry.provider},signature:{stringValue:signature},
 status:{stringValue:'approved'},created:{timestampValue:new Date(now*1000).toISOString().replace('.000Z','.123456Z')},
 keys:{mapValue:{fields:Object.fromEntries(Object.entries(keys).map(([k,v])=>[k,k==='version'?{integerValue:String(v)}:{stringValue:v}]))}}};
const claims={aud:'covo-talk',iss:'https://securetoken.google.com/covo-talk',sub:uid,email,email_verified:true,auth_time:now,exp:now+3600};
let reads=0;
async function check(status,{identity={},childDoc,device=deviceSigningKey,policy={},doc={},token={},redirect=false,fail=false,anonymous=false,expired=false,wrong=false,missing=false}={}){
 const raw='test.'+Buffer.from(JSON.stringify({...claims,...token})).toString('base64url')+'.test';
 const response=await deliver(new Request('https://example.invalid/app',{headers:anonymous?{}:{Authorization:'Bearer '+raw,'X-Covo-Device':missing?'':await prove(wrong?pair.privateKey:device,raw,Date.now()-(expired?90000:0))}}),
 {active:true,pin,apiKey:'test',...policy},async()=>{reads++;return new Uint8Array([1])},async (url,opts)=>{
  assert.equal(opts.redirect,"manual");
  if(redirect)return Response.redirect("https://example.invalid/blocked");
  if(fail)throw Error();
  return Response.json(url.includes('lookup')?{users:[{localId:uid,email,emailVerified:true,validSince:String(now),...identity}]}:{fields:url.includes('/secondDevice/')?childDoc:{...fields,...doc}});
 });
 assert.equal(response.status,status);
 assert.match(response.headers.get('cache-control'),/no-store/);
}
await check(200);
for(const item of [{identity:{emailVerified:false},token:{email_verified:false,firebase:{sign_in_provider:'password'}}},{identity:{emailVerified:false},token:{email_verified:false,firebase:{sign_in_provider:'google.com'}}},{redirect:true},{expired:true},{wrong:true},{missing:true},{anonymous:true},{fail:true},{policy:{active:false}},{policy:{pin:''}},{identity:{disabled:true}},
 {identity:{validSince:now+10}},{token:{aud:'old'}},{token:{exp:now}},{doc:{status:{stringValue:'revoked'}}},
 {doc:{signature:{stringValue:'A'.repeat(86)}}},{doc:{provider:{stringValue:'google.com'}}}])await check(403,item);
assert.equal(reads,1);
console.log('admission gate 18 passed');

const other=await createDeviceVault(uid,secret),device=(await unlockDeviceVault(other,secret)).deviceSigningKey;
for(const method of ['admin','device']){
 const purpose=JSON.stringify(['Covo link v1',scope,method,keys.deviceId]);
 const signer=method==='admin'?pair.privateKey:deviceSigningKey;
 const child={...entry,keys:other.publicKeys};
 const childDoc={...fields,method:{stringValue:method},parentId:{stringValue:keys.deviceId},reviewer:{stringValue:method==='admin'?'reviewer':uid},
  keys:{mapValue:{fields:Object.fromEntries(Object.entries(child.keys).map(([k,v])=>[k,k==='version'?{integerValue:String(v)}:{stringValue:v}]))}},
  signature:{stringValue:await sign(signer,purpose,uid,child)}};
 const opts={childDoc,device,policy:{allowLinked:true}};
 await check(200,opts);
 const third=await createDeviceVault(uid,secret),thirdEntry={...entry,keys:third.publicKeys};
 const thirdKey=(await unlockDeviceVault(third,secret)).deviceSigningKey;
 const old=child.keys.deviceId,thirdPurpose=JSON.stringify(['Covo link v1',scope,'device',keys.deviceId,old,'2','']);
 const grant={...childDoc,method:{stringValue:'device'},reviewer:{stringValue:uid},old:{stringValue:old},slot:{stringValue:'2'},
  chain:{arrayValue:{values:[{mapValue:{fields:childDoc}}]}},
  keys:{mapValue:{fields:Object.fromEntries(Object.entries(third.publicKeys).map(([k,v])=>[k,k==='version'?{integerValue:String(v)}:{stringValue:v}]))}},
  signature:{stringValue:await sign(device,thirdPurpose,uid,thirdEntry)}};
 const attempt=(status,patch)=>check(status,{...opts,device:thirdKey,childDoc:{...childDoc,extras:{mapValue:{fields:{2:{mapValue:{fields:{...grant,...patch}}}}}}}});
 await attempt(200,{});
 await attempt(403,{chain:undefined});
 await attempt(403,{signature:{stringValue:await sign(thirdKey,thirdPurpose,uid,thirdEntry)}});
 await attempt(403,{reviewer:{stringValue:'someone-else'}});
 await attempt(403,{chain:{arrayValue:{values:[{mapValue:{fields:{...childDoc,status:{stringValue:'pending'}}}}]}}});
 const loggedOut={...childDoc,signedOutAt:{integerValue:String(now)}};
 await check(403,{...opts,childDoc:loggedOut});
 await check(200,{...opts,childDoc:loggedOut,token:{auth_time:now+1}});
 await check(403,{...opts,policy:{}});
 await check(403,{...opts,doc:{status:{stringValue:'revoked'}}});
 for(const change of [{method:{stringValue:method==='admin'?'device':'admin'}},{status:{stringValue:'pending'}},
  {parentId:{stringValue:'stale'}},{signature:{stringValue:await sign(signer,'decline:'+purpose,uid,child)}}])
   await check(403,{...opts,childDoc:{...childDoc,...change}});
}
assert.equal(reads,7);
console.log('40K-8 linked gate, denial, obsolete parent, per-device logout and fresh login passed');
