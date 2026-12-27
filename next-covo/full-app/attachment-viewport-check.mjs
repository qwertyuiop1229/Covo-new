import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {adapted} from './original-view.mjs';

const entry=`
 import {renderThread} from '../admission/thread';
 const report=window.transfer={starts:0,aborts:0,completed:0};
 const missing=location.search==='?missing';
 const burst=location.search==='?burst';
 const image=()=>new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS9sAAAAASUVORK5CYII='),c=>c.charCodeAt(0))]);
 const pending=new Map();
 if(burst){
  report.requested=[];
  window.completeImage=id=>pending.get(id)?.(image());
 }
 renderThread(document.querySelector('#log'),{uid:'owner',room:'test',direct:true,me:'owner',
  title:'試験',locked:false,waiting:false,observer:new IntersectionObserver(()=>{}),
  rows:burst?Array.from({length:4},(_,i)=>({seq:i+1,id:'image-'+i,mine:false,name:'friend',body:'burst-'+i+'.png',read:[],likes:[],
   open:signal=>new Promise((resolve,reject)=>{
    report.requested.push(i);
    pending.set(i,resolve);
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
   })})): [{seq:1,id:'image',mine:false,name:'friend',body:'sample.png',read:[],likes:[],
   thumbnail:missing?async()=>{++report.thumbnail;throw Error('access')}:undefined,
   open:signal=>new Promise((resolve,reject)=>{
    ++report.starts;
    if(report.starts===1){
     signal.addEventListener('abort',()=>{++report.aborts;reject(signal.reason)},{once:true});
    } else{
     ++report.completed;
     resolve(image());
    }
   })}]});
 if(missing)report.thumbnail=0;
`;
const {outputFiles}=await build({
  stdin:{contents:entry,resolveDir:fileURLToPath(new URL('.',import.meta.url))},
  bundle:true,write:false,jsx:'automatic',define:{LOCAL:'true'},
  plugins:[{name:'production-thread',setup(plugin){
    plugin.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},
      ()=>({contents:adapted(),loader:'tsx',resolveDir:fileURLToPath(new URL('../admission',import.meta.url))}));
  }}],
});
const css=readFileSync(new URL('../site/account.css',import.meta.url),'utf8');
const origin='http://127.0.0.1:8915';
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:700}});
  await page.route(origin+'/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/thread.js')return route.fulfill({contentType:'text/javascript',body:outputFiles[0].text});
   if(path==='/account.css')return route.fulfill({contentType:'text/css',body:css+'\n.covo-inline-image{height:32px!important;min-height:0!important}'});
   return route.fulfill({contentType:'text/html',body:`<!doctype html><article style="height:580px;display:flex;flex-direction:column">
    <h2>チャット</h2><div></div><div id="log"></div></article><script type="module" src="/thread.js"></script>`});
  });
  await page.goto(origin);
  assert.deepEqual(await page.evaluate(async()=>{
   const db=await new Promise((resolve,reject)=>{
    const open=indexedDB.open('attachment-queue-test');
    open.onupgradeneeded=()=>open.result.createObjectStore('parts');
    open.onsuccess=()=>resolve(open.result);
    open.onerror=()=>reject(open.error);
   });
   try{
    const chunks=[[new Uint8Array([1]).buffer]];
    chunks.previews=[new Uint8Array([2]).buffer];
    const transaction=db.transaction('parts','readwrite');
    const parts=transaction.objectStore('parts');
    parts.put(chunks,'message');
    return await new Promise((resolve,reject)=>{
     const read=parts.get('message');
     read.onsuccess=()=>resolve([new Uint8Array(read.result[0][0])[0],new Uint8Array(read.result.previews[0])[0]]);
     read.onerror=()=>reject(read.error);
    });
   }finally{db.close()}
  }),[1,2]);
  const tile=page.getByRole('button',{name:'プレビュー sample.png'});
  await tile.waitFor();
  await page.waitForFunction(()=>window.transfer.starts===1);
  await tile.evaluate(el=>{el.style.transform='translateX(-200vw)'});
  await page.waitForFunction(()=>window.transfer.aborts===1);
  await tile.and(page.locator('[aria-busy="false"]')).waitFor();
  await tile.evaluate(el=>{el.style.transform=''});
  await page.waitForFunction(()=>window.transfer.completed===1);
  await tile.locator('img').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.transfer),{starts:2,aborts:1,completed:1});
  await page.goto(origin+'/?missing');
  await tile.waitFor();
  await page.waitForFunction(()=>window.transfer.starts===1);
  await tile.evaluate(el=>{el.style.transform='translateX(-200vw)'});
  await page.waitForFunction(()=>window.transfer.aborts===1);
  await tile.and(page.locator('[aria-busy="false"]')).waitFor();
  await tile.evaluate(el=>{el.style.transform=''});
  await tile.locator('img').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.transfer),{starts:2,aborts:1,completed:1,thumbnail:1});
  await tile.click();
  await page.getByRole('dialog',{name:'sample.png'}).getByRole('link',{name:'表示中のファイルを保存'}).waitFor();
  assert.equal(await page.evaluate(()=>window.transfer.starts),2);
  await page.goto(origin+'/?burst');
  const tiles=page.getByRole('button',{name:/プレビュー burst-\d\.png/});
  await tiles.last().waitFor();
  await page.waitForFunction(()=>window.transfer.requested.length===2);
  const started=await page.evaluate(()=>window.transfer.requested);
  const [hidden,manual]=[0,1,2,3].filter(id=>!started.includes(id));
  await page.getByRole('button',{name:'プレビュー burst-'+hidden+'.png'}).evaluate(el=>{el.style.transform='translateX(-200vw)'});
  const other=page.getByRole('button',{name:'プレビュー burst-'+manual+'.png'});
  await other.click();
  await page.waitForFunction(id=>window.transfer.requested.includes(id),manual);
  await page.evaluate(ids=>ids.forEach(window.completeImage),[...started,manual]);
  await page.getByRole('dialog',{name:'burst-'+manual+'.png'}).locator('img').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.transfer.requested),[...started,manual]);
  console.log(engine.name()+': scroll cancellation, visibility retry and 3 of 4 image requests after canceling one queued preview.');
 }finally{await browser.close()}
}
