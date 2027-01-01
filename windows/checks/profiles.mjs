import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const stub={
  './actions':'export const nextAction=(kind,args,other,uid)=>window.action(uid,args)',
  '../admission/auth-bridge':'export const auth=window.auth',
  './push':'export const registeredPush=async()=>true,enablePush=async()=>{},savedPush=()=>true,subscription=async()=>({endpoint:window.endpoint}),pairedEndpoints=new Map()'
};
async function bundle(published){
  const result=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {PairPrompt,LinkedBrowsers} from './full-app/pairing';
    const root=createRoot(document.querySelector('main'));
    window.render=uid=>{
      window.auth.currentUser={uid};
      root.render(<PairPrompt key={uid} uid={uid}/>);
    };
    window.settings=()=>root.render(<LinkedBrowsers uid="alex"/>);
    window.render('alex');
  `},jsx:'automatic',bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture',setup(b){
    b.onResolve({filter:/.*/},a=>a.importer.endsWith('pairing.tsx')&&stub[a.path]?{path:a.path,namespace:'stub'}:undefined);
    b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stub[a.path]}));
    b.onLoad({filter:/WindowsDownload\.tsx$/},async a=>({loader:'tsx',contents:(await readFile(a.path,'utf8')).replace(/publishedWindowsVersion: string = '[^']*'/,"publishedWindowsVersion: string = '"+(published?'0.1.0':'')+"'")}));
  }}]});
  return result.outputFiles[0].text;
}
const enabled=await bundle(true),disabled=await bundle(false);
for(const channel of ['chrome','msedge']){
  const browser=await chromium.launch({channel});
  try{
    const links=new Set();
    const profiles=[];
    for(const id of ['A','B']){
      const ctx=await browser.newContext();
      const page=await ctx.newPage();
      page.setDefaultTimeout(5000);
      await ctx.route('https://local.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'}));
      await page.exposeFunction('action',(uid,{op,endpoint})=>{
        assert.equal(endpoint,id);
        const pair=uid+'/'+id;
        if(op==='desktopOffer')return {paired:false,token:'12345678-1234-1234-1234-123456789abc'};
        if(op==='desktopDetach')links.delete(pair);
        return {paired:links.has(pair)};
      });
      await page.goto('https://local.test/');
      await page.evaluate(value=>{window.auth={};window.endpoint=value},id);
      await page.addScriptTag({content:disabled});
      await page.waitForTimeout(200);
      assert.equal(await page.locator('section').count(),0);
      assert.equal(await page.evaluate(()=>localStorage.length),0);
      await page.reload();
      await page.evaluate(value=>{window.auth={};window.endpoint=value},id);
      await page.addScriptTag({content:enabled});
      await page.getByText('連携用の番号を発行').click();
      const stable=await page.getByText('Covo を開く',{exact:true}).getAttribute('href');
      assert.match(stable,/^covo-stable:\/\/pair\//);
      assert.equal(await page.getByText('Covo Beta で開く').getAttribute('href'),stable.replace('covo-stable:','covo:'));
      links.add('alex/'+id);
      await page.evaluate(()=>window.dispatchEvent(new CustomEvent('covo-browser-paired',{detail:'123456'})));
      await page.getByText('Windows 版と通知を連携しました').waitFor();
      await page.getByRole('dialog').getByText('閉じる').click();
      await page.getByText('Windows 版と連携中').waitFor();
      profiles.push(page);
    }
    await profiles[0].getByText('このブラウザーの連携を解除').click();
    await profiles[0].getByText('連携用の番号を発行').waitFor();
    assert.deepEqual([...links],['alex/B']);
    await profiles[1].evaluate(()=>window.render('sam'));
    await profiles[1].getByText('連携用の番号を発行').waitFor();
    assert.equal(await profiles[1].getByText('Windows 版と連携中').count(),0);
    const win=await browser.newPage();
    win.setDefaultTimeout(4000);
    await win.route('https://local.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><section data-pair-account="alex"><main></main></section><dialog id="settings">設定</dialog>'}));
    await win.goto('https://local.test/');
    await win.evaluate(()=>{
      window.auth={};
      window.action=async(uid,{op})=>op==='desktopLinks'?{links:[]}:{paired:op==='desktopPair'&&uid==='alex'};
      window.__COVO_DESKTOP__={pair:async()=>window.pendingCode};
    });
    await win.addScriptTag({content:enabled});
    await win.getByText('ブラウザーとの通知連携').waitFor();
    await win.getByText('閉じる').click();
    await win.evaluate(()=>{
      document.querySelector('#settings').showModal();
      window.pendingCode='abcdef78-1234-1234-1234-123456789abc';
      window.dispatchEvent(new Event('covo-pair-request'));
    });
    await win.getByText('ABC DEF').waitFor();
    await win.getByText('番号が一致したので連携').click();
    await win.getByText(/^連携しました。/).waitFor();
    await win.getByText('閉じる').click();
    assert.ok(await win.locator('#settings:modal').count());
    await win.evaluate(()=>{
      document.querySelector('#settings').close();
      window.__COVO_DESKTOP__.pairBrowser=()=>true;
      window.action=async(uid,{op,...data})=>{
        if(op==='desktopPolicy')window.policy=data;
        return {links:[{id:'one',at:1,dm:true,group:true,all:false,...window.policy}]};
      };
      window.settings();
    });
    await win.getByText('連携中 · 1 件').waitFor();
    assert.equal(await win.getByText('ブラウザーの通知設定を開く').count(),0);
    await win.getByRole('switch').last().click();
    await win.getByRole('switch').first().click();
    assert.deepEqual(await win.evaluate(()=>window.policy),{id:'one',dm:false,group:true,all:true});
    await win.getByText('自動に戻す').click();
    await win.waitForFunction(()=>window.policy.dm&&!window.policy.all);
    await win.evaluate(()=>{
      localStorage.removeItem('covo.pair.offered/alex/windows');
      window.pendingCode=null;
      window.action=async()=>{window.checked=true;return {links:[{id:'one',at:1}]}};
      window.render('alex');
    });
    await win.waitForFunction(()=>window.checked);
    await win.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    assert.equal(await win.getByText('ブラウザーとの通知連携').count(),0);
    console.log(channel,browser.version(),'isolated profile UI, release gate, unlink and account switch passed (mock endpoints)');
  }finally{await browser.close()}
}
