import {chromium,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
const read=name=>readFileSync(new URL('../site/'+name,import.meta.url));
const entry=await build({entryPoints:['admission/splash.ts'],bundle:true,format:'iife',globalName:'splash',write:false});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const colorScheme of ['light','dark']){
   const page=await browser.newPage({colorScheme,viewport:{width:834,height:1194},hasTouch:true});
   let images=0;
   await page.route('**/*',r=>{
    const file=new URL(r.request().url()).pathname.slice(1)||'index.html';
    if(file==='covo-splash-mark.png')images++;
    if(!['index.html','welcome.css','admission.css','covo-splash-mark.png'].includes(file))return r.abort();
    return r.fulfill({contentType:file.endsWith('.css')?'text/css':file.endsWith('.png')?'image/png':'text/html; charset=utf-8',body:read(file)});
   });
   await page.goto('https://covo.test/');
   await page.addScriptTag({content:entry.outputFiles[0].text});
   const logo=page.locator('[data-covo-splash] img').last();
   await page.evaluate(()=>{splash.advanceSplash(50);splash.advanceSplash(18)});
   await page.waitForFunction(()=>getComputedStyle(document.querySelector('[data-covo-splash] img+img')).clipPath.includes('50%'));
   const box=await logo.boundingBox();
   assert.ok(Math.abs(box.x+box.width/2-417)<1&&Math.abs(box.y+box.height/2-597)<1);
   assert.equal(images,1);
   if(process.argv.includes('--preview'))await page.screenshot({path:join(tmpdir(),'covo-fill-'+colorScheme+'.png'),clip:{x:267,y:487,width:300,height:220}});
   await page.evaluate(()=>{
    document.documentElement.setAttribute('data-covo-workspace-starting','test');
    splash.releaseSplash('data-covo-starting');
   });
   assert.equal(await page.locator('main').isVisible(),false);
   await page.evaluate(()=>splash.releaseSplash('data-covo-workspace-starting',true));
   await logo.waitFor({state:'hidden',timeout:2000});
   assert.ok(await page.locator('main').isVisible());
   await page.emulateMedia({reducedMotion:'reduce'});
   await page.evaluate(()=>{splash.resetSplash();document.documentElement.setAttribute('data-covo-starting','');splash.advanceSplash(25)});
   assert.match(await logo.evaluate(el=>getComputedStyle(el).clipPath),/75%/);
   await page.evaluate(()=>splash.releaseSplash('data-covo-starting'));
   assert.equal(await logo.isVisible(),false);
   console.log(engine.name(),colorScheme,'center, single request, gates, retry, reduced motion passed');
   await page.close();
  }
 }finally{await browser.close()}
}
