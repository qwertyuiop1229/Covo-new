import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const js=readFileSync(new URL('../site/next-push.js',import.meta.url));
const http=createServer((req,res)=>{
 if(req.url==='/next-push.js'){res.setHeader('Content-Type','text/javascript');res.end(js)}
 else res.end('<title>Push test</title>');
});
await new Promise(ok=>http.listen(0,'127.0.0.1',ok));
const origin='http://127.0.0.1:'+http.address().port;
const dir=mkdtempSync(join(tmpdir(),'next-push-test-'));
mkdirSync(join(dir,'Default'));
writeFileSync(join(dir,'Default','Preferences'),JSON.stringify({profile:{content_settings:{exceptions:{notifications:{[origin+',*']:{setting:1}}}}}}));
const browser=await chromium.launchPersistentContext(dir,{headless:true,channel:'chromium'});
try{
 const ctx=browser;
 await ctx.grantPermissions(['notifications'],{origin});
 const page=await ctx.newPage();
 await page.goto(origin+'/admission.html');
 const client=await ctx.newCDPSession(page);
 let registrationId;
 client.on('ServiceWorker.workerRegistrationUpdated',({registrations})=>{
  for(const r of registrations)if(r.scopeURL===origin+'/')registrationId=r.registrationId;
 });
 await client.send('ServiceWorker.enable');
 await page.evaluate(async()=>{await navigator.serviceWorker.register('/next-push.js');await navigator.serviceWorker.ready});
 const worker=ctx.serviceWorkers()[0];
 await worker.evaluate(()=>{
  const show=self.registration.showNotification.bind(self.registration);
  self.registration.showNotification=async(title,options)=>{
   await show(title,options);
   self.sent=[[title,options.body,options.tag]];
  };
 });
 await client.send('ServiceWorker.deliverPushMessage',{origin,registrationId,data:''});
 const notes=await worker.evaluate(async()=>{
  for(let i=0;i<100&&!self.sent;i++)await new Promise(ok=>setTimeout(ok,20));
  return self.sent;
 });
 assert.deepEqual(notes,[['Covo','新着メッセージまたはイベントのお知らせです。','next-covo']]);
 console.log('Chromium synthetic push event to registered service worker and notification OK');
}finally{await browser.close();http.close();rmSync(dir,{recursive:true,force:true,maxRetries:4})}
