import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {styles} from '../../full-app/build.mjs';

const css=await styles();
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {TitleBar} from './src/components/TitleBar';
function App(){
  const [room,setRoom]=React.useState('home');
  const state={servers:[{id:'s',name:'放課後',channels:[{id:'a',name:'一般'},{id:'b',name:'部室'}]}],
    currentUserId:'test',friends:[],dmThreads:[{id:'dm',userId:'peer',unreadCount:0}],users:{peer:{id:'peer',displayName:'yuki'}},
    activeNav:room==='home'||room==='dm'?'dm':room==='discover'?'discover':'server',
    activeServerId:'s',activeChannelId:room,dmSubView:room==='dm'?{threadId:'dm'}:'friends',appSettings:{unreadBadge:true}};
  function go(a){
    setRoom(a.type==='OPEN_DM_WITH_USER'?'dm':a.type==='SELECT_DISCOVER'?'discover':
      a.type==='SELECT_SERVER'?'a':a.channelId||'home');
  }
  return <><TitleBar state={state} dispatch={go}/><output>{room}</output></>;
}
createRoot(document.querySelector('main')).render(<App/>);
`},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch();
try{
  for(const [width,scale,desktop] of [[800,1.5,true],[1440,1,true],[1280,1,false]]){
    const page=await browser.newPage({viewport:{width,height:600},deviceScaleFactor:scale});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(3500);
    await page.route('https://ui.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ja"><body><main></main></body></html>'}));
    await page.goto('https://ui.test/');
    await page.addStyleTag({content:css});
    if(desktop)await page.evaluate(()=>{
      window.commands=[];
      window.__COVO_DESKTOP__={version:1,window:async cmd=>window.commands.push(cmd)};
    });
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('受信ボックス').waitFor();
    assert.equal(await button('最小化').count(),Number(desktop));
    if(desktop){
      const bar=page.locator('header').first();
      assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth));
      assert.equal((await bar.boundingBox()).height,38);
      await page.keyboard.press('Control+k');
      const input=page.getByLabel('移動先');
      await input.fill('部室');
      await input.press('Enter');
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await button('戻る').click();
      await page.locator('output').getByText('home',{exact:true}).waitFor();
      await button('進む').click();
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await button('会話を検索').click();
      await input.fill('yuki');
      await input.press('Enter');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await page.locator('dialog').waitFor({state:'hidden'});
      for(const name of ['最小化','最大化または元に戻す','ウィンドウを閉じる'])await button(name).click();
      assert.deepEqual(await page.evaluate(()=>window.commands),['custom','minimize','maximize','close']);
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(width,scale,desktop?'desktop':'web','passed');
  }
}finally{await browser.close()}
