import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
const read=name=>readFileSync(new URL('../../site/'+name,import.meta.url));
const {revision,publicModules}=JSON.parse(read('release.json'));
const asset='/'+publicModules[0];
const stable='/account.css?v='+revision;
let count=0;
const server=createServer((req,res)=>{
 const path=req.url.split('?')[0];
 if(path==='/')return res.writeHead(200,{'Content-Type':'text/html'}).end('<title>cache test</title>');
 if(path==='/next-push.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(read('next-push.js'));
 count++;
 res.writeHead(200,{'Content-Type':path.endsWith('.js')?'text/javascript':'text/css','Cache-Control':'private,max-age=0,immutable'});
 res.end(path===asset||path==='/account.css'?read(path.slice(1)):'uncached');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const browser=await chromium.launch();
try{
 for(const desktop of [false,true]){
  const page=await browser.newPage();
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(async desktop=>{
   await navigator.serviceWorker.register('/next-push.js'+(desktop?'?windows=1':''));
   await navigator.serviceWorker.ready;
   if(!navigator.serviceWorker.controller)await new Promise(done=>navigator.serviceWorker.oncontrollerchange=done);
  },desktop);
  const get=path=>page.evaluate(async path=>(await (await fetch(path)).arrayBuffer()).byteLength,path);
  for(const path of [asset,stable,'/release.json','/workspace.js','/account.css?v=other']){
   count=0;
   const size=await get(path);
   assert.equal(await get(path),size);
   assert.equal(count,desktop&&[asset,stable].includes(path)?1:2,path);
   console.log(desktop?'desktop':'web',path.split('?')[0],size,count);
  }
  if(desktop){
   await page.evaluate(async()=>{
    const cache=await caches.open('covo-desktop-static-v1');
    for(const key of await cache.keys())await cache.put(key,new Response('broken'));
   });
   count=0;
   assert.equal(await get(asset),read(asset.slice(1)).length);
   assert.equal(count,1);
  }
  await page.close();
 }
}finally{await browser.close();server.close()}
