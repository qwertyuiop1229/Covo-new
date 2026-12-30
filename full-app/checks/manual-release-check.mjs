import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {version}=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));
const previous='a'.repeat(64),released='b'.repeat(64);
const nextVersion=version.replace(/\d+$/,value=>String(Number(value)+1));
const {outputFiles:[script]}=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'tsx',contents:
  "import {createRoot} from 'react-dom/client';"+
  "import {ReleaseUpdate} from '../src/components/ReleaseUpdate';"+
  "import {readRelease,releaseAvailableEvent} from '../src/utils/appRelease';"+
  "const workers=new EventTarget();workers.ready=new Promise(()=>{});workers.getRegistration=async()=>undefined;Object.defineProperty(navigator,'serviceWorker',{value:workers});"+
  "window.simulateWaiting=()=>{const waiting=new EventTarget();waiting.state='installed';waiting.postMessage=()=>{window.activated=true};const registration=new EventTarget();registration.waiting=waiting;workers.controller={};window.workerOptions.onRegisteredSW('/next-push.js',registration);};"+
  "createRoot(document.querySelector('#banner')).render(<ReleaseUpdate/>);"+
  "document.querySelector('button').onclick=async()=>window.dispatchEvent(new CustomEvent(releaseAvailableEvent,{detail:await readRelease()}));"
 },
 bundle:true,format:'iife',jsx:'automatic',write:false,
 define:{'import.meta.env.PROD':'true','import.meta.env.VITE_COVO_DEMO_ONLY':'undefined'},
 plugins:[{name:'mock-registration',setup(b){
  b.onResolve({filter:/^virtual:pwa-register$/},()=>({path:'pwa',namespace:'mock'}));
  b.onLoad({filter:/^pwa$/,namespace:'mock'},()=>({contents:'export const registerSW=options=>{window.workerOptions=options}'}));
 }}],
});
let requestCount=0, latest=false, disconnected=false;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/release.json'){
  requestCount++;
  if(disconnected)return res.writeHead(503).end();
  return res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(latest?{revision:previous,version}:{revision:released,version:nextVersion}));
 }
 if(url.pathname==='/check.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(script.text);
 const current=url.searchParams.has('covo-update')?released:previous;
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(
  '<meta name="covo-release" content="'+current+'"><button>更新を確認する</button><div id="banner"></div><script src="/check.js"></script>');
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
try{
 for(const engine of [chromium,webkit]){
  const browser=await engine.launch();
  try{
   const page=await browser.newPage();
   const initial='http://127.0.0.1:'+server.address().port+'/admission.html?view=chat&accountSlot=2#talk';
   await page.goto(initial);
   latest=true;
   await page.waitForFunction(()=>window.workerOptions);
   await page.evaluate(()=>window.simulateWaiting());
   await page.waitForFunction(()=>window.activated);
   assert.equal(await page.getByRole('complementary',{name:'Covo の更新'}).count(),0);
   latest=false;
   const before=requestCount;
   await page.getByRole('button',{name:'更新を確認する'}).click();
   const banner=page.getByRole('complementary',{name:'Covo の更新'});
   const apply=banner.getByRole('button',{name:'今すぐ更新'});
   await apply.waitFor();
   assert.equal(await banner.count(),1);
   await banner.getByText('バージョン '+nextVersion,{exact:true}).waitFor();
   await page.addStyleTag({content:readFileSync(new URL('../../site/shell.css',import.meta.url),'utf8')});
   for(const width of [320,1280]){
    await page.setViewportSize({width,height:720});
    const [box,closeBox,applyBox]=await Promise.all([banner.boundingBox(),banner.getByRole('button',{name:'更新通知を閉じる'}).boundingBox(),apply.boundingBox()]);
    assert.ok(box.x>=0&&box.x+box.width<=width);
    assert.ok(closeBox.x>box.x&&closeBox.y<applyBox.y&&closeBox.x+closeBox.width<box.x+box.width);
   }
   assert.equal(requestCount,before+1);
   let dialogs=0;
   page.on('dialog',async dialog=>{dialogs++;await dialog.dismiss()});
   latest=true;
   await apply.click();
   await banner.waitFor({state:'hidden'});
   assert.equal(page.url(),initial);
   latest=false;
   await page.getByRole('button',{name:'更新を確認する'}).click();
   disconnected=true;
   await apply.click();
   await banner.getByRole('alert').waitFor();
   await banner.getByRole('button',{name:'更新通知を閉じる'}).click();
   await banner.waitFor({state:'hidden'});
   disconnected=false;
   await page.getByRole('button',{name:'更新を確認する'}).click();
   await Promise.all([page.waitForURL(url=>url.searchParams.has('covo-update')),apply.click()]);
   const url=new URL(page.url());
   assert.ok(url.searchParams.get('covo-update').startsWith(released+'.'));
   assert.equal(url.searchParams.get('accountSlot'),'2');
   assert.equal(url.searchParams.get('view'),'chat');
   assert.equal(url.hash,'#talk');
   assert.equal(requestCount,before+6);
   assert.equal(dialogs,0);
   console.log(engine.name()+': manual update uses the shared banner and opens the freshly verified release');
  }finally{await browser.close()}
 }
}finally{await new Promise(done=>server.close(done))}
