import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const out=process.argv[2];
const indexIntegrity='sha256-'+createHash('sha256').update(readFileSync(join(out,'index.html'))).digest('base64');
assert.ok(readFileSync(join(out,'sw.js'),'utf8').includes('integrity:'+JSON.stringify(indexIntegrity)));
const origin='https://covo-talk.pages.dev';
const source=readFileSync(join(out,'_worker.js'));
const gate=(await import('data:text/javascript;base64,'+source.toString('base64'))).default;
const env={ASSETS:{fetch:async req=>new Response(readFileSync(join(out,new URL(req.url).pathname)))}};
let active=false;
let mode='active';
let admitted=true;
let invitationReady=false;
let upgradedSessionRequired=false;
const token='Bearer header.'+Buffer.from(JSON.stringify({exp:Math.floor(Date.now()/1000)+900})).toString('base64url')+'.fixture';
env.COVO_AUTH={};
env.COVO_AUTH.fetch=async(url,options)=>{
  if(url==='https://covo-security-api.astro-fray-server.workers.dev/security/v1/account/deletion'){
    assert.equal(options.headers.Authorization,token);
    assert.deepEqual(JSON.parse(options.body),{op:'advance',revision:7});
    return Response.json({stage:'data',revision:8});
  }
  assert.equal(url,'https://covo-security-api.astro-fray-server.workers.dev/security/v1/registration');
  assert.equal(options.headers.Authorization,token);
  if(upgradedSessionRequired && JSON.parse(options.body).sessionProtocol!==1){
    return Response.json({error:'session-upgrade-required'},{status:409});
  }
  return !active ? new Response(null,{status:401}) : Response.json({mode:'closed',admitted,invitationReady,registrationDeviceReady:invitationReady,restrictions:{mode}});
};
const start=(path='/_session/start',op='status',sessionProtocol)=>gate.fetch(new Request(origin+path,{method:'POST',headers:{Origin:origin,Authorization:token,'Content-Type':'application/json'},body:JSON.stringify({op,sessionProtocol})}),env);
const get=(path,Cookie='',extra={})=>gate.fetch(new Request(origin+path,{headers:{Cookie,...extra}}),env);
assert.equal((await start()).status,401);
active=true;
mode='banned';
assert.equal((await start()).status,200);
mode='active';
admitted=false;
assert.match((await start()).headers.get('set-cookie'),/Max-Age=0/);
invitationReady=true;
const prepare=await start('/_session/start','prepareInvite');
const enrollCookie=prepare.headers.getSetCookie().find(v=>v.startsWith('__Host-covo-enroll=')).split(';')[0];
const enrollment='/assets/'+readdirSync('dist/assets').find(file=>file.startsWith('inviteEnrollment-'));
const app='/assets/'+readdirSync('dist/assets').find(file=>file.startsWith('App-'));
assert.equal((await get(enrollment)).status,403);
assert.equal((await get(enrollment,enrollCookie)).status,200);
assert.equal((await get(app,enrollCookie)).status,403);
assert.equal((await get(enrollment,enrollCookie+'a')).status,403);
const standard=await start('/_session/start','prepareRegistration');
const standardCookie=standard.headers.getSetCookie().find(v=>v.startsWith('__Host-covo-enroll=')).split(';')[0];
assert.equal((await get(enrollment,standardCookie)).status,200);
assert.equal((await get(app,standardCookie)).status,403);
admitted=true;
upgradedSessionRequired=true;
const outdated=await start();
assert.equal(outdated.status,409);
assert.equal((await outdated.json()).error,'session-upgrade-required');
assert.equal(outdated.headers.getSetCookie().filter(value=>value.includes('Max-Age=0')).length,2);
assert.equal((await start('/_session/start','status',1)).status,204);
upgradedSessionRequired=false;
const result=await start();
assert.equal(result.status,204);
assert.match(result.headers.get('set-cookie'),/HttpOnly/);
const cookie=result.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
let n=0;
for(const path of readdirSync('dist',{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>join(e.parentPath,e.name).replaceAll('\\','/').slice(4))) {
  if(path==='/.vite/manifest.json' || existsSync(join(out,path)))continue;
  assert.equal((await get(path)).status,403);
  assert.equal((await get(path,cookie+'a')).status,403);
  assert.equal((await get(path,cookie.split(';')[0])).status,403);
  assert.equal((await get(path,cookie,{'Sec-Fetch-Mode':'navigate'})).status,403);
  const res=await get(path,cookie);
  assert.equal(res.status,200);
  assert.match(res.headers.get('Cache-Control'),/no-store/);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(readFileSync('dist'+path)));
  n++;
}
const resume=(body,authorization=token)=>gate.fetch(new Request(origin+'/_session/deletion',{method:'POST',headers:{
  Origin:origin,Authorization:authorization,'Content-Type':'application/json'},body:JSON.stringify(body)}),env);
assert.equal((await resume({op:'advance',revision:7},'')).status,401);
assert.equal((await resume({op:'start'})).status,400);
assert.deepEqual(await (await resume({op:'advance',revision:7})).json(),{stage:'data',revision:8});
assert.ok(n>10);
const now=Date.now();
Date.now=()=>now+1000000;
assert.equal((await get('/assets/'+readdirSync('dist/assets').find(n=>n.startsWith('App-')),cookie)).status,403);
console.log(n+' protected files match the build. Access checks passed.');
