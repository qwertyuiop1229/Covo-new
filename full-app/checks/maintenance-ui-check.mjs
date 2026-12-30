import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
const css=readFileSync(new URL('../../src/workspace.css',import.meta.url),'utf8');
const code=await build({
 stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:[
 "import {createRoot} from 'react-dom/client';",
 "import {ServiceAnnouncement,MaintenanceSummary} from '../../src/components/ServiceStatus';",
 "import {DisplayStudio} from '../../admission/DisplayStudio';",
 "import {INITIAL_APP_SETTINGS} from '../../src/data/defaultAppSettings';",
 "const me={displayName:'テスト',avatarColor:'#314969'};",
 "const root=createRoot(document.querySelector('main'));",
 "const notice={title:'配信テスト',text:'<b>本文</b> https://example.org/abc。'+'長文'.repeat(220),start:0,end:Date.now()+60000,audience:'all'};",
 "window.show=show=>root.render(<><MaintenanceSummary uid='self' features={['roles','channels','dmSeen','backup','pushSave','artRead']}/><DisplayStudio state={{appSettings:INITIAL_APP_SETTINGS,fontSize:15}} me={me} peer={me} dispatch={()=>{}}/>{show&&<ServiceAnnouncement status={{revision:1,notice}}/>}</>);window.show(true);"
 ].join('')},
 bundle:true,write:false,jsx:'automatic',format:'iife',define:{'import.meta.env.PROD':'false'},
 plugins:[{name:'notice',setup(b){
  b.onResolve({filter:/serviceStatusClient$/},()=>({path:'notice',namespace:'test'}));
  b.onLoad({filter:/notice$/,namespace:'test'},()=>({contents:"export const loadServiceNotice=async()=>window.notice"}));
 }}]
});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [320,390,1280]){
   const page=await browser.newPage({viewport:{width,height:720}});
   page.setDefaultTimeout(4000);
   await page.setContent('<style>*{box-sizing:border-box}'+css+'</style><main></main>');
   await page.evaluate(()=>{window.notice={title:'配信テスト',text:'<b>本文</b> https://example.org/abc。'+'長文'.repeat(220)}});
   await page.addScriptTag({content:code.outputFiles[0].text});
   const dialog=page.locator('.covo-news');
   await dialog.waitFor();
   assert.equal(await dialog.locator('b').count(),0);
   assert.equal(await dialog.locator('a').getAttribute('href'),'https://example.org/abc');
   assert.equal(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth),true);
   await dialog.getByRole('button',{name:'閉じる'}).click();
   await dialog.waitFor({state:'detached'});
   await page.evaluate(()=>window.dispatchEvent(new Event('covo-show-news',{cancelable:true})));
   await dialog.waitFor();
   await page.evaluate(()=>window.show(false));
   await dialog.waitFor({state:'detached'});
   const update=uid=>page.evaluate(uid=>{
    window.covoThreadPolicy={uid,received:performance.now(),service:{maintenance:{channels:true,dmSeen:true,backup:true,pushSave:true,artRead:true},serverNow:1000,maintenanceUntil:2000}};
    window.dispatchEvent(new Event('covo-thread-policy'));
   },uid);
   const summary=page.locator('.covo-maintenance-summary');
   await update('other');
   assert.equal(await summary.count(),0);
   await update('self');
   await summary.waitFor();
   assert.match(await summary.textContent(),/チャンネルの作成.*個チャの既読送信.*回復コードの作成.*プッシュ通知の新規登録.*サーバー素材/);
   assert.ok(await summary.evaluate(e=>e.scrollWidth<=e.clientWidth));
   await summary.waitFor({state:'detached'});
   await page.getByRole('button',{name:'プレビューを拡大'}).click();
   assert.equal(await page.getByRole('slider').count(),4);
   assert.ok(await page.locator('.covo-studio').evaluate(d=>d.scrollWidth<=d.clientWidth&&d.scrollHeight<=d.clientHeight));
   await page.getByRole('button',{name:'調整を閉じる'}).click();
   console.log(engine.name(),width,'notice and studio passed');
   await page.close();
  }
 }finally{await browser.close()}
}
