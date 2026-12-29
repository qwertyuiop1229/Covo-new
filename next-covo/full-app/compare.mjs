import {bundle,styles} from './build.mjs';
import {chromium} from 'playwright';
import {strict as assert} from 'node:assert';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
const control=process.argv.includes('--control');
const css=await styles(), output=new URL(control?'./results/control/':'./results/',import.meta.url);
mkdirSync(output,{recursive:true});
const browser=await chromium.launch({args:['--disable-gpu','--disable-threaded-animation','--disable-partial-raster','--disable-raster-inducing-scroll']}),errors=[],blocked=[];
const pages=[];
const connected=process.argv.includes('--d1');
try{
 async function open(next){
  const {code,missing}=await bundle(next,connected);
  console.log(next?'next':'reference','excluded',missing.join(','));
  const p=await browser.newPage({locale:'ja-JP',timezoneId:'Asia/Tokyo',serviceWorkers:'block'});
  p.setDefaultTimeout(4500);
  await p.addInitScript(()=>{
   window.motion=[];
   document.addEventListener('animationstart',e=>{
    const animation=e.target.getAnimations().find(a=>a.animationName===e.animationName);
    if(animation&&e.animationName==='dcSettingsIn')window.motion.push([e.animationName,animation.effect.getTiming().duration,animation.effect.getKeyframes().map(f=>[f.transform,f.opacity,f.easing])]);
   },true);
  });
  await p.clock.setFixedTime(new Date('2026-01-05T10:00:00Z'));
  p.on('pageerror',e=>{console.error(e.message.slice(0,130));errors.push(e.message)});
  await p.route('**/*',r=>{
   const {origin,pathname}=new URL(r.request().url());
   if(origin==='http://127.0.0.1:41231'){
    if(pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><div id="root"></div><script type=module src="/app.js"></script></html>'});
    if(pathname==='/covo-splash-mark.png')return r.fulfill({contentType:'image/png',body:readFileSync(new URL('../../public'+pathname,import.meta.url))});
    if(/^\/src\/assets\/images\/[a-z0-9_]+\.jpg$/.test(pathname))return r.fulfill({contentType:'image/jpeg',body:readFileSync(new URL('../..'+pathname,import.meta.url))});
    if(pathname==='/app.css')return r.fulfill({contentType:'text/css',body:css});
    if(pathname==='/app.js')return r.fulfill({contentType:'text/javascript',body:code});
    if(/^\/[a-f0-9-]+\.png$/.test(pathname))return r.fulfill({contentType:'image/png',body:readFileSync(new URL('../../src/emoji-assets'+pathname,import.meta.url))});
    if(pathname==='/twemoji-17.svg')return r.fulfill({contentType:'image/svg+xml',body:readFileSync(new URL('../../public'+pathname,import.meta.url))});
   }
   blocked.push(origin+pathname.slice(0,60));return r.abort();
  });
  pages.push(p);return p;
 }
 if(!connected){await open(false);await open(!control)}
 async function capture(label){
  const imgs=await Promise.all(pages.map(async(p,i)=>{
   await p.mouse.move(1,1);await p.waitForTimeout(650);await p.evaluate(()=>document.fonts.ready.then(()=>true));
   await p.locator('.covo-app-shell').waitFor();
   await p.evaluate(()=>{for(const a of document.getAnimations())if(a.effect.getTiming().iterations===Infinity){a.pause();a.currentTime=0}else a.finish()});
   // Repaint transformed SVGs once at the final scale to avoid reusing intermediate raster tiles.
   await p.evaluate(async()=>{const modal=document.getElementById('root');
    modal.style.visibility='hidden';await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));modal.style.removeProperty('visibility');
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
   });
   const png=await p.screenshot({animations:'disabled',caret:'hide'});
   writeFileSync(new URL(label+(i?'-next':'-original')+'.png',output),png);
   return png.toString('base64');
  }));
  const geometry=await Promise.all(pages.map(p=>p.evaluate(()=>[...document.querySelectorAll('button,input,h1,h2,nav,section,article,svg')].filter(e=>e.getClientRects().length).map(e=>{
   const {x,y,width,height}=e.getBoundingClientRect(),css=getComputedStyle(e);
   return [e.tagName,e.getAttribute('aria-label'),x,y,width,height,css.animationName,css.animationDuration,css.transitionDuration];
  }))));
  assert.deepEqual(geometry[0],geometry[1],label+' geometry or timing changed');
  if(label.endsWith('-account')){
   const traces=await Promise.all(pages.map(p=>p.evaluate(()=>window.motion)));
   assert.ok(traces[0].length);assert.deepEqual(traces[0],traces[1]);
  }
  const changed=await pages[0].evaluate(async imgs=>{
   const canvas=document.createElement('canvas');canvas.width=innerWidth;canvas.height=innerHeight;
   const ctx=canvas.getContext('2d',{willReadFrequently:true});
   const [a,b]=await Promise.all(imgs.map(async src=>{const img=new Image();img.src='data:image/png;base64,'+src;await img.decode();ctx.drawImage(img,0,0);return ctx.getImageData(0,0,innerWidth,innerHeight).data}));
   let n=0,peak=0;for(let i=0;i<a.length;i+=4){
    const d=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
    if(d)n++;peak=Math.max(peak,d);
   }return {n,peak};
  },imgs);
  console.log(label,'different pixels',changed);if(changed.n!==0)process.exitCode=1;
 }
 if(connected){
  const {verify}=await import('./checks/d1-check.mjs');
  await verify(await open(true));
 }else for(const width of [1280,375]){
  for(const p of pages){await p.setViewportSize({width,height:800});await p.goto('http://127.0.0.1:41231/')}
  await capture(width+'-start');
  await Promise.all(pages.map(p=>p.getByRole('button',{name:width===375?'自分':'ユーザー設定',exact:true}).first().click()));
  if(width===375){
   await capture('375-profile');
   await Promise.all(pages.map(p=>p.getByRole('button',{name:'ユーザー設定',exact:true}).first().click()));
  }
  await capture(width+'-account');
  for(const p of pages)await p.getByRole('button',{name:'外観',exact:true}).first().click();
  await capture(width+'-display');
  for(const [label,slug] of [['アクセシビリティ','accessibility'],['メッセージ','messages'],['キーボード操作','keyboard'],['通知','notifications'],['プライバシー・安全','privacy'],['プロフィール','edit-profile']]){
   await Promise.all(pages.map(async p=>{
    if(width===375)await p.getByLabel('設定一覧に戻る').click();
    await p.getByRole('navigation',{name:'設定項目'}).getByRole('button',{name:label,exact:true}).click();
   }));
   await capture(width+'-'+slug);
  }
  for(const p of pages){
   await p.getByLabel('設定を閉じる',{exact:true}).click();
   await p.getByRole('dialog',{name:'ユーザー設定'}).waitFor({state:'hidden'});
   await p.getByRole('button',{name:'サーバーを追加',exact:true}).first().click();
  }
  await capture(width+'-create');
 }
}finally{
 console.log('blocked',Array.from(new Set(blocked)).slice(0,8));await browser.close();
 assert.deepEqual(errors,[]);assert.equal(blocked.length,0);
}
