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
  const rows=Array.from({length:180},(_,i)=>({id:id+i,body:'message '+i,name:'peer',actor:'peer',mine:false,seq:i+1,posted:Math.floor(Date.now()/1000)-4*86400,read:[],likes:[]}));
  rows.at(-2).body='😀\\u2063\\u2063';
  Object.assign(rows.at(-1),{body:'photo.png',open:async()=>{
   window.count++;
   if(window.failOnce){window.failOnce=false;throw Error('temporary')}
   return new Promise(r=>document.createElement('canvas').toBlob(r,'image/png'))
  }});
  const all=rows;
  const paint=(rows)=>renderThread(log,{history:{seek:async anchor=>{
   window.seeks=(window.seeks||0)+1;
   await new Promise(r=>setTimeout(r,60));
   const at=all.findIndex(row=>row.id===anchor);
   paint(all.filter((_,i)=>Math.abs(i-at)<16||i>=150));
   return all.some(row=>row.id===anchor)
  }},uid:'qa',room:id,direct:id==='a',me:'qa',title:'test',locked:false,waiting:false,rows,observer:new IntersectionObserver(()=>{})});
  window.prepend=()=>paint([...all.slice(0,30).map((row,i)=>({...row,id:'older'+i,seq:i-30,body:'earlier '.repeat(i+1)})),...all]);
  paint(window.short&&id==="b"?all.slice(-30):all);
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
  for(let i=0;i<5;i++)for(const id of ['a','b']){
   const theme=['ash','light','dark','onyx','midnight'][i];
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
  const log=page.getByRole('log');
  await log.evaluate(el=>{el.scrollTop=3500;window.short=true});
  await page.waitForTimeout(230);
  const visible=()=>log.evaluate(el=>{
   const top=el.getBoundingClientRect().top;
   const row=[...el.querySelectorAll('[data-chat-row]')].find(r=>r.getBoundingClientRect().bottom>top+2);
   return [row?.dataset.chatRow,Math.round(row?.getBoundingClientRect().top-top)];
  });
  const was=await visible();
  await page.evaluate(()=>window.prepend());
  await page.waitForTimeout(240);
  assert.deepEqual(await visible(),was);
  for(const id of ['a','b']){
   await page.evaluate(id=>window.switchTo(id),id);
   await page.waitForTimeout(390);
  }
  assert.deepEqual(await visible(),was);
  assert.equal(await page.evaluate(()=>window.seeks),1);
  assert.equal(css,1);
  assert.equal(await page.evaluate(()=>window.count),2);
  await page.evaluate(()=>{window.short=false;window.failOnce=true;return window.switchTo('retry')});
  const retry=page.getByRole('button',{name:'再試行',exact:true});
  await retry.waitFor({timeout:5000});
  assert.ok(await retry.evaluate(button=>{
   const frame=button.closest('.covo-preview-frame').querySelector('.covo-inline-image').getBoundingClientRect();
   const rect=button.getBoundingClientRect();
   return rect.top>=frame.top&&rect.bottom<=frame.bottom;
  }));
  await retry.click();
  await page.locator('.covo-inline-image[data-ready]').waitFor({timeout:5000});
  assert.equal(await page.evaluate(()=>window.count),4);
  if(!desktop){
   // Evict the original React trees (only four web conversations are parked).
   for(const id of ['c','d','e','f','g','a']){
    await page.evaluate(id=>window.switchTo(id),id);
    await page.locator('.covo-inline-image[data-ready]').waitFor({timeout:5000});
   }
   assert.equal(await page.evaluate(()=>window.count),9,'evicting the tree must retain its image');
   assert.equal(await page.locator('img[data-cached-image]').getAttribute('src'),urls.a);
  }
  console.log(engine.name(),desktop?"desktop":"web",tops,'10 displays, 2 images, 1 stylesheet');
 }finally{await browser.close()}
}
