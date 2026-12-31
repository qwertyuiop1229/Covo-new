import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {styles} from '../build.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const {outputFiles:[bundle]}=await build({stdin:{loader:'tsx',resolveDir:root,contents:
 "import React from 'react';import {createRoot} from 'react-dom/client';import {AppNotifications} from './src/components/AppNotifications';"+
 "const view=createRoot(document.getElementById('root')); const state={currentUserId:'test',appSettings:{reduceMotion:false},dmThreads:[],servers:[],users:{},mutedChannelIds:[],mutedServerIds:[]};"+
 "const dispatch=action=>{window.lastAction=action}; window.system=systemMessages=>view.render(<AppNotifications state={state} systemMessages={systemMessages} dispatch={dispatch}/>);"+
 "window.news=(...titles)=>window.dispatchEvent(new CustomEvent('covo-foreground-message',{detail:{account:'test',arrivals:titles.map(title=>({room:'dm/'+title,title}))}}));window.system([]);"},
 bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"'}});
const css=await styles();
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [390,1280]){
   const page=await browser.newPage({viewport:{width,height:640}});
   page.setDefaultTimeout(8000);
   await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html data-theme="dark"><meta name="viewport" content="width=device-width,initial-scale=1"><div class="covo-app-shell" data-toast-above-composer id="root"></div></html>'}));
   await page.goto('https://covo.test/');
   await page.addStyleTag({content:css});
   await page.addScriptTag({content:bundle.text});
   const system=page.getByRole('complementary',{name:'システム通知'});
   const message=page.getByRole('complementary',{name:'新着メッセージ通知'});
   await page.evaluate(()=>window.system(['システム1','システム2']));
   await system.getByText('システム2').waitFor();
   await page.evaluate(()=>window.news('会話1','会話2'));
   await message.getByText('会話2').waitFor();
   await page.waitForFunction(()=>Array.from(document.querySelectorAll('.covo-notice-card')).every(el=>getComputedStyle(el).opacity==='1'));
   assert.equal(await message.locator('article').count(),1);
   assert.equal(await system.locator('article').count(),1);
   assert.equal(await message.locator('.covo-notice-main span').first().textContent(),'会話2');
   const top=await system.boundingBox();
   const corner=await message.boundingBox();
   assert.ok(top.y>=8&&top.y<=22&&Math.abs(top.x+top.width/2-width/2)<2);
   assert.ok(width-corner.x-corner.width>=8&&width-corner.x-corner.width<=22);
   assert.ok(640-corner.y-corner.height>=8&&640-corner.y-corner.height<=22);
   const systemAnimation=await system.locator('article').first().evaluate(el=>getComputedStyle(el).animationName);
   const messageAnimation=await message.locator('article').last().evaluate(el=>getComputedStyle(el).animationName);
   assert.equal(systemAnimation,'covo-notice-in');assert.equal(messageAnimation,'covo-message-notice-in');
   await page.evaluate(()=>{window.system(['システム3']);window.news('会話3')});
   const fold=side=>side.locator('.covo-notice-folding');
   await fold(system).getByText('システム2').waitFor();
   await fold(message).getByText('会話2').waitFor();
   assert.equal(await fold(system).evaluate(el=>getComputedStyle(el).getPropertyValue('--covo-fold-y').trim()),'5px');
   assert.equal(await fold(message).evaluate(el=>getComputedStyle(el).getPropertyValue('--covo-fold-y').trim()),'-5px');
   await fold(message).waitFor({state:'detached'});
   await page.evaluate(()=>window.news(...Array.from({length:20},(_,i)=>'連続 '+(i+1))));
   await message.getByRole('button',{name:/20件の通知を表示/}).click();
   const scroll=message.locator('.covo-notice-scroll');
   await scroll.locator('article').last().getByText('連続 20',{exact:true}).waitFor();
   await message.locator('.covo-notice-scroll[data-fade=true]').waitFor();
   assert.ok(await scroll.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<2));
   await scroll.evaluate(el=>{el.scrollTop=0});
   assert.ok(await scroll.evaluate(el=>el.scrollTop<2));
   await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight});
   await message.getByRole('button',{name:/ダイレクトメッセージ 連続 20/}).click();
   assert.deepEqual(await page.evaluate(()=>window.lastAction),{type:'SELECT_HOME',subView:{threadId:'dm/連続 20'}});
   await page.mouse.click(1,300);
   await message.waitFor({state:'hidden'});
   await page.clock.install();
   await page.evaluate(()=>window.news('古い会話','新しい会話'));
   await message.getByRole('button',{name:/2件の通知を表示/}).click();
   await page.clock.fastForward(8100);
   assert.equal(await message.locator('article').count(),2);
   await page.mouse.click(1,300);
   await page.clock.fastForward(250);
   await message.waitFor({state:'hidden'});
   await page.evaluate(()=>window.news('先の会話'));
   await page.clock.fastForward(4500);
   await page.evaluate(()=>window.news('後の会話'));
   await message.getByRole('button',{name:/2件の通知を表示/}).waitFor();
   await page.clock.fastForward(3000);
   assert.equal(await message.locator('article').count(),1);
   await page.clock.fastForward(4500);
   await message.waitFor({state:'hidden'});
   await page.evaluate(()=>window.system(['新しい通知','最新の通知']));
   await system.getByRole('button',{name:'この通知の束を閉じる'}).click({force:true});
   await page.clock.fastForward(250);
   await system.waitFor({state:'hidden'});
   await page.evaluate(()=>window.system(['再表示']));
   await system.getByText('再表示').waitFor();
   await page.emulateMedia({reducedMotion:'reduce'});
   assert.equal(await system.locator('article').first().evaluate(el=>getComputedStyle(el).animationName),'none');
   for(const first of [false,true]){
    await page.evaluate(first=>{
     const room=first?'chn/1':'dm/1',seq=4,account='test';
     const send=(name,detail)=>window.dispatchEvent(new CustomEvent('covo-foreground-'+name,{detail:{account,...detail}}));
     const arrival=()=>send('message',{arrivals:[{room,title:'会話',seq}]});
     if(!first)arrival();
     send('preview',{room,seq,text:'長い本文'.repeat(35)});
     if(first)arrival();
    },first);
    await message.getByText(/^長い本文.*…$/).waitFor();
    assert.ok(!await page.evaluate(()=>JSON.stringify(localStorage).includes('長い本文')));
    await message.getByRole('button',{name:'通知を閉じる'}).click();
    await page.clock.fastForward(400);
    await message.waitFor({state:'hidden'});
   }
   console.log(engine.name(),width,'positions, motion, order, overflow and destination verified');
   await page.close();
  }
 }finally{await browser.close()}
}
