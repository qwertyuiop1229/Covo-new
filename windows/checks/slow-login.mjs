import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const base='https://covo-talk.web.app';
const headers=Object.fromEntries(JSON.parse(readFileSync('firebase.json')).hosting.headers[0].headers.map(h=>[h.key,h.value]));
const browser=await chromium.launch();
try{
 for(const latency of [0,350]){
  const page=await browser.newPage();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:latency?4:1});
  await page.addInitScript({path:'windows/app/src/bridge.js'});
  await page.addInitScript(()=>{
   window.readyCount=0;
   window.__TAURI_INTERNALS__={invoke:async (cmd,args)=>{if(cmd==='desktop_window'&&args.action==='ready')window.readyCount++;}};
  });
  const hits=[],errors=[];
  let queue=0,bytes=0;
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const {origin,pathname}=new URL(route.request().url());
   if(origin!==base)return route.abort();
   const file=pathname.slice(1)||'index.html';
   hits.push(file);
   if(file==='__/firebase/init.json'){
    if(latency)await new Promise(resolve=>setTimeout(resolve,latency));
    return route.fulfill({json:{projectId:'covo-talk',apiKey:'test-only',authDomain:'covo-talk.firebaseapp.com'}});
   }
   if(!/^[\w.-]+$/.test(file))return route.abort();
   const body=readFileSync('site/'+file);
   const size=gzipSync(body).length;
   bytes+=size;
   if(latency){
    queue=Math.max(queue,performance.now()+latency)+size/64;
    await new Promise(resolve=>setTimeout(resolve,queue-performance.now()));
   }
   return route.fulfill({headers,body,contentType:({js:'text/javascript',css:'text/css',html:'text/html; charset=utf-8',png:'image/png',json:'application/json'})[file.split('.').at(-1)]});
  });
  const start=performance.now();
  await page.goto(base,{waitUntil:'commit'});
  await page.getByRole('button',{name:'アカウントを作成する'}).waitFor({timeout:40000});
  await page.waitForFunction(()=>window.readyCount===1,null,{timeout:5000});
  assert.deepEqual(errors,[]);
  assert.equal(await page.getByLabel('Windows 版をダウンロード').count(),0);
  assert.ok(!hits.some(n=>['workspace.js','operator.js','next-push.js'].includes(n)));
  console.log({latency,estimatedGzipBytes:bytes,requests:hits.length,loginMs:Math.round(performance.now()-start)});
  await page.close();
 }
}finally{await browser.close()}
