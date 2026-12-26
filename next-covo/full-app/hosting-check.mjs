import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const read=f=>readFileSync(new URL('../'+f,import.meta.url));
const headers=Object.fromEntries(JSON.parse(read('firebase.json')).hosting.headers[0].headers.map(({key,value})=>[key,value]));
const origin='https://covo-talk.web.app';
const browser=await chromium.launch();
try{
 for(const width of [320,390,1280,2560]){
  const page=await browser.newPage({viewport:{width,height:width===320?568:800}});
  const errors=[],external=new Set(),scripts=new Set(),paths=new Set(),workers=[];
  page.on('request',request=>{
   const path=new URL(request.url()).pathname;
   paths.add(path);
   if(request.resourceType()==='script')scripts.add(path);
  });
  page.context().on('serviceworker',worker=>workers.push(worker.url()));
  page.on('pageerror',e=>errors.push(e.message.slice(0,95)));
  let failConfiguration=false;
  let startModule;
  const startModuleGate=new Promise(resolve=>{startModule=resolve});
  await page.route('**/*',async r=>{
   const url=new URL(r.request().url());
   if(url.origin!==origin){external.add(url.hostname);return r.abort()}
   if(url.pathname==='/__/firebase/init.json'&&failConfiguration)return r.fulfill({status:503,body:''});
   if(url.pathname==='/__/firebase/init.json')return r.fulfill({json:{projectId:'covo-talk',apiKey:'test-only',authDomain:'covo-talk.firebaseapp.com'}});
   if(url.pathname==='/start.js')await startModuleGate;
   const file=url.pathname.slice(1)||'index.html';
   if(!/^[\w.-]+$/.test(file))return r.abort();
   return r.fulfill({headers,contentType:({'js':'text/javascript','css':'text/css','html':'text/html; charset=utf-8','png':'image/png'})[file.split('.').at(-1)],body:read('site/'+file)});
  });
  await page.goto(origin,{waitUntil:'commit'});
  try{
   await page.getByRole('status',{name:'Covoを開いています'}).waitFor();
   assert.ok(!await page.locator('main').isVisible());
  }finally{startModule()}

  try{await page.getByRole('button',{name:'アカウントを作成する'}).waitFor({timeout:6000})}
  finally{console.log('release login',width,errors,[...external])}
  assert.ok(!await page.locator('[data-covo-splash]').isVisible());
  assert.deepEqual(errors,[]);
  assert.ok(!external.has('covo-next-chat.astro-fray-server.workers.dev'));
  assert.ok(paths.has('/login.css'));
  for(const path of ['/account.css','/shell.css','/next-push.js','/workspace.js','/operator.js'])assert.ok(!paths.has(path),path);
  assert.deepEqual(workers,[]);
  for(const file of scripts)if(file.endsWith('.js'))assert.doesNotMatch(read('site'+file).toString(),/選んだスタンプを送信|復号エラーの詳細/);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const google=page.getByRole("button",{name:"Googleで続ける",exact:true});
  await page.getByRole("button",{name:"ログイン",exact:true}).click();
  const error=page.locator(".covo-auth-error");await error.waitFor();
  await error.evaluate(e=>e.getAnimations().forEach(a=>a.finish()));
  const a=await error.boundingBox(),g=await google.boundingBox();
  assert.ok(a.y+a.height<=g.y+.5,"login error overlaps Google at "+width);
  const columns=await page.locator(".covo-auth-columns").evaluate(e=>getComputedStyle(e).gridTemplateColumns.split(" ").length);
  assert.equal(columns,width>=720?2:1);
  const emailColumn=await page.locator('.covo-auth-fields').boundingBox();
  const googleColumn=await page.locator('.covo-auth-provider').boundingBox();
  assert.ok(g.height>=44&&g.x>=googleColumn.x&&g.x+g.width<=googleColumn.x+googleColumn.width+.5);
  if(width>=720)assert.ok(emailColumn.x+emailColumn.width<googleColumn.x);
  else assert.ok(emailColumn.y+emailColumn.height<googleColumn.y);
  if(width===390){
   const recovery=page.getByRole('button',{name:'ログインできない場合'});
   await recovery.click();
   await page.getByRole('button',{name:'パスワード再設定メールを送る'}).waitFor();
   await page.getByRole('button',{name:'アカウントを作成する'}).click();
   await page.getByRole('heading',{name:'Covoアカウントを作成'}).waitFor();
   assert.equal(await recovery.count(),0);
   await page.getByRole('button',{name:'すでにアカウントをお持ちの方'}).click();
   assert.equal(await recovery.getAttribute('aria-expanded'),'false');
   failConfiguration=true;
   await page.reload();
   await page.getByRole('heading',{name:'接続できませんでした',exact:true}).waitFor();
   assert.ok(!await page.locator('[data-covo-splash]').isVisible());
   failConfiguration=false;
   await page.getByRole('button',{name:'もう一度読み込む',exact:true}).click();
   await page.getByRole('button',{name:'Googleで続ける',exact:true}).waitFor();
  }
  await page.close();
 }
 const demo=await browser.newPage({viewport:{width:320,height:568}});
 const demoRequests=[];
 await demo.route('**/*',route=>{
  const url=new URL(route.request().url());
  demoRequests.push(url.pathname);
  if(url.origin!==origin||!/^\/(?:test-ui\.(?:html|css|js)|pwa-192x192\.png)$/.test(url.pathname))return route.abort();
  const extension=url.pathname.split('.').at(-1);
  const type={html:'text/html; charset=utf-8',css:'text/css',js:'text/javascript',png:'image/png'}[extension];
  return route.fulfill({headers,contentType:type,body:read('site'+url.pathname)});
 });
 await demo.goto(origin+'/test-ui.html');
 await demo.getByLabel('テーマ').selectOption('light');
 await demo.getByLabel('表示',{exact:true}).selectOption('bubbles');
 assert.equal(await demo.locator('html').getAttribute('data-theme'),'light');
 assert.equal(await demo.getByRole('log').getAttribute('data-layout'),'bubbles');
 await demo.getByLabel('メッセージを入力',{exact:true}).fill('テスト専用');
 const countBefore=demoRequests.length;
 await demo.getByRole('button',{name:'テスト送信'}).click();
 await demo.getByRole('log').getByText('テスト専用',{exact:true}).waitFor();
 assert.equal(demoRequests.length,countBefore);
 assert.ok(await demo.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await demo.close();
 const appearance=await browser.newPage({viewport:{width:320,height:568}});
 await appearance.setContent('<div id="host"></div>');
 const preview=await appearance.evaluate(css=>{
  const host=document.getElementById('host');
  const root=host.attachShadow({mode:'open'});
  const style=document.createElement('style');
  style.textContent=css;
  const panel=document.createElement('div');
  panel.className='covo-settings-chat-preview rounded-xl border p-4';
  panel.style.borderColor='var(--dc-border-strong)';
  panel.style.backgroundColor='var(--dc-bg-canvas)';
  panel.innerHTML='<div></div><div class="covo-settings-preview-own" style="display:flex"><span></span><div><p class="covo-settings-preview-body">Sample</p></div></div>';
  const slider=document.createElement('input');
  slider.type='range';slider.min='12';slider.max='20';slider.value='16';
  slider.className='covo-settings-range';slider.style.setProperty('--covo-range-progress','50%');
  const toast=document.createElement('aside');
  toast.className='covo-safe-toast covo-notice-stack';
  toast.innerHTML='<div class="covo-notice-scroll"><article class="covo-notice-card"><p class="covo-notice-main">Notice</p><span class="covo-notice-meter"></span></article></div>';
  const card=toast.querySelector('article');
  const meter=toast.querySelector('.covo-notice-meter');
  root.append(style,panel,slider,toast);
  const track=['light','onyx','dark','ash'].map(theme=>{
   host.dataset.theme=theme;
   return getComputedStyle(slider).getPropertyValue('--range-fill').trim();
  });
  const row=panel.lastElementChild;
  const colors=['ash','dark','light','onyx'].map(theme=>{
   host.dataset.theme=theme;
   const style=getComputedStyle(panel);
   return {background:style.backgroundColor,style:style.borderTopStyle,width:style.borderTopWidth,color:style.borderTopColor};
  });
  const notices=['ash','dark','light','onyx'].map(theme=>{
   host.dataset.theme=theme;
   const cardStyle=getComputedStyle(card),meterStyle=getComputedStyle(meter);
   const bounds=toast.getBoundingClientRect();
   return {background:cardStyle.backgroundColor,meter:meterStyle.backgroundColor,duration:meterStyle.animationDuration,fits:bounds.left>=0&&bounds.right<=innerWidth&&bounds.bottom<=innerHeight};
  });
  const divider=document.createElement('div');divider.className='border-t border-[var(--dc-border-subtle)]';
  root.append(divider);
  const line=getComputedStyle(divider);
  const dividerBorder=[line.borderTopWidth,line.borderTopStyle];
  const density=['default','compact','spacious'].map(value=>{
   host.dataset.density=value;
   return getComputedStyle(panel).getPropertyValue('--dc-channel-h').trim();
  });
  const normal=getComputedStyle(row).flexDirection;
  panel.dataset.layout='bubbles';
  const bubbles=getComputedStyle(row).flexDirection;
  const radius=getComputedStyle(row.querySelector('p')).borderTopLeftRadius;
  row.style.transitionDuration='1s';
  host.dataset.reduceMotion='true';
  return {colors,notices,dividerBorder,track,density,normal,bubbles,radius,motion:getComputedStyle(row).transitionDuration};
 },read('site/shell.css').toString());
 assert.equal(new Set(preview.colors.map(x=>x.background)).size,4);
 assert.ok(preview.colors.every(x=>x.style==="solid"&&x.width==="1px"&&!x.color.endsWith(", 0)")));
 assert.equal(new Set(preview.notices.map(x=>x.background)).size,4);
 assert.ok(preview.notices.every(x=>x.fits&&x.duration==='7s'&&x.meter!=='rgba(0, 0, 0, 0)'));
 assert.deepEqual(preview.dividerBorder,["1px","solid"]);
 assert.ok(preview.track.every(color=>color));
 assert.deepEqual(preview.density.slice(1),['28px','36px']);
 const slider=appearance.getByRole('slider');
 await slider.press('ArrowRight');
 assert.equal(await slider.inputValue(),'17');
 assert.equal(preview.normal,'row');
 assert.equal(preview.bubbles,'row-reverse');
 assert.equal(preview.radius,'18px');
 assert.ok(parseFloat(preview.motion)<.01);
 await appearance.close();
 console.log('four theme colors, notification card layout and meter, slider keyboard input, bubble preview and reduced motion passed');
}finally{await browser.close()}
