import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const origin='https://covo-talk.web.app';
const browser=await chromium.launch();
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 page.setDefaultTimeout(11000);
 await page.goto(origin+'/#talk');
 await page.getByRole('button',{name:'アカウントを作成する'}).waitFor();
 await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL===location.origin+'/next-push.js');
 const manifest=await page.evaluate(async()=>await (await fetch(document.querySelector('link[rel=manifest]').href)).json());
 assert.equal(manifest.start_url,'/#talk');
 for(const path of ['next-push.js',...manifest.icons.map(i=>i.src.slice(1))]){
  const response=await fetch(origin+'/'+path);
  assert.equal(response.status,200);
  if(!Buffer.from(await response.arrayBuffer()).equals(readFileSync('../site/'+path)))throw Error(path);
 }
 await page.reload();await page.getByRole('button',{name:'Googleで続ける'}).waitFor();
 console.log('Production manifest, icons, worker control and login reload passed');
}finally{await browser.close()}
