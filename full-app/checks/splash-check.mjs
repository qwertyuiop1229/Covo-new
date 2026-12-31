import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
const read=name=>readFileSync(new URL('../../site/'+name,import.meta.url));
const entry=await build({entryPoints:[fileURLToPath(new URL('../../admission/splash.ts',import.meta.url))],bundle:true,format:'iife',globalName:'splash',write:false});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const colorScheme of ['light','dark']){
   const page=await browser.newPage({colorScheme,viewport:{width:834,height:1194},hasTouch:true});
   const slow=process.argv.includes('--slow')&&engine===chromium;
   if(slow){
    const client=await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate',{rate:6});
   }
   let images=0;
   await page.route('**/*',r=>{
    const file=new URL(r.request().url()).pathname.slice(1)||'index.html';
    if(file==='covo-splash-mark.png')images++;
    if(!['index.html','welcome.css','admission.css','covo-splash-mark.png'].includes(file))return r.abort();
    return r.fulfill({contentType:file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html; charset=utf-8',body:read(file)});
   });
   await page.goto('https://covo.test/');
   await page.addScriptTag({content:entry.outputFiles[0].text});
   const logo=page.locator('[data-covo-splash] span').last();
   await page.evaluate(()=>{splash.advanceSplash(50);splash.advanceSplash(18)});
   const level=page.locator('.covo-level');
   const height=await level.evaluate(el=>el.getBoundingClientRect().height);
   await page.waitForFunction(h=>Math.abs(new DOMMatrix(getComputedStyle(document.querySelector('.covo-level')).transform).m42/h-.45)<.001,height,{timeout:2500});
   const waves=page.locator('.covo-level svg');
   const positions=()=>waves.evaluateAll(nodes=>nodes.map(el=>new DOMMatrix(getComputedStyle(el).transform).m41));
   const before=await positions();
   await page.waitForTimeout(110);
   const after=await positions();
   assert.ok(after[0]!==before[0]&&after[1]!==before[1]);
   const box=await logo.boundingBox();
   assert.ok(Math.abs(box.x+box.width/2-417)<1&&Math.abs(box.y+box.height/2-597)<1);
   assert.equal(images,1);
   if(process.argv.includes('--preview'))await page.screenshot({path:join(tmpdir(),'covo-fill-'+colorScheme+'.png'),clip:{x:267,y:487,width:300,height:220}});
   if(slow){
    const frames=await page.evaluate(async()=>{
     const gaps=[];
     let last=await new Promise(requestAnimationFrame);
     for(let i=0;i<90;i++){
      if(i%20===0)splash.advanceSplash(55+i*.4);
      const now=await new Promise(requestAnimationFrame);
      gaps.push(now-last);
      last=now;
     }
     return gaps.sort((a,b)=>a-b);
    });
    console.log('Chromium 6x CPU slowdown',colorScheme,'rAF median/p95 ms',frames[45],frames[85]);
   }
   await page.evaluate(()=>{
    document.documentElement.setAttribute('data-covo-workspace-starting','test');
    splash.releaseSplash('data-covo-starting');
   });
   assert.equal(await page.locator('main').isVisible(),false);
   await page.evaluate(()=>splash.releaseSplash('data-covo-workspace-starting',true));
   await page.waitForFunction(()=>{
    const el=document.querySelector('[data-covo-splash]');
    const opacity=Number(getComputedStyle(el).opacity);
    return opacity<1&&opacity>0;
   },null,{timeout:1500});
   const finishing=await logo.boundingBox();
   assert.equal(finishing?.width,box.width);
   assert.equal(finishing?.height,box.height);
   await logo.waitFor({state:'hidden',timeout:2000});
   assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.target?.closest('[data-covo-splash]')).length),0);
   assert.ok(await page.locator('main').isVisible());
   await page.evaluate(()=>{
    splash.resetSplash();
    document.documentElement.setAttribute('data-covo-starting','');
    splash.advanceSplash(96);
    splash.releaseSplash('data-covo-starting');
   });
   assert.equal(await page.locator('[data-covo-splash]').getAttribute('data-progress'),'100');
   await logo.waitFor({state:'hidden',timeout:2000});
   await page.evaluate(()=>{
    window.__COVO_DESKTOP__={version:1};
    splash.resetSplash();
    document.documentElement.setAttribute('data-covo-starting','');
    splash.advanceSplash(20);
   });
   await page.waitForFunction(()=>new DOMMatrix(getComputedStyle(document.querySelector('.covo-level')).transform).m42>0);
   await page.evaluate(()=>splash.releaseSplash('data-covo-starting'));
   await page.waitForFunction(()=>Number(getComputedStyle(document.querySelector('[data-covo-splash]')).opacity)<1);
   assert.ok(await level.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).m42/el.offsetHeight)<-.10);
   await logo.waitFor({state:'hidden',timeout:2000});
   await page.emulateMedia({reducedMotion:'reduce'});
   await page.evaluate(()=>{splash.resetSplash();document.documentElement.setAttribute('data-covo-starting','');splash.advanceSplash(25)});
   assert.ok(Math.abs(await level.evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).m42)/height-.70)<.001);
   assert.deepEqual(await positions(),[0,0]);
   await page.evaluate(()=>splash.releaseSplash('data-covo-starting'));
   assert.equal(await logo.isVisible(),false);
   console.log(engine.name(),colorScheme,'center, single request, gates, retry, reduced motion passed');
   await page.close();
  }
 }finally{await browser.close()}
}
