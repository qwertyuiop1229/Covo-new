import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
let rev=1;
const server=createServer((req,res)=>{
 const path=req.url.slice(1)||'index.html';
 if(!/^[\w.-]+$/.test(path)&&path!=='__/firebase/init.json')return res.writeHead(404).end();
 if(path==='__/firebase/init.json')return res.end(JSON.stringify({projectId:'covo-talk',apiKey:'test',authDomain:'covo-talk.firebaseapp.com'}));
 try{
 let data=readFileSync('../site/'+path);
 if(path==='start.js')data=data.toString().replaceAll('https://covo-talk.web.app',origin);
 if(path==='next-push.js')data+='\n//'+rev;
 res.writeHead(200,{'Cache-Control':'no-store','Content-Type':({'js':'application/javascript','css':'text/css',html:'text/html',webmanifest:'application/manifest+json',png:'image/png'})[path.split('.').pop()]||'text/plain'}).end(data);
 }catch{res.writeHead(404).end()}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch();
try{
 const p=await browser.newPage({viewport:{width:375,height:740}});
 p.setDefaultTimeout(7000);p.on('pageerror',e=>console.log(e.message.slice(0,75)));
 await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
 await p.goto(origin+'/#talk');
 await p.getByRole('button',{name:'アカウントを作成する'}).waitFor();
 await p.waitForFunction(()=>navigator.serviceWorker.controller);
 assert.equal(await p.getByText('今すぐ更新').count(),0);
 rev++;await p.evaluate(async()=>{await (await navigator.serviceWorker.ready).update()});
 await p.getByText('今すぐ更新').waitFor();
 await Promise.all([p.waitForEvent('load'),p.getByText('今すぐ更新').click()]);
 await p.getByRole('button',{name:'アカウントを作成する'}).waitFor();
 assert.equal(new URL(p.url()).hash,'#talk');
 console.log('PWA install, offer, update and reload passed');
}finally{await browser.close();server.close()}
