import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {releaseCandidate} from '../full-app/candidate.mjs';
const {apiKey,projectId}=await (await fetch('https://covo-talk.web.app/__/firebase/init.json')).json();
const pin=readFileSync('../admission/reviewer.pub','utf8').trim();
assert.equal(projectId,'covo-talk');assert.ok(apiKey&&pin.length===122);
const bundle=(await build({entryPoints:['friends.mjs'],bundle:true,format:'esm',minify:true,write:false,legalComments:'inline'})).outputFiles[0].text;
assert.doesNotMatch(bundle,/ai-studio-applet|covo-security-api|demo-covo|mockGoogle|BEGIN PRIVATE KEY/);
writeFileSync('private.generated.txt',bundle);
const {workspace,operator}=await releaseCandidate(pin);
const ui=JSON.stringify({workspace,operator});
writeFileSync('ui.generated.json',ui);
writeFileSync('wrangler.live.generated.json',JSON.stringify({
 name:'covo-next-chat',compatibility_date:'2026-01-01',main:'live-worker.mjs',workers_dev:true,preview_urls:false,
 triggers:{crons:['0 * * * *']},
 vars:{FIREBASE_WEB_KEY:apiKey,PUBLIC_KEY:pin,PRIVATE_CHAT_REV:createHash("sha256").update(bundle).digest("hex"),
  PRIVATE_UI_REV:createHash('sha256').update(ui).digest('hex')},observability:{enabled:false},
 kv_namespaces:[{binding:'CHANNEL_MEDIA',id:'714453df75b74450b7ac26d01111a17a'}],
 services:[{binding:'NEXT_AUTH_ADMIN',service:'covo-next-auth-admin'}],
 analytics_engine_datasets:[{binding:'MEDIA_METRICS',dataset:'covo_media_transfer'}],
 d1_databases:[{binding:'DIRECT',database_name:'covo-next-chat',database_id:'7bfc63cd-fa58-4877-bee0-302adcc57075'}],
 durable_objects:{bindings:[{name:'SIGNALS',class_name:'DirectSignals'}]},
 migrations:[{tag:'v1',new_sqlite_classes:['DirectSignals']}]
},null,2));
console.log('private chat bytes',Buffer.byteLength(bundle));
