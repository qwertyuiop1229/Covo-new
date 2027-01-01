import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {adapted} from '../full-app/original-view.mjs';
const fixture=await build({
 plugins:[{name:'production-thread',setup(b){b.onLoad({filter:/thread\.tsx$/},()=>({contents:adapted(),resolveDir:import.meta.dirname,loader:'tsx'}))}}],
 stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {renderThread} from './thread';
 import {activateTab,keepTabs,previewTab} from '../src/utils/desktopSession';
 keepTabs(['a','b']);
 const token=Symbol();
 window.addEventListener('covo-preview-check',e=>e.detail.token=token);
 window.count=0;
 window.switchTo=async id=>{
  const panel=document.querySelector('article');
  panel.querySelector('[data-timeline]')?.remove();
  await new Promise(r=>setTimeout(r,40));
  if(window.__COVO_DESKTOP__)activateTab(id);
  const key=(id==='a'?'dm:':'c:')+id;
  previewTab(document,'qa',window.__COVO_DESKTOP__?id:'web:'+key,key);
  const sticker=document.querySelector('[data-covo-tab-preview] .covo-sticker-art');
  window.preview=sticker&&[sticker.getAttribute('src'),getComputedStyle(sticker).visibility];
  const log=document.createElement('div');
  panel.lastElementChild.replaceWith(log);
  const rows=Array.from({length:60},(_,i)=>({id:id+i,body:'message '+i,name:'peer',actor:'peer',mine:false,seq:i+1,posted:Math.floor(Date.now()/1000),read:[],likes:[]}));
  rows.at(-2).body='😀\\u2063\\u2063';
  Object.assign(rows.at(-1),{body:'photo.png',open:async()=>{
   window.count++;
   return new Promise(r=>document.createElement('canvas').toBlob(r,'image/png'))
  }});
  renderThread(log,{uid:'qa',room:id,direct:id==='a',me:'qa',title:'test',locked:false,waiting:false,rows,observer:new IntersectionObserver(()=>{})});
 };
 `},format:'iife',jsx:'automatic',bundle:true,write:false
});
for(const engine of [chromium,webkit])for(const desktop of [true,false]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  let css=0;
  page.on('pageerror',e=>console.error(e.message));
  await page.route('https://covo.test/**',r=>{
   const path=new URL(r.request().url()).pathname;
   if(path==='/1f600.png')return r.fulfill({contentType:'image/png',body:readFileSync('src/emoji-assets/1f600.png')});
   if(path==='/account.css'){css++;return r.fulfill({contentType:'text/css',body:readFileSync('site/account.css')})}
   if(path==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><body style="margin:0"><article style="height:100dvh"><h2></h2><div></div><div></div></article><div><div class="covo-conversation"></div></div>'});
   return r.abort();
  });
  await page.goto('https://covo.test/');
  if(desktop)await page.evaluate(()=>window.__COVO_DESKTOP__={version:1});
  await page.addScriptTag({content:fixture.outputFiles[0].text});
  const urls={},tops={};
  for(let i=0;i<4;i++)for(const id of ['a','b']){
   const theme=['ash','light','dark','onyx'][i];
   if(id==='a')await page.evaluate(theme=>{
    localStorage.setItem('next-display/qa',JSON.stringify({theme,density:'default',fontSize:15,appSettings:{zoomLevel:100,messageGroupSpacing:8}}));
    window.dispatchEvent(new Event('next-display'));
   },theme);
   await page.evaluate(id=>window.switchTo(id),id);
   if(i)assert.deepEqual(await page.evaluate(()=>window.preview),['https://covo.test/1f600.png','visible']);
   await page.locator('[data-covo-tab-preview]').waitFor({state:'detached',timeout:2500});
   await page.locator('img.covo-sticker-art').evaluate(img=>img.decode());
   const image=page.locator('img[data-cached-image]');
   await image.waitFor();
   assert.equal(await page.locator('.covo-thread-surface').getAttribute('data-theme'),theme);
   if(i){
    const frames=await image.evaluate(async el=>{
     const frames=[];
     for(let n=0;n<7;n++){
      await new Promise(requestAnimationFrame);
      const style=getComputedStyle(el);
      frames.push([el.isConnected,el.complete,el.naturalWidth>0,style.opacity,style.animationName]);
     }
     return frames;
    });
    for(const frame of frames)assert.deepEqual(frame,[true,true,true,'1','none']);
   }
   await page.waitForTimeout(120);
   const url=await image.getAttribute('src');
   const top=await page.getByRole('log').evaluate(async(log,first)=>{
    if(first)log.scrollTop-=140;
    await new Promise(r=>setTimeout(r,180));
    return log.scrollTop;
   },!i);
   if(!i){urls[id]=url;tops[id]=top;assert(top>0)}
   else{assert.equal(url,urls[id]);assert.equal(top,tops[id])}
   await page.waitForTimeout(100);
  }
  assert.equal(css,1);
  assert.equal(await page.evaluate(()=>window.count),2);
  console.log(engine.name(),desktop?"desktop":"web",tops,'8 displays, 2 images, 1 stylesheet');
 }finally{await browser.close()}
}
