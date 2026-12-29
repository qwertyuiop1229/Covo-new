import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,firefox,webkit} from 'playwright';
import {adapted} from './original-view.mjs';

const {outputFiles}=await build({
 stdin:{contents:`
  import {renderThread} from '../admission/thread';
  window.calls=[];
  window.openRoom=(room,direct=true,removed=false,received=[])=>renderThread(document.querySelector('#log'),{
   uid:'owner',room,direct,me:'owner',title:'試験',locked:false,waiting:false,
   rows:!removed&&['calendar','reply'].includes(room)?[{id:'12345678-1234-1234-1234-123456789abc',seq:1,mine:false,name:'friend',body:'日付確認',posted:Math.floor(Date.now()/1000),read:[],likes:[]}]:received,
   observer:new IntersectionObserver(()=>{}),
   send:(body,files,reply,id)=>new Promise(resolve=>{window.calls.push(body);window.lastId=id;window.finish=resolve})
  });
  openRoom('a');
 `,resolveDir:fileURLToPath(new URL('.',import.meta.url))},
 bundle:true,write:false,jsx:'automatic',define:{LOCAL:'true'},
 plugins:[{name:'production-thread',setup(plugin){
  plugin.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},
   ()=>({contents:adapted(),loader:'tsx',resolveDir:fileURLToPath(new URL('../admission',import.meta.url))}));
 }}],
});
const css=readFileSync(new URL('../site/account.css',import.meta.url),'utf8');
for(const engine of [chromium,firefox,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:700},timezoneId:'Asia/Tokyo'});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>console.error(e.message));
  await page.route('**/*',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/thread.js')return route.fulfill({contentType:'text/javascript',body:outputFiles[0].text});
   if(path==='/account.css')return route.fulfill({contentType:'text/css',body:css});
   return route.fulfill({contentType:'text/html',body:`<!doctype html><article style="height:580px;display:flex;flex-direction:column">
    <h2>チャット</h2><div></div><div id="log"></div></article><script type="module" src="/thread.js"></script>`});
  });
  for(const direct of [true,false]){
   await page.goto('http://127.0.0.1:8915/');
   if(!direct)await page.evaluate(()=>openRoom('b',false));
   const input=page.locator('.covo-composer textarea');
   const send=page.locator('.covo-composer button[type=submit],.covo-composer button.covo-send').last();
   await input.fill('変換中');
   await input.dispatchEvent('keydown',{key:'Enter',isComposing:true});
   await input.press('Shift+Enter');
   assert.deepEqual(await page.evaluate(()=>calls),[]);
   await input.fill('先の本文');
   await send.click();
   await page.waitForFunction(()=>calls.length===1);
   await input.fill('次の下書き');
   await page.evaluate(()=>finish(false));
   await page.getByText(/送信できませんでした/).first().waitFor();
   assert.equal(await input.inputValue(),'次の下書き');
   const restore=page.getByRole('button',{name:'入力欄に戻す'});
   assert.equal(await restore.count(),1);
   assert.ok(await restore.isDisabled());
   await input.fill('');
   await restore.click();
   assert.equal(await input.inputValue(),'先の本文');
   assert.deepEqual(await page.evaluate(()=>calls),['先の本文']);
   await send.click();
   await page.waitForFunction(()=>calls.length===2);
   await page.evaluate(()=>finish(false));
   await restore.waitFor();
   await page.evaluate(()=>openRoom('other'));
   await restore.waitFor({state:'detached'});
   assert.equal(await input.inputValue(),'');
   await page.evaluate(d=>openRoom('reply',d),direct);
   const parent=page.locator('p.covo-message-body').filter({hasText:'日付確認'});
   await parent.waitFor();
   await input.fill('あ'.repeat(1901));
   await parent.click({button:'right'});
   await page.getByRole('button',{name:'返信',exact:true}).click();
   await send.click();
   assert.equal((await input.inputValue()).length,1901);
   assert.equal(await page.evaluate(()=>calls.length),2);
   await input.fill('あ'.repeat(1900));
   await send.click();
   await page.waitForFunction(()=>calls.length===3);
   assert.ok(await page.evaluate(()=>calls[2].endsWith('あ'.repeat(1900))));
   await page.evaluate(()=>finish(true));
   await parent.click({button:'right'});
   await page.getByRole('button',{name:'返信',exact:true}).click();
   await input.fill('返信中');
   await page.evaluate(d=>openRoom('reply',d,true),direct);
   await parent.waitFor({state:'hidden'});
   assert.ok(await send.isDisabled());
   await page.getByLabel('返信を取り消す').click();
   assert.equal(await input.inputValue(),'返信中');
   assert.ok(await send.isEnabled());
   await page.evaluate(d=>openRoom('late',d),direct);
   await page.waitForFunction(()=>document.querySelector('[data-timeline]')?.shadowRoot.querySelector('textarea')?.value==='');
   await input.fill('遅れて確定');
   await send.click();
   await page.waitForFunction(()=>calls.length===4);
   await page.evaluate(()=>finish(false));
   await restore.waitFor();
   await page.evaluate(d=>openRoom('late',d,false,[{
    id:lastId,seq:2,mine:true,name:'owner',body:'遅れて確定',read:[],likes:[]
   }]),direct);
   await restore.waitFor({state:'detached'});
   assert.equal(await page.getByText('遅れて確定',{exact:true}).count(),1);
   assert.equal(await page.evaluate(()=>calls.length),4);
   console.log(engine.name(),direct?'dm':'channel','composition, failed send, switch, reply limits, removed parent and late delivery passed');
  }
  await page.clock.install({time:new Date('2028-02-29T23:59:30+09:00')});
  await page.goto('http://127.0.0.1:8915/');
  await page.evaluate(()=>openRoom('calendar'));
  const divider=page.locator('.covo-day-divider span').first();
  await divider.waitFor();
  assert.equal(await divider.textContent(),'今日');
  await page.clock.fastForward(60000);
  await page.waitForTimeout(150);
  assert.equal(await divider.textContent(),'昨日');
  await page.clock.setSystemTime(new Date('2029-01-01T08:00:00+09:00'));
  await page.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await page.waitForTimeout(150);
  assert.match(await divider.textContent(),/2(?:月|\/)29/);
  console.log(engine.name(),'leap day, midnight and restore passed');
 }finally{await browser.close()}
}
