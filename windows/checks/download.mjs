import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {styles} from '../../full-app/build.mjs';

const browser=await chromium.launch();
const css=await styles();
const icon=await readFile('public/covo-splash-mark.png');
try{
  for(const published of [false,true]){
    const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {TitleBar} from './src/components/TitleBar';
      const root=createRoot(document.querySelector('main'));
      window.render=(currentUserId)=>root.render(<TitleBar state={{currentUserId,users:{me:{id:'me'}},servers:[],friends:[],dmThreads:[],activeNav:'dm',dmSubView:'friends',appSettings:{}}} dispatch={()=>{}}/>);
      window.render('');
    `},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture',setup(b){
      b.onLoad({filter:/auth-bridge\.ts$/},()=>({contents:"export const auth={onAuthStateChanged:cb=>{window.signed=cb;return ()=>{}},currentUser:{uid:'me',getIdTokenResult:async()=>({token:'fixture',claims:{covoReviewer:window.reviewer===true},signInProvider:'google.com'})}}"}));
      b.onLoad({filter:/WindowsDownload\.tsx$/},async a=>({loader:'tsx',contents:(await readFile(a.path,'utf8')).replace(/publishedWindowsVersion: string = '[^']*'/,"publishedWindowsVersion: string = '"+(published?'0.1.0':'')+"'")}));
    }}]});
    const page=await browser.newPage();
    page.setDefaultTimeout(4000);
    const requests=[];
    await page.route('**/*',r=>{
      const url=new URL(r.request().url());requests.push(url.hostname);
      return url.pathname==='/'?r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><main></main>'}):r.fulfill({contentType:'image/png',body:icon});
    });
    await page.goto('https://local.test/');
    await page.addStyleTag({content:css});
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const button=page.getByRole('button',{name:'Windows 版をダウンロード'});
    await page.getByLabel('受信ボックス').first().waitFor();
    assert.equal(await button.count(),0);
    await page.evaluate(()=>window.render('me'));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await button.count(),Number(published));
    if(published){
      for(const width of [1280,375,320]){
        await page.setViewportSize({width,height:660});
        await button.click();
        const modal=page.getByRole('dialog');
        await modal.waitFor();
        await modal.getByText('Windows 11 x64　v0.1.0').waitFor();
        await modal.getByText('Windows 10 22H2 x64 は動作未検証です。').waitFor();
        assert.ok(await modal.evaluate(d=>d.scrollWidth<=d.clientWidth));
        assert.equal(await modal.locator('a').getAttribute('href'),'https://github.com/qwertyuiop1229/Covo-new/releases/download/windows-v0.1.0/CovoSetup.exe');
        await modal.locator('img').evaluate(i=>i.decode());
        await page.screenshot({path:'full-app/results/w54-download-'+width+'.png'});
        await page.keyboard.press('Escape');
        await modal.waitFor({state:'hidden'});
      }
      await button.click();
      await page.evaluate(()=>window.render(''));
      await page.getByRole('dialog').waitFor({state:'detached'});
      assert.equal(await button.count(),0);
    }
    assert.ok(requests.every(h=>h==='local.test'));
    await page.evaluate(()=>window.render(''));
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const actions=[];
    await page.route('**/direct',async r=>{
      const data=r.request().postDataJSON();
      actions.push(data.action);
      if(data.action==='approve')return r.fulfill({status:204});
      if(data.action==='download')return r.fulfill({contentType:'application/octet-stream',body:'sample'});
      await r.fulfill({json:{version:'0.1.5'}});
    });
    await page.evaluate(()=>{window.reviewer=true;history.replaceState({},'','/?approveBeta='+'a'.repeat(64));window.render('me')});
    const approve=page.getByText('番号が一致したのでインストールを許可');
    await approve.waitFor();
    assert.deepEqual(actions,['status']);
    await approve.click();
    await page.getByText(/許可しました/).waitFor();
    await page.keyboard.press('Escape');
    const blue=page.getByRole('button',{name:'Windows ベータ版をダウンロード'});
    if(published)assert.ok((await blue.boundingBox()).x<(await button.boundingBox()).x);
    await blue.click();
    const download=page.waitForEvent('download');
    await page.getByText('ベータ版を入手').click();
    assert.equal((await download).suggestedFilename(),'CovoBetaSetup-0.1.5.exe');
    assert.deepEqual(actions,['status','approve','download']);
    await page.evaluate(()=>window.render(''));
    await blue.waitFor({state:'detached'});
    await page.evaluate(()=>{history.replaceState({},'','/?windowsBeta=1#talk');window.render('me')});
    await page.getByText('ベータ版を入手').waitFor();
    assert.equal(page.url(),'https://local.test/#talk');
    assert.deepEqual(actions,['status','approve','download','status']);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>window.render(''));
    await blue.waitFor({state:'detached'});
    await page.evaluate(()=>{
      window.__COVO_DESKTOP__={version:1,betaVersion:'',window:async()=>true};
      window.render('me');
    });
    await page.waitForSelector('.covo-desktop-bar');
    const installed=JSON.parse(await readFile('package.json','utf8')).version;
    let web=installed;
    await page.route('**/release.json',r=>r.fulfill({json:{version:web,revision:'b'.repeat(64)}}));
    const check=()=>page.evaluate(()=>window.dispatchEvent(new Event('covo-beta-manual',{cancelable:true})));
    assert.equal(await check(),true,'stable app ignores beta checks');
    await page.evaluate(()=>{
      window.reviewer=false;
      window.__COVO_DESKTOP__.betaVersion='0.1.4';
      window.render('me');
    });
    await page.waitForSelector('dialog[aria-label="Windows 版の更新"]',{state:'attached'});
    const before=actions.length;
    assert.equal(await check(),false);
    await page.getByText('このアカウントで確認できる更新はありません。').waitFor();
    assert.equal(actions.length,before);
    await page.evaluate(()=>window.reviewer=true);
    await page.route('**/direct',r=>r.fulfill({status:403}),{times:1});
    await check();
    await page.getByText('このアカウントで確認できる更新はありません。').waitFor();
    await page.route('**/direct',r=>r.fulfill({json:{version:'0.1.4'}}),{times:1});
    await check();
    await page.getByText('ベータ版は最新です').waitFor();
    await page.getByText('Web 版は最新です').waitFor();
    assert.ok((await page.locator('.covo-update-parts').innerText()).includes(installed));
    const updates=page.locator('dialog.covo-updates');
    assert.ok(await updates.evaluate(el=>{
      const center=node=>{const r=node.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]};
      const [x,y]=center(el),mark=el.querySelector('.covo-smile'),[mx,my]=center(mark);
      return mark.getBoundingClientRect().width>112&&Math.abs(mx-x)<2&&Math.abs(my-y)<2&&Math.abs(center(el.querySelector('footer button'))[0]-x)<2;
    }));
    await updates.getByRole('button',{name:'閉じる'}).click();
    await updates.waitFor({state:'hidden'});
    web='888.0.1';
    await check();
    await page.getByText('新しいベータ版があります').waitFor();
    await page.getByText('Web 版を更新して再読み込み').waitFor();
    await page.getByText('両方を更新').waitFor();
    await page.evaluate(()=>window.__COVO_DESKTOP__.window=async op=>{window.handoff=op;return false});
    await page.getByText('両方を更新').click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(()=>window.handoff),'beta-download');
    await page.evaluate(()=>window.__COVO_DESKTOP__.window=async op=>op==='beta-download');
    if(published){
      await page.getByText('両方を更新').click();
      await page.waitForURL(url=>url.searchParams.get('covo-update')?.startsWith('b'.repeat(64)+'.'));
    }else{
      await page.evaluate(()=>window.signed(null));
    }
    await page.getByRole('dialog').waitFor({state:'hidden'});
    if(published)assert.ok(page.url().includes('covo-update='));
    await page.close();
  }
  console.log('Release gate, login, logout, Escape, public URL and widths passed');
}finally{await browser.close()}
