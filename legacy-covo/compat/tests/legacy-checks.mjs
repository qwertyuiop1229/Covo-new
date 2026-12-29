import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {access,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createGate} from '../scripts/pages-gate.mjs';
import {agree} from '../security-server/historyRetention.ts';
import {audit} from '../../../full-app/api-routes.mjs';

const base='legacy-covo/compat';
for(const file of ['firebase.emulator.json','firebase.emulator.rollout.json']){
  const config = JSON.parse(await readFile(join(base, file), 'utf8'));
  for (const path of [config.firestore.rules, config.firestore.indexes, config.database.rules]) {
    assert.ok(path.startsWith('config/firebase/compat/'), file);
    await access(join(base, path));
  }
}

const server=readFileSync(join(base,'security-server/http.ts'),'utf8');
const paths=[...new Set(server.replaceAll('\\/','/').match(/\/security\/v1\/[a-zA-Z0-9_\-/]+/g))].sort();
audit(paths);
for(const key of ['platformServerRoute','platformAdminRoute','deletionRoute','grantRoute']){
 assert.ok(server.includes('const '+key+' ='),key);
}

const origin='http://127.0.0.1:4000',legacyInvite='demoCode';
const oldOrigin='https://covo-talk.pages.dev';
const gate=createGate({origin:oldOrigin,legacyInviteDestination:origin,files:{}});
for(const path of ['/?invite=','/invite/']){
 const response=await gate.fetch(new Request(oldOrigin+path+legacyInvite),{});
 assert.equal(response.status,302);
 assert.equal(response.headers.get('referrer-policy'),'no-referrer');
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 const redirected=new URL(response.headers.get('location'));
 assert.equal(redirected.origin,origin);
 assert.equal(redirected.hash,'#talk');
 assert.equal(redirected.searchParams.get('invite'),legacyInvite);
}
assert.equal((await gate.fetch(new Request(oldOrigin+'/invite/invalid%2Fcode'),{})).status,404);
assert.equal((await gate.fetch(new Request(oldOrigin+'/?invite='+legacyInvite,{method:'POST'}),{})).status,405);
assert.equal(await (await gate.fetch(new Request(oldOrigin+'/'),{ASSETS:{fetch:()=>new Response('public landing')}})).text(),'public landing');

for(const size of [24,25,30,40]){
 const devices=Array.from({length:size},(_,i)=>['u'+i,'d'+i]);
 const tx={read:async()=>null};
 const run=()=>agree(tx,'local',devices,'u0',[crypto.randomUUID()],200,undefined,'d0');
 if(size===24)assert.equal(await run(),true);
 else await assert.rejects(run(),/Invalid retention scope/);
 console.log('existing consent scope checked',size);
}
