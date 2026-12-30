import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';

const bundle=await build({entryPoints:['src/utils/localChatState.ts'],globalName:'drafts',bundle:true,write:false});
const browser=await chromium.launch();
try{
 const context=await browser.newContext();
 const page=await context.newPage();
 await context.route('https://draft.test/**',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));
 await context.addInitScript({content:bundle.outputFiles[0].text+';window.drafts=drafts;'});
 await page.goto('https://draft.test/');
 await page.evaluate(async()=>{
   const {localChatDraft:store}=window.drafts;
   await store('test','a','room','epoch1').write('private text');
   await store('test','b','room','epoch1').write('second');
   await store('test','a','web').write('web');
 });
 await page.reload();
 const result=await page.evaluate(async()=>{
   const {localChatDraft:store,listChatDraftRooms:list,clearChatDrafts:clear}=window.drafts;
   const first=store('test','a','room','epoch1'),next=store('test','a','room','epoch2');
   const before=await Promise.all([first.read(),next.read(),store('test','a','room').read(),store('test','a','web').read()]);
   const captured=await first.capture('private text');
   await next.write('later edit');
   await first.clearCaptured(captured);
   const after=await Promise.all([first.read(),next.read()]);
   const db=await new Promise((resolve,reject)=>{
     const r=indexedDB.open('covo-chat-drafts-test');
     r.onsuccess=()=>resolve(r.result);
     r.onerror=()=>reject(r.error);
   });
   const sealed=await new Promise((resolve,reject)=>{
     const r=db.transaction('drafts').objectStore('drafts').getAll();
     r.onsuccess=()=>resolve(r.result.every(v=>!v.key.extractable&&v.ciphertext instanceof ArrayBuffer&&!JSON.stringify(v).includes('later edit')));
     r.onerror=()=>reject(r.error);
   });
   db.close();
   await clear('test','a');
   return {before,after,sealed,left:(await list('test','a')).size,second:await store('test','b','room','epoch1').read()};
 });
 assert.deepEqual(result,{before:['private text','','','web'],after:['','later edit'],sealed:true,left:0,second:'second'});
 console.log('Encrypted draft reload, epoch, account isolation, late receipt, Web default and removal passed');
}finally{await browser.close()}
