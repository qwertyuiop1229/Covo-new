import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {styles} from '../build.mjs';
const css=await styles();
const app=await build({stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';
 import {useDisplay,attributes} from '../../admission/display';
 function Chat(){return <article {...attributes(useDisplay('uid0'))}/> }
 import {ThemeStudio} from '../../src/components/ThemeStudio';
 import {AccountSwitcher} from '../../admission/AccountSwitcher';
 import {rememberProfile,rememberAccount} from '../../admission/account-slots';
 const avatar=document.createElement('canvas').toDataURL();
 for(const i of [0,1]){
  rememberAccount(i,{uid:'uid'+i,email:'mail'+i+'@example.com'});
  rememberProfile('uid'+i,'handle'+i,{displayName:'Name '+i,avatarUrl:i?undefined:avatar});
 }
 createRoot(document.querySelector('main')).render(<><Chat/><div className="settings-shade">
 <ThemeStudio uid="uid0" theme="light"/></div><AccountSwitcher dock/></>);
 `},plugins:[{name:'fake-gallery',setup(b){b.onLoad({filter:/actions\.ts$/},()=>({contents:'export async function nextAction(op,data){if(data.items){window.writes=(window.writes||0)+1;window.shared=data.items[0]?.share;return {book:{revision:data.revision+1,items:data.items}}}window.loads=(window.loads||0)+1;if(window.loads>1)return {colors:Array.from({length:12},(_,i)=>64949+i+data.page),next:data.page<72?data.page+12:null};return {colors:[64949,64949,65000],next:null}}'}))}}],
 jsx:'automatic',bundle:true,write:false});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
 for(const width of [320,390,1280]){
  const p=await browser.newPage({viewport:{width,height:720},hasTouch:engine===chromium});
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
  const field=studio.locator('.color-field');
  await field.waitFor();
  await p.waitForTimeout(250);
  const area=await field.boundingBox();
  {
   const cdp=engine===chromium?await p.context().newCDPSession(p):null;
   const drag=(type,x,y)=>cdp?cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y}]}):
    type==='touchStart'?p.mouse.move(x,y).then(()=>p.mouse.down()):type==='touchEnd'?p.mouse.up():p.mouse.move(x,y);
   await drag('touchStart',area.x+10,area.y+14);
   const read=()=>p.evaluate(()=>{
    const css=selector=>getComputedStyle(document.querySelector(selector));
    return [css('.color-loupe').backgroundColor,css('article').getPropertyValue('--dc-bg-canvas')];
   });
   let previous=await read();
   for(const fraction of [.25,.45,.65]){
    await drag('touchMove',area.x+area.width*fraction,area.y+area.height*fraction);
    await p.waitForFunction(x=>Math.abs(+document.querySelector('.color-field').ariaValueNow-x)<5,fraction*359);
    const now=await read();
    assert(now.every((value,i)=>value&&value!==previous[i]));
    assert.equal(await field.locator('.color-loupe').evaluate(el=>getComputedStyle(el).backgroundColor===getComputedStyle(el.previousElementSibling).backgroundColor&&el.parentElement.hasAttribute('data-picking')),true);
    previous=now;
   }
   await drag('touchEnd');
   await cdp?.detach();
   assert.equal(await field.getAttribute('data-picking'),null);
  }
  await p.waitForTimeout(80);
  assert(Math.abs(Number(await field.getAttribute('aria-valuenow'))-233)<10);
  const values=new Set();
  for(let y=10;y<50;y+=4){
   await field.click({position:{x:80,y}});
   values.add(await studio.locator('.color-picker input').inputValue());
  }
  assert.equal(values.size,10);
  await field.press('Home');
  assert.equal(await field.getAttribute('aria-valuenow'),'0');
  await studio.getByRole('button',{name:'隠す'}).click();
  const handle=studio.getByRole('button',{name:'パレットを表示'});
  await handle.waitFor();
  await p.waitForTimeout(200);
  const box=await handle.boundingBox();
  if(engine===chromium){
   const session=await p.context().newCDPSession(p);
   const touch=(type,x,y)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y}]});
   await touch('touchStart',box.x+24,box.y+24);
   for(let i=1;i<=7;i++)await touch('touchMove',box.x+24+(width-66-box.x)*i/7,box.y+24+(68-box.y)*i/7);
   await touch('touchEnd');
   await session.detach();
  }else{
  await p.mouse.move(box.x+24,box.y+24);
  await p.mouse.down();
  await p.mouse.move(width-42,92,{steps:6});
  await p.mouse.up();
  }
  assert((await handle.boundingBox()).x>width-86);
  if(engine===chromium)await handle.tap();else await handle.click();
  await studio.getByText('キャンセル').click();
  await gallery.waitFor();
  assert.equal(await gallery.locator('.color-cards button').count(),2);
  await gallery.getByRole('button',{name:'閉じる'}).click();
  await gallery.waitFor({state:'hidden'});
  await p.getByText('ほかのユーザーが作ったテーマを見る').click();
  await gallery.waitFor();
  assert.equal(await p.evaluate(()=>window.loads),1);
  await p.waitForTimeout(240);
  const rect=await gallery.boundingBox();
  assert(rect.width<=1221&&rect.width<=width&&rect.height>=640&&rect.height<=720);
  const tile=await gallery.locator('.color-cards button').first().boundingBox();
  assert(tile.x-rect.x<40);
  await gallery.getByRole('button',{name:'一覧を更新'}).click();
  await p.waitForFunction(()=>window.loads===2);
  if(width===320){
   const pane=gallery.locator('.color-pages');
   for(let j=0;j<6;j++){
    await gallery.getByText('続きを表示').click();
    await p.waitForTimeout(80);
    if(await pane.locator('.color-cards button').count()===84)break;
   }
   assert.equal(await pane.locator('.color-cards button').count(),84);
   await pane.evaluate(el=>el.scrollTop=150);
   await p.waitForTimeout(100);
   await gallery.getByRole('button',{name:'閉じる'}).click();
   await gallery.waitFor({state:'hidden'});
   await p.getByText('ほかのユーザーが作ったテーマを見る').click();
   await p.waitForTimeout(240);
   assert.equal(await p.evaluate(()=>window.loads),8);
   assert.equal(await pane.evaluate(el=>el.scrollTop),150);
  }
  await gallery.getByRole('button',{name:'閉じる'}).click();
  await gallery.waitFor({state:'hidden'});
  await p.getByText('テーマを作る').click();
  await studio.getByText('保存して閉じる').click();
  const mine=p.getByRole('button',{name:'マイテーマ 1'});
  await mine.waitFor();
  assert.equal(await p.evaluate(()=>window.shared),false);
  await mine.click();
  assert.equal(await studio.count(),0);
  assert.equal(await p.evaluate(()=>window.writes),1);
  if(engine===chromium){
   const cdp=await p.context().newCDPSession(p);
   const box=await mine.boundingBox();
   await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+36,y:box.y+44}]});
   await p.waitForTimeout(590);
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   await cdp.detach();
  }else await mine.click({button:'right'});
  const menu=p.locator('.color-menu');
  await menu.waitFor();
  await menu.getByText('編集').click();
  await studio.waitFor();
  assert.equal(await studio.getByText('削除').count(),0);
  await studio.getByText('キャンセル').click();
  await mine.click({button:'right'});
  await menu.getByText('削除').click();
  await mine.waitFor({state:'hidden'});
  assert.equal(await p.evaluate(()=>window.writes),2);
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
