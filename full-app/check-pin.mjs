// Exercise the production store with isolated browser data and no network.
import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';

const bundle = await build({
  entryPoints:['src/security/chatPin.ts'], bundle:true, write:false, format:'iife', globalName:'localPin',
  plugins:[{name:'pin-fixture',setup(b){
    b.onResolve({filter:/^\.\.\/firebase$/},()=>({path:'firebase',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export const firebaseConfig={projectId:'demo-pin'}"}));
  }}],
});
const browser = await chromium.launch();
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('https://localhost/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>PIN</title>'}));
  await page.goto('https://localhost/');
  await context.setOffline(true);
  const requests=[];
  page.on('request',req=>requests.push(new URL(req.url()).pathname));
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const times=await page.evaluate(async()=>{
    const {isChatPin,chatPinStore}=window.localPin;
    const store=chatPinStore('a'), other=chatPinStore('b');
    const active=()=>true;
    const marker=()=>localStorage.getItem('["demo-pin","(default)","covo-chat-lock"]:a');
    const check=(value,label)=>{if(!value)throw Error(label)};
    const times=[];
    for(const invalid of ['','123','123456789','1e04','012a','１２３４'])check(!isChatPin(invalid),'validation');
    await store.lock(active);
    check(!marker(),'unconfigured');
    let old='';
    for(const pin of ['0001','01234','123456','0123456','01234567']){
      check(await store.configure(pin,old,active)===0,'configure');
      check(!await other.configured(),'user isolation');
      await store.lock(active);
      const id=marker();
      check(!!id,'locked');
      check(await store.unlock(pin,id,()=>false).then(()=>false,()=>true),'account changed');
      check(await store.finishLegacy(id,active).then(()=>false,()=>true),'fallback');
      check(marker()===id,'still locked');
      const start=performance.now();
      check(await store.unlock(pin,id,active)===0&&!marker(),'open');
      times.push(Math.round(performance.now()-start));
      old=pin;
    }
    await store.lock(active);
    const id=marker();
    const failures=await Promise.all(Array.from({length:7},()=>store.unlock('1111',id,active)));
    check(failures.slice(0,4).every(n=>n===-1)&&failures[4]>Date.now()&&failures[4]===failures[6],'shared retry limit');
    check(marker()===id,'still locked after concurrent attempts');
    return times;
  });
  assert.deepEqual(requests,[]);
  console.log('Offline PIN lengths 4–8, identity, concurrent attempts, no requests. Unlock ms:',times);
} finally { await browser.close(); }
