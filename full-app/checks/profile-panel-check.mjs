import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {outputFiles}=await build({bundle:true,write:false,jsx:'automatic',loader:{'.css':'empty'},
 stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';
 import {useState} from 'react';
 import {DmProfile,FullProfile} from '../profile';
 import {bindNext} from '../actions';
 const user={id:'peer',displayName:'海野',username:'umino',status:'offline',lastOnlineAt:1735689600,joinedAt:'2025年1月1日',avatarColor:'#365567',bannerColor:'#567887',bio:'自己紹介'};
 const state={currentUserId:'qa',users:{peer:user,friend:{...user,id:'friend',displayName:'共通の友人'}},friends:[{userId:'peer',type:'friend'},{userId:'friend',type:'friend'}],
  servers:[{id:'srv/team',name:'サーバーA',memberIds:['qa'],accentColor:'#246',shortName:'A'}]};
 window.actions=[];window.queries=[];
 bindNext(async(op,data)=>{window.queries.push([op,data]);return {accepted:new URL(location.href).searchParams.has('legacy')?null:1735689600,servers:['srv/team','srv/private'],friends:['friend','private']}});
 function App(){
  const [modal,setModal]=useState(null);
  const dispatch=action=>{
   window.actions.push(action);
   if(action.type==='SET_MODAL')setModal(action.modal);
   if(action.type==='INVITE_USER_TO_SERVER')action.done(true);
  };
  const container=document.querySelector('main');
  return <div className="covo-conversation" style={{display:'flex',height:'80vh',position:'relative'}}>
   <section style={{flex:1}}><button type="button" onClick={event=>event.currentTarget.dispatchEvent(new CustomEvent('covo-dm-profile',{bubbles:true,detail:event.currentTarget}))}>切り替え</button></section>
   <DmProfile user={user} state={state} dispatch={dispatch} container={container} room="dm/test"/>
   {modal&&<FullProfile key={modal.userId} user={state.users[modal.userId]} state={state} section={modal.section} dispatch={dispatch} onClose={()=>setModal(null)}/>}
  </div>;
 }
 createRoot(document.querySelector('main')).render(<App/>);
 `}
});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [320,390,834,1280]){
   const page=await browser.newPage({viewport:{width,height:800},timezoneId:'Asia/Tokyo'});
   await page.route('https://covo.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main class="covo-app-shell covo-surface dc-theme-surface" data-theme="light"></main>'}));
   await page.goto(width===390?'https://covo.test/?legacy':'https://covo.test/');
   await page.addStyleTag({content:readFileSync(new URL('../../site/shell.css',import.meta.url),'utf8')});
   await page.addScriptTag({content:outputFiles[0].text});
   const toggle=page.getByRole('button',{name:'切り替え'});
   const pane=page.getByRole('complementary',{name:'海野のプロフィール'});
   if(width<1120){assert.equal(await pane.count(),0);await toggle.click();}
   await pane.waitFor();
   const colors=new Set();
   for(const theme of ['ash','dark','onyx','light']){
    await page.locator('main').evaluate((el,theme)=>el.dataset.theme=theme,theme);
    colors.add(await pane.evaluate(el=>getComputedStyle(el).backgroundColor));
   }
   assert.equal(colors.size,4);
   assert.deepEqual(await page.evaluate(()=>window.queries),[]);
   if(width>=1120){
    const resize=pane.getByRole('separator',{name:'個チャのプロフィールの幅'});
    await page.waitForFunction(()=>Math.abs(document.querySelector('.covo-dm-profile-track').getBoundingClientRect().width-272)<.2);
    const bounds=await resize.boundingBox();
    assert.ok(await resize.evaluate(el=>{
     const area=el.getBoundingClientRect();return document.elementFromPoint(area.left+3,area.top+28)===el;
    }));
    await page.mouse.move(bounds.x+3,bounds.y+28);
    await page.mouse.down();
    await page.mouse.move(bounds.x-29,bounds.y+28,{steps:5});
    await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector('[aria-label="個チャのプロフィールの幅"]').getAttribute('aria-valuenow')==='304',null,{timeout:3000});
    await resize.press('ArrowRight');
    assert.equal(await resize.getAttribute('aria-valuenow'),'292');
    assert.equal(await page.evaluate(()=>localStorage.getItem('covo-dm-profile-width/qa')),'292');
    await toggle.click();
    await pane.waitFor({state:'hidden'});
    await toggle.click();
    await pane.waitFor();
   }
   await pane.getByRole('button',{name:'プロフィール全体を表示'}).click();
   const profile=page.getByRole('dialog',{name:'海野のプロフィール全体'});
   await profile.locator('.covo-profile-dates dd').last().waitFor();
   await page.waitForFunction(date=>document.querySelector('.covo-full-profile-meta .covo-profile-dates > div:last-child dd')?.textContent===date,width===390?'2026年12月30日':'2025年1月1日');
   const layout=await profile.evaluate(dialog=>{
    const rect=selector=>dialog.querySelector(selector).getBoundingClientRect();
    const person=rect('.covo-full-profile-summary'),details=rect('.covo-full-profile-content');
    const banner=rect('.covo-profile-banner'),avatar=rect('.covo-profile-avatar');
    return {twoColumns:details.left>=person.right&&Math.abs(details.top-person.top)<1,
     ring:parseFloat(getComputedStyle(dialog.querySelector('.covo-profile-avatar')).borderTopWidth),
     overlaps:avatar.top<banner.bottom&&avatar.bottom>banner.bottom,
     fits:dialog.getBoundingClientRect().width<=innerWidth&&dialog.scrollWidth<=dialog.clientWidth};
   });
   assert.deepEqual(layout,{twoColumns:width>720,ring:5,overlaps:true,fits:true});
   const surfaces=new Set();
   for(const theme of ['ash','dark','onyx','light']){
    await page.locator('main').evaluate((el,theme)=>el.dataset.theme=theme,theme);
    surfaces.add(await profile.locator('.covo-full-profile-person').evaluate(el=>getComputedStyle(el).backgroundColor));
   }
   assert.equal(surfaces.size,4);
   assert.notEqual(await profile.getByRole('button',{name:'メッセージ',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
   await profile.getByRole('button',{name:'共通のフレンド 1'}).click();
   await profile.getByText('フレンドになった日').waitFor();
   await profile.getByRole('button',{name:'共通の友人'}).waitFor();
   await profile.getByRole('button',{name:'共通のサーバー 1'}).click();
   await profile.getByRole('button',{name:/サーバーA/}).waitFor();
   assert.equal(await profile.getByText('srv/private').count(),0);
   assert.equal(await page.evaluate(()=>window.queries.length),1);
   await profile.getByRole('button',{name:'プロフィール',exact:true}).click();
   await profile.getByText(/^メモこの端末/).click();
   await profile.getByLabel('メモ（この端末の自分だけに表示）').fill('個人メモ');
   await profile.getByRole('button',{name:'メモを保存'}).click();
   assert.ok(await profile.getByRole('button',{name:'メモを保存'}).isDisabled());
   await profile.getByRole('button',{name:'共通のサーバー 1'}).click();
   await profile.getByRole('button',{name:/サーバーA/}).click();
   await profile.waitFor({state:'hidden'});
   assert.equal(await page.evaluate(()=>window.actions.at(-1).serverId),'srv/team');
   if(width<1120)await toggle.click();
   await pane.getByLabel('プロフィールの操作').click();
   await pane.getByRole('button',{name:'無視する'}).click();
   await pane.getByLabel('プロフィールの操作').click();
   await pane.getByRole('button',{name:'無視を解除'}).waitFor();
   await pane.getByRole('button',{name:'サーバーに招待'}).click();
   await pane.getByRole('button',{name:'サーバーA'}).click();
   assert.ok(await page.evaluate(()=>window.actions.some(action=>action.type==='INVITE_USER_TO_SERVER')));
   await page.close();
  }
  console.log(engine.name(),'profile pane, menu, full view, notes, shared server navigation and one request');
 }finally{await browser.close()}
}
