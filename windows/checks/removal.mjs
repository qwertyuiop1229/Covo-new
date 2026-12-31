import {build} from 'esbuild';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const bundle=await build({
 entryPoints:['full-app/windows-removal.ts'],write:false,format:'iife',globalName:'api',bundle:true,
 plugins:[{name:'isolated-removal',setup(b){
  b.onResolve({filter:/auth-bridge|account-slots|device-directory|actions/},args=>({path:args.path,namespace:'lab'}));
  b.onLoad({filter:/.*/,namespace:'lab'},()=>({contents:`
   export const {auth,savedAccount,loadDeviceDirectory,nextAction}=globalThis;
   export const accountSlots=[0,1,2];
  `}));
 }}],
});
for(const mode of ['web','normal','cancel','primary','multiple','missing','offline','changed','reject','ok']){
 const calls=[],auth={currentUser:{uid:'local'}};
 const context=vm.createContext({auth,
  window:{__COVO_REMOVING__:mode!=='normal',__COVO_DESKTOP__:mode==='web'?undefined:{window:async op=>calls.push(op)}},
  savedAccount:i=>mode==='multiple'&&i===1?{uid:'someone'}:undefined,
  loadDeviceDirectory:async()=>{
   if(mode==='offline')throw Error();
   return [{id:'chrome',current:false},{id:'windows',current:mode!=='missing',primary:mode==='primary',label:'Windows'}];
  },
  confirm:()=>{if(mode==='changed')auth.currentUser=null;return mode!=='cancel'},
  alert:()=>{},
  nextAction:async(op,{old},signal,uid)=>{
   calls.push([op,old,uid]);return {ok:mode==='ok'};
  },
 });
 vm.runInContext(bundle.outputFiles[0].text,context);
 await Promise.all([context.api.checkRemoval('local'),context.api.checkRemoval('local')]);
 assert.deepEqual(calls,['normal','web'].includes(mode)?[]:
  ['reject','ok'].includes(mode)?[['stopDevice','windows','local'],mode==='ok'?'remove-confirmed':'remove-cancel']:['remove-cancel'],mode);
}
console.log('Windows removal confirmation and account isolation passed');
