import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {outputFiles}=await build({bundle:true,write:false,jsx:'automatic',define:{__COVO_AUTH__:JSON.stringify({apiKey:'fixture',projectId:'demo-covo-profile'}),'import.meta.env':'{}','import.meta.glob':'window.fixtureGlob'},loader:{'.css':'empty'},
 plugins:[{name:'disable-fixture-auth-popup',setup(builder){
  builder.onLoad({filter:/authClient\.ts$/},({path})=>({loader:'ts',resolveDir:dirname(path),
   contents:readFileSync(path,'utf8').replace('getAuth,','initializeAuth,').replace('getAuth(initializeApp(__COVO_AUTH__))','initializeAuth(initializeApp(__COVO_AUTH__),{})')}));
 }}],
 stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {createRoot} from 'react-dom/client';
 import {useState} from 'react';
 import {DmProfile,FullProfile,ProfileMenu} from '../profile';
 import {SecureMessageSearch} from '../../admission/SecureMessageSearch';
 import {createPortal} from 'react-dom';
 import {UserProfilePopout} from '../../src/components/ModalsAndPopovers';
 import {bindNext} from '../actions';
 const photo=${JSON.stringify('data:image/png;base64,'+readFileSync(new URL('../../public/favicon-48x48.png',import.meta.url)).toString('base64'))};
 const user={avatarUrl:photo,bannerUrl:photo,id:'peer',displayName:'海野',username:'umino',status:'offline',lastOnlineAt:1735689600,joinedAt:'2025年1月1日',avatarColor:'#365567',bannerColor:'#567887',bio:'自己紹介'};
 const state={currentUserId:'qa',users:{peer:user,friend:{...user,id:'friend',displayName:'共通の友人',avatarUrl:undefined,bannerUrl:undefined}},friends:[{userId:'peer',type:'friend'},{userId:'friend',type:'friend'}],
  activeNav:'dm',servers:[{id:'srv/team',name:'サーバーA',iconUrl:photo,memberIds:['qa'],accentColor:'#246',shortName:'A'}]};
 window.actions=[];window.queries=[];
 const mode=new URL(location.href).searchParams.get('related');
 let stored={body:'',revision:0};
 bindNext(async(op,data)=>{
  window.queries.push([op,data]);
  if(op==='profileNote'){
   if(data.body!==undefined){
    if(data.revision!==stored.revision)return {error:'changed'};
    stored={body:data.body,revision:stored.revision+1};
   }
   return stored;
  }
  return {accepted:new URL(location.href).searchParams.has('legacy')?null:1735689600,servers:mode?[]:['srv/team','srv/private'],friends:mode==='none'?[]:['friend','private']};},'qa');
 let setDock;
 window.addEventListener('covo-dm-profile-state',event=>setDock?.(event.detail.dock));
 function App(){
  const [dock,updateDock]=useState(null);
  setDock=updateDock;
  const [modal,setModal]=useState(null);
  const [popout,setPopout]=useState(null);
  const dispatch=action=>{
   window.actions.push(action);
   if(action.type==='SET_MODAL')setModal(action.modal);
   if(action.type==='INVITE_USER_TO_SERVER')action.done(true);
  };
  const container=document.querySelector('main');
  return <div className="covo-conversation" style={{display:'flex',height:'80vh',position:'relative'}}>
   <section style={{flex:1}}><button type="button" onClick={event=>event.currentTarget.dispatchEvent(new CustomEvent('covo-dm-profile',{bubbles:true,detail:event.currentTarget}))}>切り替え</button><button type="button" onClick={event=>setPopout(event.currentTarget.getBoundingClientRect())}>簡易プロフィールを開く</button></section>
   {popout&&<UserProfilePopout ProfileMenu={ProfileMenu} userId="peer" rect={popout} state={state} dispatch={dispatch} onClose={()=>setPopout(null)}/>}
   <DmProfile user={user} state={state} dispatch={dispatch} container={container} room="dm/test"/>
   {dock&&createPortal(<SecureMessageSearch docked messages={[{id:'1',text:'履歴のテスト'}]} author={()=>user.displayName} authorProfile={()=>user} jump={id=>{window.jump=id}}/>,dock)}
   {modal&&<FullProfile key={modal.userId} user={state.users[modal.userId]} state={state} section={modal.section} dispatch={dispatch} onClose={()=>setModal(null)}/>}
  </div>;
 }
 createRoot(document.querySelector('main')).render(<App/>);
 `}
});
async function checkProfilePhoto(page,profile,kind,{wheel=false,touch=false,reduced=false,backdrop=false}={}){
 const label='海野の'+kind;
 const button=profile.getByRole('button',{name:label+'を拡大',exact:true});
 if(reduced)await page.locator('main').evaluate(el=>el.dataset.reduceMotion='true');
 await button.locator('img').evaluate(image=>image.decode());
 const source=await button.locator('img').getAttribute('src');
 if(touch)await button.tap();
 else await button.click();
 const viewer=page.getByRole('dialog',{name:label,exact:true});
 await viewer.waitFor();
 const photo=viewer.getByRole('img',{name:label,exact:true});
 await photo.evaluate(image=>image.decode());
 assert.equal(await photo.getAttribute('src'),source);
 assert.equal(await viewer.getByRole('link',{name:'表示中の画像を保存'}).count(),1);
 if(touch){
  await viewer.locator('.covo-image-zoom').evaluate(el=>Promise.allSettled(el.getAnimations().map(animation=>animation.finished)));
  const rect=await photo.boundingBox();
  await page.touchscreen.tap(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.touchscreen.tap(rect.x+rect.width/2,rect.y+rect.height/2);
  await viewer.locator('[data-zoomed]').waitFor();
 }
 if(wheel){
  await photo.hover();
  await page.mouse.wheel(0,-135);
  await viewer.locator('[data-zoomed]').waitFor();
  await viewer.getByRole('button',{name:'拡大率をリセット'}).click();
  await viewer.locator('[data-zoomed]').waitFor({state:'hidden'});
 }
 if(backdrop)await viewer.locator('.covo-image-zoom').click({position:{x:1,y:1}});
 else await page.keyboard.press('Escape');
 await viewer.waitFor({state:'hidden'});
 assert.ok(await profile.isVisible());
 await page.waitForFunction(name=>document.activeElement?.getAttribute('aria-label')===name,label+'を拡大');
 if(reduced)await page.locator('main').evaluate(el=>delete el.dataset.reduceMotion);
}
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [320,390,834,1280]){
   const page=await browser.newPage({viewport:{width,height:800},timezoneId:'Asia/Tokyo',hasTouch:width===390});
   page.on('pageerror',error=>console.log(error));
   page.setDefaultTimeout(4500);
   await page.route('https://covo.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main class="covo-app-shell covo-surface dc-theme-surface" data-theme="light"></main>'}));
   await page.goto(width===390?'https://covo.test/?legacy':'https://covo.test/');
   await page.addStyleTag({content:readFileSync(new URL('../../site/shell.css',import.meta.url),'utf8')});
   await page.evaluate(()=>{window.fixtureGlob=()=>({});});
   if(width===390)await page.evaluate(()=>localStorage.setItem('covo-profile/'+JSON.stringify(['qa','peer','note']),'古いメモ'));
   await page.addScriptTag({content:outputFiles[0].text});
   const requests=[];
   page.on('request',request=>{if(/^https?:/.test(request.url()))requests.push(request.url());});
   const toggle=page.getByRole('button',{name:'切り替え'});
   const pane=page.getByRole('complementary',{name:'海野のプロフィール'});
   if(width<1120){assert.equal(await pane.count(),0);await toggle.click();}
   await pane.waitFor();
   await checkProfilePhoto(page,pane,'アイコン',{wheel:width===1280,touch:width===390});
   await checkProfilePhoto(page,pane,'背景画像');
   const card=pane.locator('.covo-dm-profile-card');
   assert.ok(await card.evaluate(el=>{
    const bounds=el.getBoundingClientRect(), pane=el.parentElement.getBoundingClientRect();
    const banner=el.querySelector('.covo-profile-banner').getBoundingClientRect();
    const avatar=el.querySelector('.covo-profile-avatar').getBoundingClientRect();
    const footer=el.querySelector('footer').getBoundingClientRect();
    return bounds.left>=pane.left&&bounds.right<pane.right&&bounds.bottom<=pane.bottom&&
      Math.abs((avatar.top+avatar.bottom)/2-banner.bottom)<2&&Math.abs(footer.bottom-bounds.bottom)<2;
   }));
   const colors=new Set();
   for(const theme of ['ash','dark','onyx','light']){
    await page.locator('main').evaluate((el,theme)=>el.dataset.theme=theme,theme);
    colors.add(await card.evaluate(el=>getComputedStyle(el).backgroundColor));
   }
   assert.equal(colors.size,4);
   await pane.getByRole('button',{name:'共通のサーバーが1つあります'}).locator('img').waitFor();
   assert.deepEqual(await page.evaluate(()=>window.queries.map(([op])=>op)),['profileDetails']);
   if(width>=1120){
    const search=page.getByRole('textbox',{name:'メッセージ本文を検索'});
    const searchBox=await search.boundingBox(),cardBox=await card.boundingBox();
    assert.ok(searchBox.x>=cardBox.x&&searchBox.y+searchBox.height<cardBox.y);
    await search.fill('履歴のテスト');
    const hit=page.getByRole('button',{name:/海野.*履歴のテスト/});
    await hit.locator('img').waitFor();
    assert.equal(await hit.getByText('umino',{exact:true}).count(),0);
    await hit.click();
    assert.equal(await page.evaluate(()=>window.jump),'1');
    await search.focus();
    await search.press('Escape');
    assert.equal(await page.getByRole('region',{name:'メッセージ検索'}).count(),0);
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
   await checkProfilePhoto(page,profile,'アイコン',{reduced:true});
   await checkProfilePhoto(page,profile,'背景画像');
   await profile.evaluate(dialog=>Promise.allSettled(dialog.getAnimations().map(animation=>animation.finished)));
   const layout=await profile.evaluate(dialog=>{
    const rect=selector=>dialog.querySelector(selector).getBoundingClientRect();
    const person=rect('.covo-full-profile-summary'),details=rect('.covo-full-profile-content');
    const banner=rect('.covo-profile-banner'),avatar=rect('.covo-profile-avatar');
    return {twoColumns:details.left>=person.right&&Math.abs(details.top-person.top)<=1.1,
     ring:parseFloat(getComputedStyle(dialog.querySelector('.covo-profile-avatar')).borderTopWidth),
     overlaps:avatar.top<banner.bottom&&avatar.bottom>banner.bottom,
     fits:dialog.getBoundingClientRect().width<=innerWidth&&dialog.scrollWidth<=dialog.clientWidth,
     bottomGap:(visualViewport?.height??innerHeight)-dialog.getBoundingClientRect().bottom};
   });
   const {bottomGap,...geometry}=layout;
   assert.deepEqual(geometry,{twoColumns:width>720,ring:5,overlaps:true,fits:true});
   assert.equal(Math.abs(bottomGap)<2,width<=720,engine.name()+' width '+width+' bottom gap '+bottomGap);
   const surfaces=new Set();
   for(const theme of ['ash','dark','onyx','light']){
    await page.locator('main').evaluate((el,theme)=>el.dataset.theme=theme,theme);
    surfaces.add(await profile.locator('.covo-full-profile-person').evaluate(el=>getComputedStyle(el).backgroundColor));
   }
   assert.equal(surfaces.size,4);
   assert.notEqual(await profile.getByRole('button',{name:'メッセージ',exact:true}).evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
   if(width<=720){
    await profile.getByRole('button',{name:'1件の共通サーバー'}).click();
    await profile.getByRole('button',{name:/サーバーA/}).waitFor();
   }
   await profile.getByRole('button',{name:'共通のフレンド 1'}).click();
   if(width>720)await profile.getByText('フレンドになった日').waitFor();
   await profile.getByRole('button',{name:'共通の友人'}).waitFor();
   await profile.getByRole('button',{name:'共通のサーバー 1'}).click();
   await profile.getByRole('button',{name:/サーバーA/}).waitFor();
   assert.equal(await profile.getByText('srv/private').count(),0);
   assert.equal(await page.evaluate(()=>window.queries.length),1);
   await profile.getByRole('button',{name:'プロフィール',exact:true}).click();
   await profile.getByText(/^メモ自分だけ/).click();
   const memo=profile.getByLabel('メモ（自分だけに表示）');
   if(width===390){
    await profile.getByText(/保存するとアカウントに引き継がれます/).waitFor();
    assert.equal(await memo.inputValue(),'古いメモ');
   }
   await memo.fill('個人メモ');
   await profile.getByRole('button',{name:'メモを保存'}).click();
   await profile.getByText('メモを保存しました。').waitFor();
   assert.ok(await profile.getByRole('button',{name:'メモを保存'}).isDisabled());
   assert.deepEqual(await page.evaluate(()=>window.queries.map(([op])=>op)),['profileDetails','profileNote','profileNote']);
   if(width===390)assert.equal(await page.evaluate(()=>localStorage.getItem('covo-profile/'+JSON.stringify(['qa','peer','note']))),null);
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
   if(width===1280){
    await page.getByRole('button',{name:'簡易プロフィールを開く'}).click();
    const popout=page.getByRole('dialog',{name:'海野のプロフィール',exact:true});
    const tools=await popout.locator('.covo-popout-profile-tools .covo-icon').evaluateAll(nodes=>nodes.map(node=>{
     const {offsetWidth:width,offsetHeight:height}=node;const top=node.getBoundingClientRect().top;
     const {backgroundColor,borderRadius}=getComputedStyle(node);
     return {width,height,top,backgroundColor,borderRadius};
    }));
    assert.equal(tools.length,2);
    assert.deepEqual(tools[0],tools[1]);
    assert.notEqual(tools[0].backgroundColor,'rgba(0, 0, 0, 0)');
    await checkProfilePhoto(page,popout,'アイコン');
    await checkProfilePhoto(page,popout,'背景画像',{backdrop:true});
    await popout.getByLabel('ダイレクトメッセージを開く').click();
    assert.ok(await page.evaluate(()=>window.actions.some(action=>action.type==='OPEN_DM_WITH_USER'&&action.userId==='peer')));
   }
   if(width===390&&engine===chromium){
    await pane.getByRole('button',{name:'プロフィール全体を表示'}).click();
    const sheet=page.getByRole('dialog',{name:'海野のプロフィール全体'});
    const header=sheet.getByRole('heading',{name:'プロフィール',exact:true});
    await header.waitFor();
    await sheet.evaluate(el=>Promise.allSettled(el.getAnimations().map(animation=>animation.finished)));
    const bar=await header.boundingBox();
    const x=bar.x+4,y=bar.y+bar.height/2;
    const touch=await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y+85}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await sheet.waitFor({state:'hidden'});
    await touch.detach();
   }
   assert.deepEqual(requests,[]);
   await page.close();
  }
  for(const related of ['friends','none']){
   const page=await browser.newPage({viewport:{width:1280,height:800}});
   await page.route('https://covo.test/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main class="covo-app-shell covo-surface dc-theme-surface" data-theme="light"></main>'}));
   await page.goto('https://covo.test/?related='+related);
   await page.addStyleTag({content:readFileSync(new URL('../../site/shell.css',import.meta.url),'utf8')});
   await page.evaluate(()=>{window.fixtureGlob=()=>({});});
   await page.addScriptTag({content:outputFiles[0].text});
   const pane=page.getByRole('complementary');
   await pane.waitFor();
   await page.waitForFunction(()=>window.queries.length===1);
   if(related==='friends'){
    await pane.getByRole('button',{name:'共通のフレンドが1人います'}).click();
    await page.getByRole('dialog').getByRole('button',{name:'共通の友人'}).waitFor();
   }else{
    await pane.getByRole('button',{name:'プロフィール全体を表示'}).click();
    await page.getByRole('dialog').getByRole('button',{name:'共通のフレンド 0'}).waitFor();
    assert.equal(await pane.locator('.covo-profile-related').count(),0);
   }
   assert.equal(await page.evaluate(()=>window.queries.length),1);
   await page.close();
  }
  console.log(engine.name(),'profile photo, touch and wheel zoom, profile navigation, shared details request and no additional HTTP in the fixture');
 }finally{await browser.close()}
}
