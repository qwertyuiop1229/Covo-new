import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {styles} from '../build.mjs';
const css=await styles();
const app=await build({stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';
 import {ThemeStudio} from '../../src/components/ThemeStudio';
 import {AccountSwitcher} from '../../admission/AccountSwitcher';
 import {rememberProfile,rememberAccount} from '../../admission/account-slots';
 const avatar=document.createElement('canvas').toDataURL();
 for(const i of [0,1]){
  rememberAccount(i,{uid:'uid'+i,email:'mail'+i+'@example.com'});
  rememberProfile('uid'+i,'handle'+i,{displayName:'Name '+i,avatarUrl:i?undefined:avatar});
 }
 createRoot(document.querySelector('main')).render(<><div className="settings-shade">
 <ThemeStudio uid="uid0" theme="light"/></div><AccountSwitcher dock/></>);
 `},plugins:[{name:'fake-gallery',setup(b){b.onLoad({filter:/actions\.ts$/},()=>({contents:'export async function nextAction(){return {colors:[64949,64949,1],next:null}}'}))}}],
 jsx:'automatic',bundle:true,write:false});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
 for(const width of [320,390,1280]){
  const p=await browser.newPage({viewport:{width,height:720}});
  p.setDefaultTimeout(4000);
  await p.route('https://test.invalid/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><main data-theme="light"></main>'}));
  await p.goto('https://test.invalid/');
  await p.addStyleTag({content:css});
  await p.addScriptTag({content:app.outputFiles[0].text});
  await p.getByText('ほかのユーザーが作ったテーマを見る').click();
  const gallery=p.locator('dialog.color-gallery');
  await gallery.waitFor();
  await gallery.locator('.color-cards button').first().click();
  const studio=p.locator('.color-studio');
  assert(await studio.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().left>=0));
  await studio.getByText('キャンセル').click();
  await gallery.waitFor();
  assert.equal(await gallery.locator('.color-cards button').count(),2);
  await gallery.getByText('閉じる').click();
  await gallery.waitFor({state:'hidden'});
  await p.locator('.covo-dock-switch-trigger').evaluate(el=>el.click());
  assert.equal(await p.locator('.covo-dock-switch-panel img').count(),1);
  await p.locator('.covo-dock-switch-manage').evaluate(el=>el.click());
  const dialog=p.locator('.covo-account-switch-dialog');
  for(const i of [0,1]){
   const row=dialog.locator('[data-account-slot="'+i+'"]');
   for(const field of ['Name '+i,'@handle'+i,'mail'+i+'@example.com'])assert((await row.innerText()).includes(field));
   assert.equal(await row.locator('img').count(),1-i);
  }
  console.log(engine.name(),width,'theme gallery, cancel, account avatars and identity passed');
  await p.close();
 }
 }finally{await browser.close()}
}
