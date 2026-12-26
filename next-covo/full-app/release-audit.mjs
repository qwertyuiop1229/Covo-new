// Offline audit of the tracked deployment recipes. No account or secret is read.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const worker=read('../chat-lab/build-live.mjs'),site=read('../build-setup.mjs');
const config=JSON.parse(read('../firebase.json'));
assert.equal(config.hosting.site,'covo-talk');
assert.equal(config.firestore.rules,'admission/firestore.rules');
assert.doesNotMatch(worker+site+JSON.stringify(config),/ai-studio-applet-webapp-8c740|covo-security-api\.astro-fray/);
const missing=[];
for(const name of ['DIRECT','SIGNALS','CHANNEL_MEDIA','NEXT_AUTH_ADMIN']){
 if(!worker.includes("binding:'"+name+"'")&&!worker.includes("name:'"+name+"'"))missing.push(name);
}
const admin=JSON.parse(read('../chat-lab/wrangler.admin.json'));
assert.equal(admin.name,'covo-next-auth-admin');
assert.ok(admin.workers_dev===false&&admin.preview_urls===false&&!admin.routes&&!admin.route);
assert.ok(worker.includes("service:'"+admin.name+"'"));
assert.ok(worker.includes("id:'714453df75b74450b7ac26d01111a17a'"));
if(!site.includes('full-app/candidate.mjs')||!read('../publish.ps1').includes('build-setup.mjs --full'))missing.push('full shell + styles');
const {candidate}=await import('./candidate.mjs');
await candidate(read('../admission/reviewer.pub').trim());
if(!config.hosting.headers.some(h=>h.headers.some(x=>x.key==='Content-Security-Policy'&&x.value.includes('media-src')&&/media-src[^;]*blob:/.test(x.value))))missing.push('audio/video blob CSP');
console.log('Tracked deployment recipe missing:',missing);
console.log('Manual gates: upgrade D1, verify reviewer pin and claims, private Admin runtime, push credentials, protected delivery, offline session invalidation.');
if(process.argv.includes('--strict')){
 // Static checks alone cannot vouch for remote resources.
 if(missing.length)process.exitCode=1;
 else if(process.env.COVO_NEXT_VERIFIED_PROJECT!=='covo-talk'){
  console.error('Remote readiness not confirmed. Check manual gates before release.');
  process.exitCode=2;
 }
}
