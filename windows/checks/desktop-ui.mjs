import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {styles} from '../../full-app/build.mjs';

const css=await styles();
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {ChatDraftRooms} from './src/components/ChatDraftRooms';
import {DiscoverView} from './src/components/DiscoverNitroShop';
import {DesktopShortcut} from './src/components/DesktopBar';
import {AppNotifications} from './src/components/AppNotifications';
import {TitleBar} from './src/components/TitleBar';
import {ChatTimeline} from './admission/ChatTimeline';
import {activeTabId} from './src/utils/desktopSession';
const lines=Array.from({length:50},(_,i)=>({id:'msg'+i,seq:i+1}));
function Conversation(){
  const scroll=React.useRef(null),handle=React.useRef(null);
  const [tab,select]=React.useState(activeTabId);
  React.useEffect(()=>{
    const sync=()=>select(activeTabId());
    window.addEventListener('covo-timeline-switch',sync);
    return ()=>window.removeEventListener('covo-timeline-switch',sync);
  },[]);
  React.useLayoutEffect(()=>{window.timeline=handle},[]);
  return <div data-bubbles="" id="viewport" className="covo-history" ref={scroll} style={{height:240,overflow:'auto'}}>
    <ChatTimeline key={tab} scroll={scroll} handle={handle} prefix="test" roomKey="test" lines={lines}
      own={()=>true} render={m=><article className="covo-message" style={{height:48}}><div className="covo-receipted-content"><span data-id={m.id}>{m.id}</span></div></article>}/>
  </div>;
}
import {desktopDelivery,desktopRouting,noticeLedger,noticeTag} from './chat-lab/desktop-notices.mjs';
window.noticeTools={desktopDelivery,desktopRouting,noticeLedger,noticeTag};
function App({uid}){
  const [room,setRoom]=React.useState('home');
  const [messages,setMessages]=React.useState([]);
  const state={servers:[{id:'s',name:'放課後',channels:[{id:'c',name:'連絡'},{id:'a',name:'一般',mentionCount:2},{id:'b',name:'部室'}]}],
    currentUserId:uid,messages:{},serverInvites:[{ticket:'invitation',title:'部活',sender:'ユキ'}],friends:[],dmThreads:[{id:'dm',userId:'peer',unreadCount:0}],users:{peer:{id:'peer',displayName:'yuki'}},
    activeNav:room==='home'||room==='dm'?'dm':room==='discover'?'discover':'server',
    activeServerId:'s',activeChannelId:room,dmSubView:room==='dm'?{threadId:'dm'}:'friends',appSettings:{unreadBadge:true}};
  function go(a){
    if(a.type==="SHOW_TOAST")return;
    setRoom(a.type==='OPEN_DM_WITH_USER'?'dm':a.type==='SELECT_DISCOVER'?'discover':
      a.type==='SELECT_SERVER'?'a':a.channelId||'home');
  }
  return <><ChatDraftRooms.Provider value={new Set()}><TitleBar state={state} dispatch={go}/></ChatDraftRooms.Provider><output data-uid={uid}>{room}</output><DesktopShortcut dispatch={a=>{if(a.type==='SHOW_TOAST')setMessages([a.message])}}/><AppNotifications account={uid} systemMessages={messages} clearSystemMessages={()=>setMessages([])}/>{room==="discover"&&<DiscoverView state={state} dispatch={go}/>}{room==="dm"&&<Conversation/>}</>;
}
const root=createRoot(document.querySelector('main'));
window.mountAccount=uid=>root.render(<App key={uid} uid={uid}/>);
window.mountAccount('test');
`},plugins:[{name:'local-invite',setup(b){
  b.onResolve({filter:/services\/covoService$/},()=>({path:'invite',namespace:'stub'}));
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const joinServerViaInvite=()=>{throw Error("unexpected invite")}' }));
}}],bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'}});
const browser=await chromium.launch();
try{
  for(const [width,scale,desktop] of [[800,1.5,true],[1440,1,true],[1280,1,false]]){
    const page=await browser.newPage({viewport:{width,height:600},deviceScaleFactor:scale});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(3500);
    await page.route('https://ui.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ja"><body><main></main></body></html>'}));
    await page.goto('https://ui.test/');
    await page.addStyleTag({content:css});
    if(desktop)await page.evaluate(()=>{
      window.commands=[];
      window.__COVO_DESKTOP__={version:1,window:async cmd=>window.commands.push(cmd)};
    });
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const button=name=>page.getByRole('button',{name,exact:true});
    await button('受信ボックス').waitFor();
    assert.equal(await button('最小化').count(),Number(desktop));
    assert.equal(await button('デスクトップにショートカットを作成').count(),0);
    assert.equal(await button('このタブを再読み込み').count(),Number(desktop));
    if(desktop){
      for (const y of [0, 1, 18, 36]) {
        await page.mouse.move(width-1,y);
        assert.ok(await button('ウィンドウを閉じる').evaluate(el=>el.matches(':hover')));
        await page.mouse.click(width-1,y);
        assert.equal(await page.evaluate(()=>window.commands.pop()),'close');
      }
      await page.evaluate(()=>{window.reloads=[];window.addEventListener('covo-tab-refresh',e=>window.reloads.push(e.detail.key))});
      await page.emulateMedia({reducedMotion:'reduce'});
      await button('このタブを再読み込み').click();
      assert.equal(await button('このタブを再読み込み').locator('svg').evaluate(el=>getComputedStyle(el).animationName),'none');
      await page.emulateMedia({reducedMotion:'no-preference'});
      assert.deepEqual(await page.evaluate(()=>window.reloads),['home']);
      assert.equal(await page.evaluate(()=>{
        window.addEventListener('covo-console-mount',event=>{event.detail.textContent='console fixture'});
        return window.dispatchEvent(new Event('covo-console-tab',{cancelable:true}));
      }),false);
      const consoleTab=page.getByRole('tab',{name:'運営コンソール'});
      await page.getByText('console fixture').waitFor();
      const homeTab=page.getByRole('tab').first();
      const firstBox=await homeTab.boundingBox(),opBox=await consoleTab.boundingBox();
      assert.ok(Math.abs(firstBox.width-opBox.width)<2);
      // Exercise the exact top pixel, including the area above the tab close button.
      await page.mouse.move(firstBox.x+firstBox.width/2,0);
      assert.equal(await homeTab.evaluate(el=>el.matches(':hover')),true);
      await page.mouse.down();await page.mouse.up();
      await page.getByText('console fixture').waitFor({state:'hidden'});
      await page.mouse.click(opBox.x+20,0);
      await page.getByText('console fixture').waitFor();
      await page.mouse.move(0,0);
      assert.ok(await button('戻る').evaluate(el=>el.matches(':hover')));
      await page.mouse.click(0,0);
      await page.getByText('console fixture').waitFor({state:'hidden'});
      await page.mouse.click(opBox.x+20,0);
      await page.getByText('console fixture').waitFor();
      console.log('top edge click passed',width,scale);
      await page.mouse.move(opBox.x+20,opBox.y+10);
      await page.mouse.down();
      await page.mouse.move(firstBox.x+20,firstBox.y+10,{steps:10});
      await page.mouse.up();
      await page.waitForFunction(()=>document.querySelector('[role=tab]')?.textContent.includes('運営コンソール'),null,{timeout:3000});
      await page.evaluate(()=>window.dispatchEvent(new Event('covo-console-back')));
      await page.getByText('console fixture').waitFor({state:'hidden'});
      await page.keyboard.press('Control+Tab');
      await page.getByText('console fixture').waitFor();
      await page.keyboard.press('Control+Tab');
      await page.getByText('console fixture').waitFor({state:'hidden'});
      await consoleTab.click();
      await page.getByText('console fixture').waitFor();
      await button('運営コンソールを閉じる').click();
      await consoleTab.waitFor({state:'detached'});
      await page.getByRole('tab').first().click({button:'right'});
      await button('全体を再読み込み').waitFor();
      await button('アプリの更新と修復').click();
      assert.ok(await page.evaluate(()=>window.commands.includes('update')));
      await page.evaluate(()=>{
        const timeline=document.createElement('div');
        timeline.dataset.timeline='';
        document.body.appendChild(timeline);
        timeline.attachShadow({mode:'open'}).innerHTML='<textarea>未送信</textarea>';
        window.dispatchEvent(new Event('covo-idle-update'));
        timeline.remove();
      });
      assert.ok(await page.evaluate(()=>!window.commands.includes('idle-update')));
      await page.evaluate(()=>window.dispatchEvent(new Event('covo-idle-update')));
      assert.ok(await page.evaluate(()=>window.commands.pop()==='idle-update'));
      const bar=page.locator('header').first();
      assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth));
      assert.equal((await bar.boundingBox()).height,38);
      await button('このタブを再読み込み').click({button:'right'});
      await page.getByRole('menu').getByText('全体を再読み込み').waitFor();
      await page.evaluate(()=>window.addEventListener('covo-desktop-manual',()=>window.combined=true,{once:true}));
      await page.getByRole('menu').getByText('更新を確認する').click();
      assert.ok(await page.evaluate(()=>window.combined));
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>window.dispatchEvent(new MouseEvent('contextmenu',{cancelable:true}))),false);
      await page.keyboard.press('Control+k');
      const input=page.getByLabel('移動先');
      for(const theme of ['light','ash','dark','onyx','midnight']){
        const colors=await input.evaluate((el,theme)=>{
          document.querySelector('main').dataset.theme=theme;
          const style=getComputedStyle(el.closest('dialog'));
          return [style.color,style.backgroundColor,getComputedStyle(el).backgroundColor];
        },theme);
        console.log(theme,colors);
        if(process.env.COVO_CAPTURE_PICKER&&theme==='light'){
          await page.waitForTimeout(160);
          await page.screenshot({path:'full-app/results/search-'+width+'.png'});
        }
        const luminance=rgb=>rgb.match(/\d+/g).slice(0,3).reduce((sum,n,i)=>{
          const v=Number(n)/255;
          return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
        },0);
        for(const background of colors.slice(1)){
          const a=luminance(colors[0]),b=luminance(background);
          assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,theme+' search contrast');
        }
      }
      await button('チャンネル').click();
      assert.equal(await page.locator('.covo-destination-picker nav button').count(),3);
      await button('ユーザー').click();
      assert.equal(await page.locator('.covo-destination-picker nav button').count(),1);
      await button('すべて').click();
      await input.fill('発見');
      await input.press('Enter');
      const invite=page.getByPlaceholder(/招待コード/);
      await invite.fill('test');
      for(const theme of ['light','ash','dark','onyx','midnight']){
        const view=await invite.evaluate((el,theme)=>{
          document.querySelector('main').dataset.theme=theme;
          const card=el.closest('form').parentElement.parentElement;
          const style=getComputedStyle(card),join=getComputedStyle(card.querySelector('button[type=submit]'));
          return {background:style.backgroundImage,button:join.backgroundColor,ink:join.color,card:style.color,field:getComputedStyle(el.parentElement).backgroundColor};
        },theme);
        assert.equal(view.background.includes('linear-gradient'),theme!=='light');
        assert.notEqual(view.button,view.ink,theme+' invite action');
        assert.notEqual(view.card,view.field);
        if(theme==='light')assert.equal(view.card,'rgb(6, 6, 7)');
      }
      await button('戻る').click();
      await button('会話を検索').click();
      await input.fill('部室');
      await page.evaluate(()=>window.dispatchEvent(new Event('covo-idle-update')));
      assert.ok(await page.evaluate(()=>!window.commands.includes('idle-update')));
      await input.press('Enter');
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await button('戻る').click();
      await page.locator('output').getByText('home',{exact:true}).waitFor();
      await button('進む').click();
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await button('会話を検索').click();
      await input.fill('yuki');
      await page.locator('.covo-destination-picker nav').getByText('Y',{exact:true}).waitFor();
      await input.press('Enter');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await page.getByRole('dialog',{name:'会話を検索'}).waitFor({state:'hidden'});
      const tabs=page.getByRole('tab');
      assert.ok(await tabs.first().evaluate(tab=>{
        const {x,width}=tab.getBoundingClientRect(),{top,bottom}=tab.closest('.covo-desktop-bar').getBoundingClientRect();
        return [top+1,bottom-1].every(y=>{
          const el=document.elementFromPoint(x+width/2,y);
          return el.closest('[role=tab]')===tab&&getComputedStyle(el).cursor==='pointer';
        });
      }));
      await button('新しいタブ').click();
      const small=page.locator('.covo-destination-picker[open]');
      await page.waitForTimeout(165);
      const box=await small.boundingBox();
      if(process.env.COVO_CAPTURE_PICKER)await page.screenshot({path:'full-app/results/plus-'+width+'.png'});
      assert.ok(box.width>=350&&box.width<=358&&box.x+box.width<=width&&box.y<45);
      await input.fill('#部室');
      await input.press('Enter');
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      assert.equal(await tabs.count(),2);
      const order=await tabs.allTextContents();
      await tabs.first().click({button:'right'});
      await page.getByRole('menu').getByText('このタブを再読み込み',{exact:true}).click();
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      assert.deepEqual(await tabs.allTextContents(),order);
      await tabs.last().click();
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await tabs.last().click({button:'right'});
      await button('更新を確認する').click();
      assert.equal(await tabs.count(),2);
      await tabs.first().dragTo(tabs.last());
      assert.deepEqual(await tabs.allTextContents(),[...order].reverse());
      assert.equal(await tabs.first().getAttribute('aria-selected'),'true');
      await tabs.last().dragTo(tabs.first());
      assert.deepEqual(await tabs.allTextContents(),order);
      assert.equal(await tabs.last().getAttribute('aria-selected'),'true');
      await tabs.nth(1).click({button:'right'});
      await button('タブを固定').click();
      await button('会話を検索').click();
      await input.fill('一般');
      await input.press('Enter');
      await page.locator('output').getByText('a',{exact:true}).waitFor();
      await tabs.nth(2).waitFor();
      assert.equal(await tabs.count(),3);
      await tabs.first().click();
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      assert.equal(await page.getByLabel('メンション',{exact:true}).innerText(),'@2');
      await page.evaluate(()=>window.dispatchEvent(new CustomEvent('covo-background-tab',{cancelable:true,detail:{key:'home'}})));
      await tabs.nth(3).waitFor();
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await tabs.nth(3).click({button:'middle'});
      assert.equal(await tabs.count(),3);
      await button('会話を検索').click();
      await page.getByRole('checkbox').check();
      await page.keyboard.press('Escape');
      for(let i=3;i<9;i++)await button('新しいタブ').click();
      assert.equal(await tabs.count(),9);
      assert.equal(await button('新しいタブ').isDisabled(),true);
      assert.ok(await bar.evaluate(el=>el.scrollWidth<=el.clientWidth));
      const notify=(key,newTab=true,uid='test',allowed=true)=>page.evaluate(({key,newTab,uid,allowed})=>{
        window.dispatchEvent(new CustomEvent('covo-desktop-destination',{detail:{
          uid,key,server:'s',newTab,valid:()=>true,check:async()=>allowed,
          hold:()=>{window.held=true;return ()=>{window.held=false}}
        }}));
      },{key,newTab,uid,allowed});
      const choose=page.getByRole('dialog',{name:'通知を開くタブを選択'});
      await notify('dm:dm');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      assert.equal(await choose.count(),0);
      await notify('c:c',false,'other');
      assert.equal(await choose.count(),0);
      await notify('c:c',false);
      await choose.waitFor();
      assert.equal(await page.evaluate(()=>window.held),true);
      await choose.getByText('キャンセル').click();
      await choose.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>window.held),false);
      assert.equal(await tabs.count(),9);
      assert.equal(await page.locator('output').innerText(),'dm');
      await notify('c:c',true,'test',false);
      await choose.getByRole('button').nth(7).click();
      await choose.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>window.held),false);
      assert.equal(await tabs.count(),9);
      assert.equal(await page.locator('output').innerText(),'dm');
      assert.equal(await tabs.first().getAttribute('aria-selected'),'true');
      await notify('c:c');
      await choose.getByRole('button').nth(8).click();
      await page.locator('output').getByText('c',{exact:true}).waitFor();
      assert.equal(await tabs.nth(8).getAttribute('aria-selected'),'true');
      assert.equal(await page.evaluate(()=>window.held),false);
      await notify('dm:dm');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await tabs.first().click({button:'right'});
      await button('ほかのタブを閉じる').click();
      assert.equal(await tabs.count(),2);
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await page.keyboard.press('Control+Tab');
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await page.keyboard.press('Control+Shift+Tab');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      await page.keyboard.press('Control+Shift+Digit2');
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      await tabs.nth(1).click({button:'right'});
      page.once('dialog',()=>assert.fail('full reload must not prompt'));
      await Promise.all([page.waitForEvent('load'),button('全体を再読み込み').click()]);
      await page.addStyleTag({content:css});
      await page.evaluate(()=>{
        window.commands=[];
        window.maximized=true;
        window.__COVO_DESKTOP__={version:1,captionState:true,desktopShortcut:true,window:async cmd=>{
          if(cmd==='desktop-shortcut')return ++window.shortcutAttempts===2;
          if(cmd==='is-maximized')return window.maximized;
          window.commands.push(cmd);
          if(cmd==='maximize'){
            window.maximized=!window.maximized;
            window.dispatchEvent(new Event('resize'));
          }
          return true;
        }};
      });
      await page.addScriptTag({content:bundle.outputFiles[0].text});
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      assert.equal(await tabs.count(),2);
      await tabs.nth(1).click({button:'right'});
      await button('固定を解除').waitFor();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+Shift+p');
      await tabs.nth(1).click({button:'right'});
      await button('タブを固定').waitFor();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Control+w');
      await page.locator('output').getByText('dm',{exact:true}).waitFor();
      assert.equal(await tabs.count(),1);
      await button('会話を検索').click();
      await page.getByRole('checkbox').uncheck();
      await page.keyboard.press('Escape');

      const settle=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))));
      await settle();
      await page.locator('#viewport').evaluate(el=>el.scrollTop=520);
      await settle();
      const pos=()=>page.locator('#viewport').evaluate(el=>el.scrollTop);
      assert.ok(Math.abs(await pos()-520)<2);
      await button('新しいタブ').click();
      await page.keyboard.press('Escape');
      await input.waitFor({state:'hidden'});
      assert.equal(await tabs.count(),1);
      assert.ok(Math.abs(await pos()-520)<2);
      await button('新しいタブ').click();
      await input.fill('yuki');
      await page.locator('.covo-destination-picker nav').getByText('Y',{exact:true}).waitFor();
      await input.press('Enter');
      await input.waitFor({state:'hidden'});
      await settle();
      assert.ok(await pos()>1000);
      await page.locator('#viewport').evaluate(el=>el.scrollTop=900);
      await settle();
      await tabs.first().click();
      await settle();
      assert.ok(Math.abs(await pos()-520)<2,'first tab position '+await pos());
      await tabs.last().click();
      await settle();
      assert.ok(Math.abs(await pos()-900)<2,'last tab position '+await pos());
      const cdp=await page.context().newCDPSession(page);
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
      await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
      await new Promise(resolve=>setTimeout(resolve,500));
      await cdp.send('Page.setWebLifecycleState',{state:'active'});
      await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:350,downloadThroughput:64000,uploadThroughput:32000});
      await settle();
      assert.ok(Math.abs(await pos()-900)<2,'resume preserved position');
      assert.equal(await tabs.count(),2);
      await page.emulateMedia({reducedMotion:'no-preference'});
      await page.evaluate(()=>window.timeline.current.jump('msg2'));
      const back=button('元のスクロール位置に戻る');
      await back.waitFor();
      await page.locator('[data-chat-row="msg2"] [data-bubble-jump]').waitFor();
      await back.click();
      await page.waitForFunction(()=>Math.abs(document.querySelector('#viewport').scrollTop-900)<2);
      await settle();
      assert.ok(Math.abs(await pos()-900)<2,'restore original offset');
      await page.evaluate(()=>window.timeline.current.jump('msg2',false,{id:'msg20'}));
      await page.locator('[data-chat-row="msg2"] [data-bubble-jump]').waitFor();
      await button('元のメッセージに戻る').click();
      await page.locator('[data-chat-row="msg20"] [data-bubble-jump]').waitFor();
      assert.equal(await back.count(),0);
      assert.equal(await button('元のメッセージに戻る').count(),0);
      await page.emulateMedia({reducedMotion:'reduce'});
      await notify('c:a');
      await page.locator('output').getByText('a',{exact:true}).waitFor();
      assert.equal(await tabs.count(),3);
      await cdp.detach();
      await notify('c:b',false);
      await page.locator('output').getByText('b',{exact:true}).waitFor();
      assert.equal(await tabs.count(),3);
      await page.waitForFunction(()=>window.commands.includes('restore'));
      await button('元に戻す').locator('svg.lucide-copy').waitFor();
      await page.evaluate(()=>{window.maximized=false;window.dispatchEvent(new Event('resize'))});
      await button('最大化').locator('svg.lucide-square').waitFor();
      await page.evaluate(()=>{window.shortcutAttempts=0});
      const shortcut=button('デスクトップにショートカットを作成');
      await shortcut.click();
      await page.getByText(/作成できませんでした。同名/).waitFor();
      const notice=page.locator('.covo-notice-system .covo-notice-card').filter({hasText:'デスクトップにショートカットを作成しました。'});
      assert.equal(await notice.count(),0);
      await shortcut.click();
      await notice.waitFor();
      assert.equal(await notice.count(),1);
      assert.ok((await notice.boundingBox()).y<100);
      assert.equal(await page.getByText(/作成できませんでした。同名/).count(),0);
      console.log('Shortcut failure and top system notice on retry passed',width);
      for(const uid of ['other','test']){
        await page.evaluate(uid=>window.dispatchEvent(new CustomEvent('covo-open-inbox',{detail:{uid}})),uid);
        await page.locator('[aria-label="受信ボックス"][aria-expanded="'+(uid==='test')+'"]').waitFor();
      }
      await page.getByText('ユキさんからのサーバー招待').waitFor();
      await button('受信ボックス').click();
      await button('最小化').click();
      await button('最大化').click();
      await button('元に戻す').locator('svg.lucide-copy').waitFor();
      await button('ウィンドウを閉じる').click();
      assert.deepEqual(await page.evaluate(()=>window.commands.filter(x=>x!=='restore')),['custom','minimize','maximize','close']);
    }
    if(desktop){
      // Run the real delivery, ledger, activation and React navigation together.
      // Hold both the native submission and the destination check across logout.
      const evidence=await page.evaluate(async()=>{
        const {desktopDelivery,desktopRouting,noticeLedger,noticeTag}=window.noticeTools;
        const visible=new Set(),checks=[],receipts=[],destinations=[];
        const post={room:'a',server:'s',id:'message',epoch:1,seq:1,actor:'sender',receipt:'seen'};
        const click=tag=>window.dispatchEvent(new CustomEvent('covo-native-activation',{detail:tag}));
        const flush=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        const until=async condition=>{
          for(let n=0;n<90;n++){
            if(condition())return;
            await flush();
          }
          throw Error('Timed out waiting for notification state');
        };
        window.addEventListener('covo-desktop-destination',e=>destinations.push(e.detail.uid));
        const begin=async uid=>{
          let active=true,release,submit;
          const live=()=>active;
          const host={history:async tags=>{
            for(const tag of tags)visible.delete(tag);
            return [...visible];
          },notify:async({tag})=>{
            if(uid==='alpha'&&tag===lateTag)await new Promise(resolve=>{submit=resolve});
            visible.add(tag);
            return 'submitted';
          }};
          const ledger=noticeLedger({host,live});
          const routing=desktopRouting({uid,ledger,host,live,call:async()=>{
            checks.push(uid);
            if(uid==='alpha')await new Promise(resolve=>{release=resolve});
            return {ok:true};
          }});
          window.mountAccount(uid);
          await until(()=>document.querySelector('output')?.dataset.uid===uid);
          const deliver=desktopDelivery({uid,host,live,remember:ledger.remember,known:ledger.known,
            current:()=>false,resolve:async()=>({sender:'sender',text:uid}),report:()=>{},
            acknowledge:()=>receipts.push(uid)});
          await deliver(post);
          const invite=await noticeTag(uid,{...post,id:'invite'});
          visible.add(invite);
          await ledger.rememberInvite(invite,live);
          return {invite,tag:await noticeTag(uid,post),deliver,waiting:()=>!!submit,
            resume:()=>{release();submit()},logout:async()=>{active=false;routing.dispose();await ledger.clear()}};
        };
        const late={...post,id:'later',seq:2};
        const lateTag=await noticeTag('alpha',late);
        const first=await begin('alpha');
        click(first.tag);
        const delayed=first.deliver(late);
        await until(first.waiting);
        await first.logout();
        const second=await begin('bravo');
        first.resume();
        await delayed;
        click(first.tag);
        click(first.invite);
        await flush();
        const previous={room:document.querySelector('output').textContent,
          inbox:document.querySelector('[aria-label="受信ボックス"]').ariaExpanded,
          destinations:[...destinations],ownOnly:visible.size===2&&visible.has(second.tag)&&visible.has(second.invite)};
        click(second.tag);
        await until(()=>document.querySelector('output').textContent==='a');
        click(second.invite);
        await until(()=>document.querySelector('[aria-label="受信ボックス"]').ariaExpanded==='true');
        const current={room:document.querySelector('output').textContent,
          inbox:document.querySelector('[aria-label="受信ボックス"]').ariaExpanded};
        await second.logout();
        return {previous,current,checks,receipts,destinations,remaining:visible.size};
      });
      assert.deepEqual(evidence,{previous:{room:'home',inbox:'false',destinations:[],ownOnly:true},
        current:{room:'a',inbox:'true'},checks:['alpha','bravo'],receipts:['alpha','bravo'],
        destinations:['bravo'],remaining:0});
      console.log('Account switch during native delivery and click validation passed',width);
    }
    assert.deepEqual(errors,[]);
    await page.close();
    console.log(width,scale,desktop?'desktop':'web','passed');
  }
}finally{await browser.close()}
