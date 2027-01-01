import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {version} from '../windows-beta.mjs';
const dir=process.argv[2];
if(!dir)throw Error('Pass an absolute sealed beta candidate directory');
const script=(await build({entryPoints:['live-worker.mjs'],format:'esm',bundle:true,write:false})).outputFiles[0].text;
let owner=false;
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:"127.0.0.1",modules:true,script,compatibilityDate:'2026-01-01',durableObjects:{SIGNALS:{className:'DirectSignals',useSQLite:true}},kvNamespaces:['CHANNEL_MEDIA'],d1Databases:['DIRECT'],outboundService:async r=>{
 const u=new URL(r.url);
 if(u.hostname==='firestore.googleapis.com')return Response.json({fields:Object.fromEntries(['registrationSigner','active','manageGrants','owner'].map(k=>[k,{booleanValue:k==='owner'?owner:true}]))});
 if(u.hostname==='github.com'&&u.pathname.endsWith('CovoSetup.exe.enc'))return new Response(readFileSync(dir+'/beta/CovoSetup.exe.enc'));
 return new Response(null,{status:403});
}}));
try{
const db=await mf.getD1Database('DIRECT');await db.exec('CREATE TABLE users(uid TEXT,disabled INTEGER,cutoff INTEGER);CREATE TABLE next_grants(uid TEXT,rights TEXT,revision INTEGER)');
await (await mf.getKVNamespace('CHANNEL_MEDIA')).put('windows-beta:'+version,readFileSync(dir+'/beta/key.bin'));
const stageKey=readFileSync(dir+'/beta/stage.bin');
await (await mf.getKVNamespace('CHANNEL_MEDIA')).put('windows-stage:'+version,stageKey);
const origin='https://covo-talk.web.app';
const claims=Buffer.from(JSON.stringify({sub:'test',auth_time:Math.floor(Date.now()/1000)})).toString('base64url');
const nonce=crypto.getRandomValues(new Uint8Array(32)),challenge=Buffer.from(await crypto.subtle.digest('SHA-256',nonce)).toString('hex');
const send=action=>mf.dispatchFetch('https://test.local/direct',{method:'POST',headers:{Origin:origin,Authorization:'Bearer test.'+claims+'.test'},body:JSON.stringify({op:'control',cmd:'windowsBeta',action,version,challenge})});
const exe=readFileSync(dir+'/CovoSetup.exe');
const proof=async file=>Buffer.concat([nonce,Buffer.from(await crypto.subtle.digest('SHA-256',file))]);
const confirm=async(op='confirm',file=exe)=>mf.dispatchFetch('https://test.local/windows/beta/'+op,{method:'POST',body:await proof(file)});
assert.equal((await confirm('status')).status,202);
for(const a of ['download','status','approve','stage'])assert.equal((await send(a)).status,403);
owner=true;
const stage=await send('stage');
assert.equal(stage.headers.get('Cache-Control'),'no-store');
const {createDecipheriv}=await import('node:crypto');
const encrypted=readFileSync(dir+'/beta/app.gz.enc');
const cipher=createDecipheriv('aes-256-cbc',Buffer.from((await stage.json()).key,'base64'),encrypted.subarray(0,16));
assert(Buffer.concat([cipher.update(encrypted.subarray(16)),cipher.final()]).equals(readFileSync(dir+'/app.gz')));
assert.equal((await send('status')).status,200);
const download=await send('download');
assert.equal(download.status,200);assert(Buffer.from(await download.arrayBuffer()).equals(readFileSync(dir+'/CovoSetup.exe')));
assert.equal((await send('approve')).status,204);
if(process.platform==='win32'){
 const {checkRuntime}=await import('../../windows/checks/approval-runtime.mjs');
 await checkRuntime(dir,(await mf.ready).origin,nonce);
}
const changed=Buffer.from(exe);changed[changed.length-1]^=1;
assert.equal((await confirm('confirm',changed)).status,409);
assert.equal((await confirm('status')).status,204);
assert.equal((await confirm('status')).status,204);
assert.deepEqual((await Promise.all([confirm(),confirm()])).map(r=>r.status).sort(),[204,403]);
await db.exec("INSERT INTO users VALUES ('test',1,0)");
assert.equal((await send('download')).status,403);
console.log('Miniflare passed: role gating, KV key + WebCrypto download, race between two confirmations, disabled owner');
}finally{await mf.dispose()}
