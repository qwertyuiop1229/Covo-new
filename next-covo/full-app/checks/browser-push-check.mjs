import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const script=readFileSync(new URL('../../site/next-push.js',import.meta.url));
const server=createServer((req,res)=>{
 if(req.url==='/next-push.js')return res.writeHead(200,{'Content-Type':'application/javascript'}).end(script);
 res.writeHead(200,{'Content-Type':'text/html'}).end('<title>Covo notification test</title>');
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const temp=mkdtempSync(join(tmpdir(),'covo-local-push-'));
mkdirSync(join(temp,'Default'));
writeFileSync(join(temp,'Default','Preferences'),JSON.stringify({profile:{content_settings:{exceptions:{notifications:{['http://127.0.0.1:'+server.address().port+',*']:{setting:1}}}}}}));
const browser=await chromium.launchPersistentContext(temp,{headless:true,channel:'chromium'});
try{
 const origin='http://127.0.0.1:'+server.address().port;
 const ctx=browser;
 await ctx.grantPermissions(['notifications'],{origin});
 const p=await ctx.newPage();
 await p.goto(origin);
 const sw=ctx.waitForEvent('serviceworker',{timeout:5000});
 await p.evaluate(async()=>{await navigator.serviceWorker.register('/next-push.js');await navigator.serviceWorker.ready});
 const worker=await sw;
 const target=await ctx.newCDPSession(p);
 await target.send('Emulation.setFocusEmulationEnabled',{enabled:false});
 const other=await ctx.newPage();
 await other.goto(origin+'/other');
 await other.bringToFront();
 await p.waitForFunction(()=>!document.hasFocus());
 const run=async()=>worker.evaluate(async()=>{
  const event=new PushEvent('push');
  let shown;
  Object.defineProperty(event,'waitUntil',{value:p=>{shown=p}});
  self.dispatchEvent(event);
  if(!shown)throw Error('No notification');
  await shown;
  return (await self.registration.getNotifications()).map(n=>[n.title,n.tag,n.body]);
 });
 const first=await run(),result=await run();
 console.log('counts',first.length,result.length);
 assert.deepEqual(result,[['Covo','next-covo','新しいお知らせがあります。']]);
 console.log('Chromium: an unfocused tab receives the simulated background push; two events keep one tray entry');
}finally{await browser.close();server.close();rmSync(temp,{recursive:true,force:true,maxRetries:3})}
