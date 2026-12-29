import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {createSecurityHandler} from '../../security-server/http';
import {notifyForMessage,encodeSecureMessageAction} from '../../../../src/utils/secureMessageActions';
import {notifyDm} from '../../security-server/push';
import type {SecurityStore} from '../../security-server/store';

test('push registration, group mutes, cross-account isolation, expiry and coalescing',async t=>{
  const req=createRequire(new URL('../../cloudflare-worker/package.json',import.meta.url));
  const {Miniflare,convertV4MiniflareOptions}=req('miniflare');
  const bundle=await req('esbuild').build({bundle:true,write:false,format:'esm',stdin:{resolveDir:process.cwd(),contents:`
    import {PushInbox} from './security-server/push.ts';
    export {PushInbox};
    export default {fetch(r,env){return env.P.get(env.P.idFromName('test')).fetch(r)}};
  `}});
  let sent=0;const delivered:string[]=[];
  const runtime=new Miniflare(convertV4MiniflareOptions({
    name:'push',host:'127.0.0.1',cf:false,modules:true,script:bundle.outputFiles[0].text,
    durableObjects:{P:{className:'PushInbox',useSQLite:true}},
    outboundService:async (request:Request)=>{
      assert.match(request.headers.get('authorization')??'',/^vapid t=.+, k=.{87}$/);
      assert.equal(await request.text(),'');
      delivered.push(request.url);sent++;
      return new Response(null,{status:request.url.endsWith('gone')?410:201});
    },
  }));
  t.after(()=>runtime.dispose());
  const endpoint='https://fcm.googleapis.com/fcm/send/abcdefghijklmnopqrstuvwxyz';
  const prefs={dm:true,group:true,muted:['muted'],quiet:false};
  const call=async(op:string,extra:object={})=>runtime.dispatchFetch('https://internal/',{method:'POST',
    body:JSON.stringify({op,uid:'a',endpoint,prefs,targets:['a'],event:'e',...extra})});
  const key=(await (await call('key')).json()).key;
  assert.equal(key.length,87);
  assert.equal((await (await call('key')).json()).key,key);
  assert.equal((await call('save',{endpoint:'https://example.org/abc'})).status,400);
  assert.equal((await call('save')).status,200);
  assert.equal((await call('test',{uid:'b'})).status,409);
  assert.equal((await (await call('deliver',{server:'muted'})).json()).count,0);
  assert.equal((await (await call('deliver',{server:'allowed'})).json()).count,1);
  assert.equal((await (await call('deliver',{event:'other'})).json()).count,0);
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.equal(sent,1);
  await call('remove');
  assert.equal((await (await call('interested')).json()).yes,false);
  await call('save',{endpoint:endpoint+'gone'});
  const gone=await call('test',{endpoint:endpoint+'gone'}); assert.equal(gone.status,502,(await gone.text()).slice(0,350));
  assert.equal((await (await call('interested')).json()).yes,false);
  assert.equal(sent,2);
  const phone=endpoint+'phone';
  await call('save');await call('save',{endpoint:phone});
  await call('read',{events:['early']});
  assert.equal((await (await call('interested',{event:'early'})).json()).yes,false);
  await call('deliver',{event:'opened'});
  await call('read',{events:['opened']});
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.equal(sent,2);
  await Promise.all([call('deliver',{event:'a1',targets:['a','a']}),call('deliver',{event:'a2'})]);
  await call('read',{events:['a2']});
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.deepEqual(delivered.slice(2).sort(),[endpoint,phone].sort());
  assert.equal((await (await call('interested',{event:'a1'})).json()).yes,false);
  await call('purge');
  await call('save');
  await call('deliver',{event:'cancelled'});
  await call('remove');
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.equal(sent,4);
  await call('save');
  await call('save',{endpoint:phone});
  await call('update',{prefs:{...prefs,muted:[]}});
  await call('deliver',{event:'last-enabled'});
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.deepEqual(delivered.slice(4).sort(),[endpoint,phone].sort());
  await call('purge');
  await call('save');
  await call('save',{endpoint:endpoint+'gone'});
  await call('deliver',{event:'fallback'});
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.deepEqual(delivered.slice(6).sort(),[endpoint,endpoint+'gone'].sort());
  await call('purge');
  await call('save');
  await call('deliver',{event:'muted-before-dispatch',server:'allowed'});
  await call('update',{prefs:{...prefs,muted:['allowed']}});
  await new Promise(resolve=>setTimeout(resolve,2500));
  assert.equal(sent,8);

  // Twenty independent users, two endpoints each. Half read all five posts.
  const users=Array.from({length:20},(_,n)=>'bench-'+n);
  for(const uid of users){
    for(const device of ['pc','phone'])await call('save',{uid,endpoint:endpoint+uid+device});
  }
  const posts=users.map(()=>Array.from({length:5},()=>crypto.randomUUID()));
  for(const [i,uid] of users.entries()){
    const receipt={uid,events:posts[i]};
    if(i%4===0)await call('read',receipt);
    for(const event of posts[i])await call('deliver',{event,targets:[uid,uid]});
    if(i%4===2)await call('read',receipt);
  }
  await new Promise(resolve=>setTimeout(resolve,3100));
  assert.deepEqual(delivered.slice(8).sort(),users.filter((_,i)=>i%2).flatMap(uid=>[endpoint+uid+'phone',endpoint+uid+'pc']).sort());
  await call('purge');
  await call('save');
  assert.equal((await call('test')).status,200);
  assert.equal((await call('test')).status,429);
  assert.equal((await (await call('interested',{event:'after-test'})).json()).yes,true);
  t.diagnostic('100 events, 40 subscriptions, 50 seen before dispatch, 20 provider requests');
});
test('DM push needs a fresh receipt from the caller and no block, no reads for unsubscribed peers',async()=>{
  const message=crypto.randomUUID();
  let route="";
  let reads=0, sent=0, blocked=false, interested=false;
  const item={id:message,sender:'a',recipient:'b',createdAt:{value:new Date().toISOString()}};
  const db={transaction:(f:any)=>f({read:async(path:string)=>{reads++;if(path.startsWith('dmThreads/'))route=path;return path.includes('blocked')?(blocked?{}:undefined):item;}})} as SecurityStore;
  const call=async(data:any)=>{if(data.op==='deliver')sent++;return Response.json({yes:interested})};
  const run=(sender='a')=>notifyDm(db,call,sender,{thread:'a__b',recipient:'b',message});
  await run(); assert.equal(reads,0);
  interested=true; await run('x'); assert.equal(sent,0);
  blocked=true; await run(); assert.equal(sent,0);
  blocked=false; await run(); assert.equal(sent,1);
  const linked=()=>notifyDm(db,call,'a',{thread:'a__b',recipient:'b',message,linked:true});
  await linked();assert.equal(sent,2);
  assert.equal(route,'dmThreads/a__b/linkedMessages/'+message);
  blocked=true;await linked();assert.equal(sent,2);
  blocked=false;
  item.createdAt.value=new Date(0).toISOString(); await linked();await run(); assert.equal(sent,2);
});


