import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {adapted} from '../original-view.mjs';

const entry=`
 import {renderThread} from '../admission/thread';
 const report=window.transfer={starts:0,aborts:0,completed:0};
 const image=()=>new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwz1sKAAIqAUvrH2RjAAAAAElFTkSuQmCC'),c=>c.charCodeAt(0))],{type:'image/png'});
 import {activateTab,keepTabs} from '../src/utils/desktopSession';
 window.__COVO_DESKTOP__={};
 keepTabs(['one','two']);activateTab('one');
 const model={uid:'owner',room:'test',direct:location.search==='?dm',me:'owner',title:'試験',locked:false,waiting:false,observer:new IntersectionObserver(()=>{}),
  rows:Array.from({length:60},(_,i)=>({seq:i+1,id:'post-'+i,mine:false,name:'friend',body:'message '+i,read:[],likes:[]}))};
 Object.assign(model.rows[38],{body:'cached.png',open:async()=>{report.starts++;return image()}});
 const log=document.querySelector('#log');
 window.openTab=(paged=false)=>{
  activateTab('one');
  const history={seek:async id=>{
   report.seeks=(report.seeks||0)+1;
   if(!model.rows.some(row=>row.id===id))return false;
   window.openTab();return true;
  }};
  renderThread(log,{...model,history:paged?history:undefined,rows:model.rows.slice(paged?50:0)});
 };
 window.park=()=>{activateTab('two');document.querySelector('[data-timeline]').remove()};
 window.openTab();
`;
const {outputFiles}=await build({
  stdin:{contents:entry,resolveDir:fileURLToPath(new URL('..',import.meta.url))},
  bundle:true,write:false,jsx:'automatic',define:{LOCAL:'true'},
  plugins:[{name:'production-thread',setup(plugin){
    plugin.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},
      ()=>({contents:adapted(),loader:'tsx',resolveDir:fileURLToPath(new URL('../../admission',import.meta.url))}));
  }}],
});
const css=readFileSync(new URL('../../site/account.css',import.meta.url),'utf8');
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
  for(const kind of ['dm','channel']){
   await page.goto(origin+'?'+kind);
   const log=page.getByRole('log');
   await log.waitFor({timeout:5000});
   const img=page.locator('img[alt="cached.png"]');
   await page.getByRole('button',{name:'プレビュー cached.png'}).scrollIntoViewIfNeeded({timeout:5000});
   await img.waitFor({timeout:5000});
   await page.waitForTimeout(250);
   const before=await log.evaluate(e=>[e.scrollTop,e.scrollHeight-e.clientHeight]);
   assert.ok(before[0]>10&&before[1]-before[0]>80,JSON.stringify(before));
   for(let i=0;i<3;i++){
    await page.evaluate(()=>window.park());
    await page.waitForTimeout(180);
    await page.evaluate(i=>window.openTab(i===2),i);
    await page.waitForTimeout(650);
    const after=await log.evaluate(e=>e.scrollTop);
    console.log(engine.name(),kind,before,after,await page.evaluate(()=>window.transfer.starts));
    assert.ok(Math.abs(before[0]-after)<2);
    assert.equal(await page.evaluate(()=>window.transfer.starts),1);
    assert.equal(await page.evaluate(()=>window.transfer.seeks||0),i===2?1:0);
    assert.ok(await img.evaluate(e=>e.naturalWidth>0));
   }
  }
 }finally{await browser.close()}
}
