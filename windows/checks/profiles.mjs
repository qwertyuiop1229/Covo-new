import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {styles} from '../../full-app/build.mjs';

const css=await styles();
const stub={
 './actions':'export const nextAction=(kind,args,other,uid)=>window.action(uid,args)',
 '../admission/auth-bridge':'export const auth=window.auth',
 './device-directory':'export const loadDeviceDirectory=async()=>window.rows'
};
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import {attachQuietScrollbars} from './src/utils/quietScrollbars';
 window.attachQuietScrollbars=attachQuietScrollbars;
 import {createRoot} from 'react-dom/client';
 import {PairPrompt,Routes} from './full-app/pairing';
 const root=createRoot(document.querySelector('main'));
 window.render=(settings=false)=>root.render(settings?<Routes uid="alex"/>:<PairPrompt uid="alex"/>);
 window.render();
`},jsx:'automatic',bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/.*/},a=>stub[a.path]?{path:a.path,namespace:'stub'}:undefined);
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stub[a.path]}));
}}]});
for(const channel of ['chrome','msedge']){
 const browser=await chromium.launch({channel});
 try{
  const page=await browser.newPage({viewport:{width:390,height:700}});
  page.setDefaultTimeout(5000);
  await page.route('https://local.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body class="covo-app-shell" data-theme="light"><main></main></body>'}));
  await page.goto('https://local.test/');
  await page.addStyleTag({content:css});
  await page.evaluate(()=>{
   window.auth={currentUser:{uid:'alex'}};
   window.__COVO_DESKTOP__={version:1};
   window.rows=Array.from({length:6},(_,i)=>({id:'dev'+i,label:i?'スマホ '+i:'Windows Beta',current:!i}));
   window.action=async(uid,data)=>{
    if(uid!=='alex')throw Error();
    if(data.op==='saveRoutes')window.saved={...data,version:1};
    return {device:'dev0',web:['dev1'],route:window.saved};
   };
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.getByText('スキップ').click();
  assert.equal(await page.evaluate(()=>window.saved),undefined);
  await page.evaluate(()=>window.render(true));
  const prefer=page.getByRole('switch',{name:/この Windows/});
  await prefer.check();
  await page.waitForTimeout(350);
  for(const theme of ['onyx','light','midnight','ash','dark']){
   await page.evaluate(theme=>document.body.dataset.theme=theme,theme);
   for(const checked of [false,true]){
    await prefer.setChecked(checked);
    const state=await prefer.evaluate(node=>{
     const style=getComputedStyle(node),rect=node.getBoundingClientRect();
     return {width:rect.width,height:rect.height,image:style.backgroundImage,thumb:getComputedStyle(node,'::before').content};
    });
    assert.deepEqual([state.width,state.height,state.thumb],[40,24,'none']);
    assert.ok(state.image.includes('circle at '+(checked?28:12)+'px 50%'),state.image);
    assert.ok(state.image.includes('rgb(255, 255, 255) 7.5px'),state.image);
   }
  }
  const pauses=page.getByRole('switch',{name:/優先する PC が/});
  assert.equal(await pauses.count(),5);
  await pauses.first().uncheck();
  await page.getByRole('switch',{name:'通知を受け取る'}).last().uncheck();
  await page.getByText('通知設定を保存',{exact:true}).click();
  await page.getByText('通知設定を保存しました').waitFor();
  const saved=await page.evaluate(()=>window.saved);
  assert.equal(saved.lead,'dev0');
  assert.equal(saved.devices[1].pause,false);
  assert.equal(saved.devices[5].enabled,false);
  await page.getByText('再取得').click();
  await prefer.waitFor();
  assert.equal(await prefer.isChecked(),true);
  assert.equal(await pauses.first().isChecked(),false);
  assert.equal(await page.evaluate(()=>document.body.scrollWidth>innerWidth),false);
  await page.evaluate(()=>window.render(false));
  await prefer.waitFor({state:'detached'});
  assert.equal(await page.locator('dialog[open]').count(),0);
  for(const theme of ['light','ash','dark','onyx']){
   await page.evaluate(theme=>{
    document.body.dataset.theme=theme;
    document.querySelector('aside')?.remove();
    const pane=document.createElement('aside');
    pane.className='covo-thread-surface';pane.dataset.theme=theme;
    pane.innerHTML='<div class="covo-thread-quote"><button class="covo-reply-reference covo-secure-reply">返信</button></div><button><img alt="画像" width="50" height="50"></button>';
    document.body.append(pane);
   },theme);
   const reply=page.locator('.covo-reply-reference');
   const line=()=>reply.evaluate(el=>getComputedStyle(el,'::before').borderTopColor);
   await page.mouse.move(300,400);
   const normal=await line();
   await reply.hover();
   assert.notEqual(await line(),normal);
   for(const target of [reply,page.locator('img')])assert.equal(await target.evaluate(el=>getComputedStyle(el).cursor),'pointer');
  }
  await page.setViewportSize({width:1200,height:780});
  for(const theme of ['light','ash','dark','onyx']){
   const diff=await page.evaluate(theme=>{
    document.body.dataset.theme=theme;
    const wrap=document.createElement('div');
    wrap.style.display='flex';
    wrap.innerHTML='<aside class="border-t"><div class="covo-server-title h-[calc(3rem-1px)] border-b"></div></aside><div data-theme="'+theme+'" class="covo-thread-surface"><header class="covo-chat-header covo-channel-head h-12"></header></div>';
    document.body.append(wrap);
    const [left,right]=wrap.querySelectorAll('.covo-server-title,header');
    const value=left.getBoundingClientRect().bottom-right.getBoundingClientRect().bottom;
    wrap.remove();return value;
   },theme);
   assert.equal(diff,0);
  }
  await page.evaluate(async()=>{
   window.attachQuietScrollbars(document);
   const node=document.createElement('div');
   node.id='restored';node.className='covo-history';node.style.cssText='height:100px;overflow:auto';
   node.innerHTML='<div style="height:800px"></div>';document.body.append(node);
   for(const value of [150,480]){
    node.scrollTop=value;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    if(node.hasAttribute('data-scrollbar-active'))throw Error('restore flashed');
   }
   node.dispatchEvent(new WheelEvent('wheel'));node.scrollTop=520;
  });
  await page.locator('#restored[data-scrollbar-active]').waitFor({state:'attached'});
  console.log(channel,'6 devices, priority exceptions, skip, save, restore, 4 reply hover themes passed');
 }finally{await browser.close()}
}
