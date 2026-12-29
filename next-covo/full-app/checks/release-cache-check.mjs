import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
import {updateDestination} from '../../../src/utils/appRelease.ts';

const read=file=>readFileSync(new URL('../../site/'+file,import.meta.url),'utf8');
const manifest=JSON.parse(read('release.json'));
const previous='0'.repeat(64);
const rules=JSON.parse(readFileSync(new URL('../../firebase.json',import.meta.url),'utf8')).hosting.headers;
const hits=[];
let deployed=false;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 const revision=deployed?manifest.revision:previous;
 hits.push(url.pathname+url.search);
 const cache=rules.filter(rule=>rule.source==='**'||(rule.regex&&new RegExp(rule.regex).test(url.pathname)))
  .flatMap(rule=>rule.headers).findLast(h=>h.key==='Cache-Control').value;
 const type={'/admission.html':'text/html','/admission.css':'text/css','/start.js':'text/javascript','/next-push.js':'text/javascript','/release.json':'application/json'}[url.pathname];
 if(!type)return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':type,'Cache-Control':url.pathname==='/admission.html'?'public, max-age=3600, immutable':cache});
 if(url.pathname==='/admission.html')return res.end(read('admission.html').replaceAll(manifest.revision,revision));
 if(url.pathname==='/release.json')return res.end(JSON.stringify({...manifest,revision}));
 if(url.pathname==='/start.js')return res.end('document.documentElement.dataset.start='+JSON.stringify(revision));
 if(url.pathname==='/admission.css')return res.end(':root{--test-revision:'+revision+'}');
 res.end(read('next-push.js'));
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const origin='http://127.0.0.1:'+server.address().port;

try{
 for(const engine of [chromium,webkit]){
  deployed=false;
  const browser=await engine.launch();
  try{
   const page=await browser.newPage({viewport:{width:390,height:844}});
   const initial=origin+'/admission.html?view=chat&accountSlot=2#talk';
   await page.goto(initial);
   const loaded=()=>page.evaluate(()=>({
    revision:document.querySelector('meta[name="covo-release"]').content,
    script:document.documentElement.dataset.start,
    style:getComputedStyle(document.documentElement).getPropertyValue('--test-revision').trim(),
   }));
   assert.deepEqual(await loaded(),{revision:previous,script:previous,style:previous});
   await page.evaluate(async()=>{
    await navigator.serviceWorker.register('/next-push.js',{updateViaCache:'none'});
    await navigator.serviceWorker.ready;
   });
   await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
   // Measure repeat navigation with the same active Service Worker.
   await page.goto(initial.replace('view=chat','view=chat&controlled=1'));
   const warm=hits.length;
   await page.goto(initial.replace('view=chat','view=chat&warm=1'));
   assert.deepEqual(await loaded(),{revision:previous,script:previous,style:previous});
   const repeats=hits.slice(warm).filter(path=>/^\/(start\.js|admission\.css)\?/.test(path));
   assert.deepEqual(repeats,[]);
   console.log(engine.name(),'warm start.js + admission.css network requests',repeats.length);
   const count=hits.length;
   deployed=true;
   const release=await page.evaluate(()=>fetch('/release.json',{cache:'no-store'}).then(r=>r.json()));
   assert.deepEqual(release,manifest);
   const destination=updateDestination(page.url(),release.revision,'update-test');
   assert.equal(destination.searchParams.get('accountSlot'),'2');
   assert.equal(destination.searchParams.get('view'),'chat');
   assert.equal(destination.hash,'#talk');
   await Promise.all([page.waitForNavigation(),page.evaluate(url=>location.replace(url),destination.href)]);
   assert.deepEqual(await loaded(),{revision:manifest.revision,script:manifest.revision,style:manifest.revision});
   for(const path of ['/admission.html'+destination.search,'/start.js?v='+manifest.revision,'/admission.css?v='+manifest.revision]){
    assert.ok(hits.slice(count).includes(path),path);
   }
   console.log(engine.name()+': cached HTML, script and CSS replaced with the push Service Worker active');
  }finally{await browser.close()}
 }
}finally{await new Promise(done=>server.close(done))}