test('push reads use the signed-in account only, are bounded, and do not consume the settings budget',async()=>{
  const captured:object[]=[];
  const handler=createSecurityHandler({verifyIdToken:async(token:string)=>({
    uid:'me',email_verified:token!=='unverified',...(token==='device' && {covoDevice:'test'})
  })} as any,{} as SecurityStore,'https://local.test',undefined,undefined,undefined,undefined,undefined,
  async data=>{captured.push(data);return Response.json({enabled:true})});
  async function post(data:object,token='me'){
    return (await handler(new Request('https://local.test/security/v1/push',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify(data)
    }),()=>{})).status;
  }
  const events=[crypto.randomUUID()];
  const body={op:'read',uid:'not-me',events,text:'discarded'};
  assert.equal(await post(body,'unverified'),403);
  assert.equal(await post(body,'device'),403);
  assert.equal(await post({...body,events:['private']}),400);
  assert.equal(await post({...body,events:Array(33).fill(events[0])}),400);
  assert.equal(await post(body),204);
  assert.deepEqual(captured,[{op:'read',uid:'me',events}]);
  for(let i=0;i<9;i++)assert.equal(await post(body),204);
  assert.equal(await post(body),429);
  assert.equal(await post({op:'key'}),200);
});
test('new content notifies, encrypted controls are silent',()=>{
  const target=crypto.randomUUID();
  assert.equal(notifyForMessage('normal'),true);
  assert.equal(notifyForMessage(encodeSecureMessageAction({type:'reply',target,text:'reply'})),true);
  assert.equal(notifyForMessage(encodeSecureMessageAction({type:'retract',target})),false);
  for(const on of [true,false]){
    assert.equal(notifyForMessage(encodeSecureMessageAction({type:'pin',target,on})),false);
    assert.equal(notifyForMessage(encodeSecureMessageAction({type:'reaction',target,on,emoji:'👍'})),false);
  }
});
