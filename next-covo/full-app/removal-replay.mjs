// Deterministic interruption of the real removal function with memory-only stores.
import {readFileSync} from 'node:fs';
import {transform} from 'esbuild';
import assert from 'node:assert/strict';
const source=readFileSync('removal.ts','utf8').split('export async function finishRemoval')[1];
const {code}=await transform('async function finishRemoval'+source,{loader:'ts'});
for(const stage of ['marker','d1','kv','firestore','vault','cache','prefs','auth','alternate']){
 let stopped=false,exists=true,registered=true,files=2,vault=true,alternateRequests=0;
 const cut=name=>{if(name===stage&&!stopped){stopped=true;throw Error('stop')}};
 const user={uid:'a',getIdToken:()=>''};
 const keys=new Set(['["a","phone"]chat','key/["a","pc"]','["b","pc"]']);
 const storage={'next-prefs/a':'private','next-prefs/b':'other',getItem(k){return this[k]},setItem(k,v){this[k]=v;cut('marker')},removeItem(k){delete this[k];cut('prefs')}};
 const deps={
  auth:{app:{options:{projectId:'demo-only'}},currentUser:user},localStorage:storage,location:{hostname:'127.0.0.1'},
  openDeviceVaultStore:()=>({read:()=>vault,remove:()=>{vault=false;cut('vault')}}),
  getFirestore:()=>({}),doc:()=>({}),getDocFromServer:async()=>({exists:()=>registered}),
  navigator:{onLine:true},openGeneratedDeviceSecret:()=>'',unlockDeviceVault:()=>({}),prove:()=>'',fetch:endpoint=>{
   if(endpoint.endsWith('?via=alternate'))alternateRequests++;
   cut('d1');files=Math.max(0,files-1);cut('kv');
   if(stage==='alternate'&&!stopped){stopped=true;throw new TypeError('connection lost after write')}
   return {ok:true,json:()=>({ok:true,more:files>0})};
  },
  writeBatch:()=>({delete(){},commit(){assert.equal(files,0);registered=false;cut('firestore')}}),
  indexedDB:{},openDB:()=>({objectStoreNames:{contains:()=>true},transaction:()=>({store:{getAllKeys:()=>[...keys],delete:k=>{keys.delete(k);cut('cache')}}}),close(){}}),
  deleteUser(){exists=false;cut('auth')}
 };
 const remove=()=>new Function(...Object.keys(deps),code+';return finishRemoval')(...Object.values(deps))(user,'アカウントを削除');
 if(stage==='alternate'||stage==='firestore')await remove();
 else await assert.rejects(remove(),/stop/);
 if(stage==='alternate')assert.equal(alternateRequests,1);
 assert.ok(stopped);
 if(exists){assert.equal(storage['next-removal/a'],'pending');await remove();assert.ok(!storage['next-removal/a'])}
 assert.ok(!exists&&!registered&&!files&&!vault&&!storage['next-prefs/a']);
 assert.deepEqual([...keys],['["b","pc"]']);assert.equal(storage['next-prefs/b'],'other');
}
console.log('9 simulated removal interruptions passed, including an interrupted Worker reply and a lost Firestore commit response.');
