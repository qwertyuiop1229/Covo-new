import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";
import {chromium,webkit} from "playwright";
import {adapted} from "../full-app/original-view.mjs";
const fixture=await build({
 plugins:[{name:"production-thread",setup(b){b.onLoad({filter:/thread\.tsx$/},()=>({contents:adapted(),resolveDir:import.meta.dirname,loader:"tsx"}))}}],
 stdin:{resolveDir:import.meta.dirname,loader:"tsx",contents:"import {renderThread} from \"./thread\";\nimport {load} from \"./display\";\nwindow.setFont=(fontSize,bottomSpacing=0,bubbleMessageMode)=>{const prefs=load(\"qa\");localStorage.setItem(\"next-display/qa\",JSON.stringify({...prefs,fontSize,appSettings:{...prefs.appSettings,bottomSpacing,bubbleMessageMode:bubbleMessageMode??prefs.appSettings.bubbleMessageMode}}));window.dispatchEvent(new Event(\"next-display\"))};\nwindow.setTheme=theme=>{const prefs=load(\"qa\");localStorage.setItem(\"next-display/qa\",JSON.stringify({...prefs,theme}));window.dispatchEvent(new Event(\"next-display\"))};\nimport {bindNext} from \"../full-app/actions\";\nbindNext(async(op,data)=>{if(op===\"diagnostic\"){if(window.failReport){window.failReport=false;throw Error(\"offline\")}window.sent=data;}return {ok:true,expires:Date.now()+3600000}});\nwindow.draw=(direct,failed)=>renderThread(document.querySelector(\"#log\"),{direct,title:\"会話\",uid:\"qa\",me:\"qa\",room:String(direct),peer:{uid:'fixture-peer',name:'peer',profile:{displayName:'相手の表示名',avatarColor:'#324961',avatarUrl:window.fixtureAvatar}},waiting:false,locked:false,profiles:{qa:{avatarUrl:window.fixtureAvatar}},rows:[{id:\"row\",name:\"qa\",mine:true,body:\"hello\",seq:1,posted:1766801100,read:direct?['fixture-peer']:[],likes:[],react:async()=>new Promise(resolve=>window.finishReaction=resolve),remove:async()=>new Promise(resolve=>window.finishRecall=resolve)},...(direct?[{id:'incoming',name:'peer',mine:false,body:'peer body',posted:1766801100,seq:2,read:[],likes:[]}]:[]),...(window.includeReply?[{id:'reference',name:'qa',mine:true,body:'quote target',seq:3,read:[],likes:[],pinned:true},{id:'answer',name:'peer',mine:false,body:'answer body',reply:'reference',seq:4,read:[],likes:[]}]:[])],observer:new IntersectionObserver(()=>{}),send:async(text,files,reply,id,progress)=>{if(window.pauseAttachment&&files.length){progress(files.length,files.length);await new Promise(resolve=>window.finishUpload=resolve)}window.message=text;window.attachments=await Promise.all(files.map(async f=>({name:f.name,type:f.type,size:f.size,sha:Array.from(new Uint8Array(await crypto.subtle.digest(\"SHA-256\",await f.arrayBuffer()))).join(\",\")})));window.files=files;if(window.failSend){await new Promise(resolve=>window.releaseSend=resolve);return false}return true},backup:direct?()=>{window.backup=true}:undefined,decryptFailed:failed});"},
 format:"iife",jsx:"automatic",bundle:true,write:false
});
let videoSource;
async function checkJumps(page,log,width){
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const batch=(from,n)=>Array.from({length:n},(_,i)=>({id:'jump-'+(from+i),actor:'peer',name:'相手',mine:false,body:'投稿 '+(from+i),seq:from+i,read:[],likes:[]}));
    const latest=batch(71,30);
    latest.at(-1).reply='jump-20';
    window.lookups=[];
    const model={direct:false,title:'一般',uid:'qa',me:'qa',room:'navigation',readThrough:100,waiting:false,locked:false,observer:new IntersectionObserver(()=>{}),
     loadPins:async()=>({entries:[{id:'jump-20',label:'固定された投稿'}]})};
    const render=(rows,history)=>host.renderThread({...model,rows,history});
    const history={cursor:'71',searching(){},async seek(id){
     window.lookups.push(id);
     render([...batch(6,30),...latest],{...history,cursor:'36'});
     return true;
    },async scan(){
     window.lookups.push('scan');
     render([...batch(1,70),...latest]);return true;
    }};
    render(latest,history);
   });
   const atMessage=async id=>page.waitForFunction(id=>{
    const root=document.querySelector('[data-timeline]').shadowRoot,view=root.querySelector('[role=log]');
    const target=root.activeElement;
    if(target?.id!=='next-jump-'+id)return false;
    const a=view.getBoundingClientRect(),b=target.getBoundingClientRect();
    return Math.abs(a.top+a.bottom-b.top-b.bottom)<5;
   },id,{timeout:4000});
   await log.locator('#next-jump-100 .covo-reply-reference').click();
   await atMessage(20);
   await page.getByRole('button',{name:'元のメッセージに戻る'}).click();
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.activeElement?.id==='next-jump-100',null,{timeout:4000});
   const back=page.getByRole('button',{name:'元のスクロール位置に戻る'});
   const distance=()=>log.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight);
   const gap=await distance();
   await page.getByRole('button',{name:'ピン留め一覧',exact:true}).click();
   await page.getByRole('button',{name:'固定された投稿'}).click();
   await atMessage(20);
   await back.click();
   await page.waitForFunction(gap=>{
    const el=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return Math.abs(el.scrollHeight-el.scrollTop-el.clientHeight-gap)<3;
   },gap,{timeout:4000});
   await page.getByRole('button',{name:'復号済みメッセージを検索'}).click();
   const search=page.getByLabel('メッセージ本文を検索');
   await search.fill('投稿 45');
   await page.getByRole('button',{name:/相手.*投稿 45/}).click({timeout:4000});
   await atMessage(45);
   assert.deepEqual(await page.evaluate(()=>window.lookups),['jump-20','scan']);
   const thumb=page.locator('.covo-thread-scrollbar-thumb');
   await thumb.waitFor();
   const thumbBox=await thumb.boundingBox();
   const scrollStart=await log.evaluate(el=>el.scrollTop);
   const x=thumbBox.x+thumbBox.width/2, y=thumbBox.y+thumbBox.height/2;
   await page.mouse.move(x,y);
   assert.equal(await thumb.evaluate(el=>getComputedStyle(el).cursor),'grab');
   await page.mouse.down();
   assert.equal(await thumb.evaluate(el=>getComputedStyle(el).cursor),'grabbing');
   await page.mouse.move(x-30,y-50,{steps:4});
   assert.ok(await log.evaluate((el,start)=>el.scrollTop<start-20,scrollStart));
   await page.mouse.up();
   assert.equal(await thumb.getAttribute('data-dragging'),null);
   await log.evaluate((el,top)=>{el.scrollTop=top},scrollStart);
   if(width===1280&&page.context().browser()?.browserType().name()==='chromium'){
    await page.mouse.move(x-40,y);
    await page.waitForFunction(y=>{
     const thumb=document.querySelector('[data-timeline]').shadowRoot.querySelector('.covo-thread-scrollbar-thumb');
     return Math.abs(y-thumb.getBoundingClientRect().top-thumb.getBoundingClientRect().height/2)<2;
    },y);
    const touch=await page.context().newCDPSession(page);
    try {
     await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
     assert.equal(await thumb.getAttribute('data-dragging'),'');
     await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x-30,y:y-45}]});
     assert.ok(await log.evaluate((el,start)=>el.scrollTop<start-20,scrollStart));
     await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
     assert.equal(await thumb.getAttribute('data-dragging'),null);
    } finally {await touch.detach()}
    await log.evaluate((el,top)=>{el.scrollTop=top},scrollStart);
   }
   const goTo=async n=>{
    await page.getByRole('button',{name:'復号済みメッセージを検索'}).click();
    await search.fill('投稿 '+n);
    await page.getByRole('button',{name:new RegExp('相手.*投稿 '+n+'$')}).click({timeout:4000});
   };
   const beforeJump=await log.evaluate(el=>el.scrollTop);
   await goTo(51);
   await atMessage(51);
   assert.ok(await log.evaluate(el=>el.scrollTop)>beforeJump);
   await back.click();
   await page.waitForFunction(previous=>Math.abs(document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]').scrollTop-previous)<3,beforeJump,{timeout:4000});
   await goTo(100);
   await page.waitForFunction(()=>{
    const root=document.querySelector('[data-timeline]').shadowRoot,view=root.querySelector('[role=log]');
    return root.activeElement?.id==='next-jump-100'&&view.scrollHeight-view.scrollTop-view.clientHeight<4;
   },null,{timeout:4000});
   await goTo(1);
   await page.waitForFunction(()=>{
    const root=document.querySelector('[data-timeline]').shadowRoot;
    return root.activeElement?.id==='next-jump-1'&&root.querySelector('[role=log]').scrollTop<4;
   },null,{timeout:4000});
   const latestButton=page.getByRole('button',{name:'最新のメッセージへ'});
   await latestButton.click();
   await page.waitForFunction(()=>{
    const view=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return view.scrollHeight-view.clientHeight-view.scrollTop<3;
   },null,{timeout:4000});
   await latestButton.waitFor({state:'hidden'});
   await log.evaluate(el=>{el.scrollTop-=Math.min(el.clientHeight*.7,450)});
   await latestButton.waitFor();
   const start=await log.evaluate(el=>{
    window.framesSeen=[];
    const record=()=>{window.framesSeen.push(el.scrollTop);if(window.framesSeen.length<60)requestAnimationFrame(record)};
    record();
    return el.scrollTop;
   });
   if(width===834||width===1194)await latestButton.tap();
   else await latestButton.click();
   await page.waitForFunction(()=>{
    const view=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return view.scrollHeight-view.clientHeight-view.scrollTop<3;
   },null,{timeout:4000});
   assert.ok(await log.evaluate((el,start)=>window.framesSeen.some(y=>y>start+1&&y<el.scrollTop-1),start));
   await goTo(50);
   if(width===834||width===1194)await page.setViewportSize({width:2028-width,height:width});
   await atMessage(50);
   await page.setViewportSize({width:1194,height:834});
   await atMessage(50);
   await log.locator('#next-jump-50').evaluate(el=>{el.style.minHeight='240px'});
   await atMessage(50);
   await page.setViewportSize({width:834,height:1194});
   await atMessage(50);
   const error=await log.evaluate(el=>{
    const a=el.getBoundingClientRect(),b=el.getRootNode().activeElement.getBoundingClientRect();
    return Math.abs(a.top+a.bottom-b.top-b.bottom)/2;
   });
   console.log('jump center',width,error,'CSS px');
   assert.ok(error<2.5);
}
const assets=name=>readFileSync(new URL("../site/"+name,import.meta.url));
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const width of [...(process.argv.includes('--tablet')?[]:[375,1280]),...(engine===webkit?[834,1194]:[])]){
   const tablet=width===834||width===1194;
   const page=await browser.newPage({viewport:{width,height:tablet?2028-width:800},hasTouch:tablet||width===1280,isMobile:tablet,deviceScaleFactor:tablet?2:1});
   if(width===1194)await page.addInitScript(()=>{
    Object.defineProperty(navigator,'standalone',{value:true,configurable:true});
    const media=window.matchMedia.bind(window);
    window.matchMedia=q=>q==='(display-mode: standalone)'?media('all'):media(q);
   });
   let release;const paused=new Promise(resolve=>{release=resolve});
   await page.route(/^https:\/\//,async route=>{
    const file=new URL(route.request().url()).pathname.slice(1);
    if(!file)return route.fulfill({contentType:"text/html",body:"<!doctype html><meta name='viewport' content='width=device-width,initial-scale=1'><body style=\"margin:0\"><article style=\"height:100dvh\"><h2></h2><div></div><div id=\"log\"></div></article>"});
    if(file==="account.css"){await paused;return route.fulfill({contentType:"text/css",body:assets(file)})}
    if(file==="catalog.json")return route.fulfill({contentType:"application/json",body:assets(file)});
    if(file.endsWith(".png"))return route.fulfill({contentType:"image/png",body:assets(file)});
    if(file.endsWith(".svg"))return route.fulfill({contentType:"image/svg+xml",body:assets(file)});
    return route.abort();
   });
   await page.goto("https://covo.test/");await page.addScriptTag({content:fixture.outputFiles[0].text});
   await page.evaluate(()=>window.draw(true,false));
   await page.getByRole("status",{name:"メッセージを読み込んでいます"}).waitFor();
   assert.equal(await page.getByRole("log").isVisible(),false);release();
   const composer=page.locator(".covo-message-input");
   await composer.waitFor();
   const composerActions=await page.locator('.covo-composer :is(.covo-file-picker,.covo-composer-expressions,.covo-send)').evaluateAll(items=>items.map(item=>{
    const box=item.getBoundingClientRect();return [box.width,box.height];
   }));
   assert.equal(composerActions.length,3);
   assert.ok(composerActions.every(([w,h])=>Math.abs(w-h)<.1&&Math.abs(w-composerActions[0][0])<.1),JSON.stringify(composerActions));
   const actionButtons=page.locator('.covo-composer :is(.covo-file-picker,.covo-composer-expressions,.covo-send)');
   const measureComposer=()=>actionButtons.evaluateAll(items=>items.map(item=>{
    const form=item.closest('form').getBoundingClientRect(),box=item.getBoundingClientRect();
    return {gap:form.bottom-box.bottom, top:box.top-form.top, height:form.height, x:(box.left-form.left)/form.width};
   }));
   const short=await measureComposer();
   const send=page.locator('.covo-composer .covo-send');
   const sendBackground=()=>send.evaluate(el=>getComputedStyle(el).backgroundColor);
   assert.notEqual(await sendBackground(),'rgba(0, 0, 0, 0)');
   await composer.fill('折り返しの確認\n'.repeat(12));
   const tall=await measureComposer();
   assert.ok(tall[0].height>short[0].height,JSON.stringify({short,tall}));
   assert.ok(short.every(({gap,top})=>Math.abs(gap-top)<1),JSON.stringify(short));
   assert.ok(tall.every(({gap,x},i)=>Math.abs(gap-tall[0].gap)<.2&&gap<short[i].gap+1&&Math.abs(x-short[i].x)<.004),JSON.stringify({short,tall}));
   assert.notEqual(await sendBackground(),'rgba(0, 0, 0, 0)');
   await composer.fill('');
   const view=page.locator('.covo-thread-surface > .covo-view');
   await view.evaluate(element=>{
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(new File(['drop'], 'drop.txt', {type:'text/plain'}));
    element.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer}));
   });
   await page.locator('.covo-file-drop').waitFor();
   await view.evaluate(element=>{
    const dataTransfer=new DataTransfer();
    dataTransfer.items.add(new File(['drop'], 'drop.txt', {type:'text/plain'}));
    element.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
   });
   await page.locator('.covo-file-drop').waitFor({state:'detached'});
   await page.getByRole('button',{name:'drop.txt の添付を取り消す'}).click();
   await composer.evaluate(element=>{
    const file=new File(['paste'], 'paste.txt', {type:'text/plain'});
    const paste=new Event('paste',{bubbles:true,composed:true,cancelable:true});
    Object.defineProperty(paste,'clipboardData',{value:{files:[file],items:[]}});
    if(element.dispatchEvent(paste))throw Error('File paste was not handled');
   });
   await page.getByRole('button',{name:'paste.txt の添付を取り消す'}).click();
   await page.getByRole("button",{name:"絵文字とスタンプ"}).click();
   await page.getByRole("button",{name:"スタンプ",exact:true}).click();
   const picker=page.getByRole("region",{name:"絵文字とスタンプを選ぶ"});
   const choice=picker.locator('[data-emoji-choice]').first();
   if(tablet)await choice.tap();
   else await choice.click();
   assert.ok(await picker.isVisible());
   assert.equal(await choice.getAttribute('aria-pressed'),'true');
   assert.equal(await page.evaluate(()=>window.message),undefined);
   assert.ok(await composer.evaluate(el=>el.getRootNode().activeElement===(el.parentElement.querySelector('[data-covo-rich-draft]')??el)));
   await page.keyboard.type('draft');
   if(tablet)await choice.tap();
   else await choice.click();
   await page.waitForFunction(()=>typeof window.message==="string");
   assert.notEqual(await page.evaluate(()=>window.message),'draft');
   assert.equal(await composer.inputValue(),'draft');
   await composer.fill('');
   const sentSticker=await page.evaluate(()=>window.message);
   await page.evaluate(()=>{window.message=undefined});
   await choice.click();
   await page.keyboard.press('Enter');
   await page.waitForFunction(value=>window.message===value,sentSticker);
   await page.keyboard.press('Escape');
   await picker.waitFor({state:'hidden'});
   if(process.argv.includes('--sticker')){
    console.log('sticker picker',engine.name(),width,'passed');
    await page.close();
    continue;
   }
   if(tablet||process.argv.includes('--jumps')){
    await checkJumps(page,page.getByRole('log'),width);
    await page.close();
    continue;
   }
   assert.equal(await composer.getAttribute('placeholder'),'相手の表示名 にメッセージ');
   const pane=page.locator(".covo-thread-surface > .covo-view");
   await page.evaluate(()=>document.documentElement.style.setProperty("--covo-keyboard-safe-bottom","21px"));
   const tabletBrowser=await page.evaluate(()=>matchMedia("(display-mode: browser) and (any-pointer: coarse) and (min-width: 48rem)").matches);
   assert.equal(await pane.evaluate(el=>getComputedStyle(el).paddingBottom),tabletBrowser?"3px":"21px");
   await page.evaluate(()=>document.documentElement.style.setProperty("--covo-keyboard-safe-bottom","0px"));
   assert.equal(await pane.evaluate(el=>getComputedStyle(el).paddingBottom),"0px");
   assert.equal(await page.getByText("暗号化 DM",{exact:true}).count(),0);
   const incoming=page.getByRole('log').locator('article[data-mine=false]');
   assert.equal(await incoming.getByText('peer',{exact:true}).count(),0);
   await incoming.locator('.covo-message-heading').getByText('相手の表示名',{exact:true}).waitFor();
   if(process.argv.includes('--profile-message')){
    await page.evaluate(()=>{
     localStorage.setItem('covo-profile-ignore/qa',JSON.stringify(['fixture-peer']));
     window.dispatchEvent(new Event('storage'));
    });
    const reveal=incoming.getByText('無視したユーザーのメッセージを表示',{exact:true});
    await reveal.waitFor();
    assert.equal(await incoming.getByText('peer body',{exact:true}).count(),0);
    await reveal.click();
    await incoming.getByText('peer body',{exact:true}).waitFor();
    console.log('profile message',engine.name(),width,'passed');
    await page.close();
    continue;
   }
   const initial=incoming.getByText('相',{exact:true});
   assert.ok(await initial.isVisible());
   assert.equal(await initial.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(50, 73, 97)');
   await incoming.locator('time').waitFor();
   assert.equal(await page.locator('.covo-day-divider').count(),1);
   assert.match(await incoming.locator('time').textContent(),/^\d{2}:\d{2}$/);
   assert.equal(await incoming.getByText('peer body').evaluate(el=>(getComputedStyle(el).userSelect||getComputedStyle(el).webkitUserSelect)),'none');
   for(const zoom of [.85,1.15]){
    await page.evaluate(value=>{document.documentElement.style.zoom=String(value)},zoom);
    const message=incoming.getByText('peer body');
    await message.scrollIntoViewIfNeeded();
    const press=await message.evaluate(async el=>{
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const rect=el.getBoundingClientRect();
     const point={clientX:rect.left+Math.min(12,rect.width/2),clientY:rect.top+rect.height/2};
     el.dispatchEvent(new PointerEvent('pointerdown',{...point,bubbles:true,composed:true,isPrimary:true,pointerId:7,pointerType:'touch'}));
     return point;
    });
    const menu=page.getByLabel('メッセージの操作',{exact:true});
    await menu.waitFor();
    const box=await menu.boundingBox();
    assert.ok(box && box.x>=7 && box.x+box.width<=width-7);
    const outsideDistance=Math.max(box.y-press.clientY,press.clientY-box.y-box.height);
    assert.ok(outsideDistance>=10&&outsideDistance<=14);
    if(press.clientX+6+box.width<=width-8)assert.ok(Math.abs(box.x-press.clientX-6)<2);
    await message.evaluate((el,point)=>{
     const pointer={...point,bubbles:true,composed:true,isPrimary:true,pointerId:7,pointerType:'touch'};
     el.dispatchEvent(new PointerEvent('pointerup',pointer));
     el.dispatchEvent(new PointerEvent('contextmenu',{...pointer,clientX:0,clientY:0,cancelable:true}));
     el.dispatchEvent(new MouseEvent('click',{...point,clientX:point.clientX+26,bubbles:true,composed:true,detail:1}));
     el.closest('[role=log]').dispatchEvent(new Event('scroll'));
    },press);
    assert.deepEqual(await menu.boundingBox(),box);
    await menu.getByRole('button',{name:'返信',exact:true}).click();
    await menu.waitFor({state:'hidden'});
    await page.getByRole('button',{name:'返信を取り消す'}).click();
   }
   await page.evaluate(()=>{document.documentElement.style.zoom=''});
   const swipe=async (pointerType,dx,dy=0,type='pointerup')=>incoming.getByText('peer body').evaluate((el,args)=>{
    const {pointerType,dx,dy,type}=args;
    const init={bubbles:true,composed:true,pointerType,isPrimary:true,pointerId:1,clientX:140,clientY:160};
    el.closest('[role=log]').setPointerCapture=()=>{};
    el.dispatchEvent(new PointerEvent('pointerdown',init));
    el.dispatchEvent(new PointerEvent('pointermove',{...init,clientX:140+dx*.5,clientY:160+dy*.5}));
    el.dispatchEvent(new PointerEvent('lostpointercapture',init));
    el.dispatchEvent(new PointerEvent('pointermove',{...init,clientX:140+dx,clientY:160+dy}));
    const article=el.closest('article');
    const state=article.dataset.swiping,offset=article.style.getPropertyValue('--covo-swipe-x');
    const chip=article.querySelector('.covo-swipe-reply');
    const background=getComputedStyle(chip,'::before').backgroundColor;
    const bounds=chip.getBoundingClientRect(),moved=article.getBoundingClientRect();
    const onTrailingSide=dx>0?bounds.right<=moved.left:bounds.left>=moved.right;
    el.dispatchEvent(new PointerEvent(type,{...init,clientX:140+dx,clientY:160+dy}));
    return {state,offset,background,onTrailingSide};
   },{pointerType,dx,dy,type});
   await swipe('mouse',88);await swipe('touch',8,75);await swipe('touch',88,0,'pointercancel');
   assert.equal(await page.getByRole('button',{name:'返信を取り消す'}).count(),0);
   for(const dx of [-90,90]){
    const dragged=await swipe('touch',dx);
    assert.equal(dragged.state,'ready');
    assert.equal(Math.sign(parseFloat(dragged.offset)),Math.sign(dx));
    assert.equal(dragged.background,'rgb(37, 71, 113)');
    assert.ok(dragged.onTrailingSide);
    const cancel=page.locator('.covo-composer .covo-secure-reply button');
    await cancel.waitFor();
    await cancel.click();
   }
   if(engine===chromium&&width===1280){
    const session=await page.context().newCDPSession(page);
    try{
     const body=await incoming.getByText('peer body').boundingBox();
     const x=Math.round(body.x+18),y=Math.round(body.y+body.height/2);
     const touch=(type,offset)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:offset===undefined?[]:[{x:x+offset,y}]});
     await touch('touchStart',0);
     for(const dx of [14,32,52,74,90])await touch('touchMove',dx);
     assert.equal(await incoming.getAttribute('data-swiping'),'ready');
     await touch('touchEnd');
     const cancel=page.locator('.covo-composer .covo-secure-reply button');
     await cancel.waitFor();
     await cancel.click();
    }finally{await session.detach()}
   }
   const replyButton=page.locator('.covo-composer .covo-secure-reply button');
   await incoming.getByText('peer body').dblclick();
   await replyButton.waitFor();
   await replyButton.click();
   await swipe('touch',0);
   await incoming.getByText('peer body').dispatchEvent('dblclick');
   assert.equal(await replyButton.count(),0);
   const held=await incoming.getByText('peer body').evaluate(el=>{
    const rect=el.getBoundingClientRect(),x=rect.left+12,y=rect.top+8;
    el.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',isPrimary:true,pointerId:31,bubbles:true,composed:true,clientX:x,clientY:y}));
    return {x,y};
   });
   const touchMenu=page.getByLabel('メッセージの操作',{exact:true});
   await touchMenu.waitFor();
   const menuBounds=await touchMenu.boundingBox();
   assert.ok(Math.max(held.y-menuBounds.y-menuBounds.height,menuBounds.y-held.y)>=10);
   await page.mouse.click(5,55);
   await touchMenu.waitFor({state:'hidden'});
   const read=page.getByRole('button',{name:'既読',exact:true});
   const body=page.getByRole('log').getByText('hello',{exact:true});
   const ownHeading=page.locator('article[data-dm][data-mine=true] .covo-message-heading');
   await ownHeading.getByText('qa',{exact:true}).waitFor();
   assert.match(await ownHeading.locator('time').textContent(),/^\d{2}:\d{2}$/);
   assert.ok(await read.evaluate(el=>el.closest('.covo-receipted-content')!==null));
   const bottom=await composer.evaluate(el=>el.closest('form').getBoundingClientRect().bottom);
   await page.evaluate(()=>window.setFont(15,12));
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.querySelector('.covo-thread-surface').style.getPropertyValue('--covo-bottom-adjust')==='12px');
   assert.equal(Math.round(bottom-await composer.evaluate(el=>el.closest('form').getBoundingClientRect().bottom)),12);
   const avatar=incoming.locator('.covo-thread-avatar > button > div');
   const time=incoming.locator('time');
   const fontSize=el=>el.evaluate(node=>parseFloat(getComputedStyle(node).fontSize));
   const baseFont=await fontSize(time),baseAvatar=(await avatar.boundingBox()).width;
   await page.evaluate(()=>window.setFont(18));
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.querySelector('.covo-thread-surface').style.getPropertyValue('--covo-message-font')==='18px');
   assert.ok(await fontSize(time)>baseFont);
   assert.equal(await fontSize(read),await fontSize(time));
   assert.ok((await avatar.boundingBox()).width>baseAvatar);
   await page.evaluate(()=>window.setFont(15));
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.querySelector('.covo-thread-surface').style.getPropertyValue('--covo-message-font')==='15px');
   await body.waitFor();
   assert.ok(await body.evaluate(el=>{
    const receipt=el.closest('article')?.querySelector('.covo-read-receipt');
    if(!receipt)return false;
    const a=el.getBoundingClientRect(),b=receipt.getBoundingClientRect();
    return Math.abs(a.y+a.height/2-b.y-b.height/2)<24&&a.right<=b.x+1;
   }));
   await page.evaluate(()=>{window.fixtureAvatar='/covo.png';window.draw(true,false)});
   await incoming.getByRole('img',{name:'相手の表示名'}).waitFor();
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.querySelector('article[data-mine=false] img')?.naturalWidth>0);
   await page.getByRole("button",{name:"履歴のバックアップ"}).click();assert.ok(await page.evaluate(()=>window.backup));
   for(const key of ["Backspace","Delete"]){
    const field=page.getByRole("textbox",{name:"メッセージ",exact:true});
    await field.fill("ab");await field.press("ArrowLeft");
    await page.getByRole("button",{name:"絵文字とスタンプ"}).click();
    const category=page.locator(".covo-emoji-categories");await category.waitFor();
    assert.equal(await category.evaluate(e=>getComputedStyle(e).scrollbarWidth),"none");
    if(engine===chromium){await category.hover();await page.mouse.wheel(0,400);await page.waitForFunction(()=>document.querySelector("article > div[data-timeline]").shadowRoot.querySelector(".covo-emoji-categories").scrollLeft>0)}
    await page.locator("[data-emoji-choice]").first().click();
    const rich=page.locator("[data-covo-rich-draft]");
    if(engine===webkit){
     assert.match(await field.inputValue(),/^a.+b$/u);
     if(key==="Delete")await field.press("ArrowLeft");
     await field.press(key);assert.equal(await field.inputValue(),"ab");
    }else{
     await rich.waitFor();
     if(key==="Delete")await rich.press("ArrowLeft");
     await rich.press(key);
     assert.equal(await rich.locator("[data-covo-draft-emoji]").count(),0);assert.equal(await rich.textContent(),"ab");
    }
    await page.locator(".covo-send").click();
    await page.waitForFunction(()=>window.message==="ab");
   }
   await page.getByRole("button",{name:"絵文字とスタンプ"}).click();
   const library=page.locator('.covo-emoji-library-content');
   const libraryHeight=await library.evaluate(el=>el.clientHeight);
   const first=await page.locator('[data-emoji-choice]').first().getAttribute('aria-label');
   await library.evaluate(el=>{el.scrollTop=5000});
   await page.waitForFunction(name=>{
    const root=document.querySelector('article > div[data-timeline]').shadowRoot;
    return ![...root.querySelectorAll('[data-emoji-choice]')].some(el=>el.getAttribute('aria-label')===name);
   },first);
   assert.ok(await page.locator('[data-emoji-choice]').count()<100);
   await page.getByRole('button',{name:'最近使った項目'}).click();
   assert.equal((await library.boundingBox()).height,libraryHeight);
   await page.getByRole('button',{name:'選択を閉じる'}).click();
   await page.evaluate(()=>{window.failSend=true});
   const field=page.getByRole("textbox",{name:"メッセージ",exact:true});
   await field.fill("応答前に表示する本文");
   await page.locator(".covo-send").click();
   await page.getByRole("log").getByText("応答前に表示する本文").waitFor();
   await field.fill("続けて送る本文");
   await page.locator(".covo-send").click();
   await page.getByRole("log").getByText("続けて送る本文").waitFor();
   assert.equal(await page.evaluate(()=>window.message),"応答前に表示する本文");
   await page.evaluate(()=>{window.failSend=false;window.releaseSend()});
   await page.waitForFunction(()=>window.message==="続けて送る本文");
   await page.getByRole("log").getByText("応答前に表示する本文").waitFor({state:"hidden"});
   await page.getByText("送信できませんでした。接続と送信状況を確認してください。").waitFor();
   const received=page.getByRole('log').locator('article[id="next-row"]');
   const openMenu=async()=>{
    await received.click({button:'right'});
    await page.getByLabel('メッセージの操作',{exact:true}).waitFor();
   };
   await page.evaluate(()=>window.addEventListener('next-system-notice',event=>{window.latestNotice=event.detail}));
   await openMenu();
   await page.getByRole('button',{name:'👍 でリアクション'}).click();
   const reaction=page.getByRole('button',{name:'👍 1件'});
   await reaction.waitFor();
   await page.evaluate(()=>window.finishReaction(false));
   await reaction.waitFor({state:'hidden'});
   await page.waitForFunction(message=>window.latestNotice?.uid==='qa'&&window.latestNotice?.message===message,'リアクションを更新できませんでした。');
   assert.equal(await page.getByText('リアクションを更新できませんでした。').count(),0);
   await openMenu();
   const recall=page.getByRole('button',{name:'送信を取り消す',exact:true});
   await recall.first().waitFor();
   assert.equal(await recall.count(),1);
   await recall.click();
   const confirmation=page.getByRole('dialog',{name:'送信を取り消しますか？'});
   const cancel=await confirmation.getByRole('button',{name:'キャンセル'}).boundingBox();
   const confirm=await confirmation.getByRole('button',{name:'送信を取り消す'}).boundingBox();
   assert.ok(Math.abs(cancel.y-confirm.y)<5);
   await confirmation.getByRole('button',{name:'送信を取り消す'}).click();
   await received.waitFor({state:'hidden'});
   await page.evaluate(()=>window.finishRecall(false));
   await received.waitFor();
   await page.waitForFunction(message=>window.latestNotice?.uid==='qa'&&window.latestNotice?.message===message,'送信を取り消せませんでした。');
   assert.equal(await page.getByText('送信を取り消せませんでした。').count(),0);
   if(engine===chromium){
    const rect=await received.boundingBox();
    await received.dispatchEvent('pointerdown',{composed:true,bubbles:true,isPrimary:true,pointerType:'touch',clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2});
    await page.getByLabel('メッセージの操作',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
   }
   for(const direct of [true,false]){
    await page.evaluate(d=>window.draw(d,true),direct);
    await page.getByRole("button",{name:/復号できませんでした/}).click();
    const alert=page.getByRole("dialog",{name:"復号エラーの詳細"});
    await alert.getByText("decrypt-failed",{exact:true}).waitFor();
    assert.equal(await alert.evaluate(e=>e.scrollWidth<=e.clientWidth),true);
    await page.evaluate(()=>{window.failReport=true});
    const reportButton=alert.getByRole("button",{name:"診断情報を運営に送る"});
    await reportButton.click();
    await alert.getByText("送信できませんでした。もう一度お試しください。").waitFor();
    await reportButton.click();
    await alert.getByText("運営に診断情報を送りました。").waitFor();
    const sent=await page.evaluate(()=>window.sent);
    assert.deepEqual(sent.report.errors.map(r=>[r.source,r.code]),[["crypto","decrypt-failed"]]);
    assert.ok(sent.report.environment.os);assert.doesNotMatch(JSON.stringify(sent),/hello|会話/);
    await alert.getByRole("button",{name:"閉じる",exact:true}).click();
    if(width===1280)await verifyAttachments(page,engine===chromium);
   }
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const canvas=document.createElement('canvas');canvas.width=16;canvas.height=16;
    window.previewRequests=[];
    const original=()=>{window.previewRequests.push('original');return new Promise(resolve=>canvas.toBlob(resolve,'image/png'))};
    host.renderThread({direct:false,title:'一般',uid:'qa',me:'qa',room:'preview-retry',waiting:false,locked:false,
     observer:new IntersectionObserver(()=>{}),rows:[
      ...[1,2].map(seq=>({id:'same-minute-'+seq,actor:'qa',name:'表示名',mine:true,body:'本文 '+seq,seq,posted:1766801100,read:[],likes:[]})),
      {id:'preview-retry',actor:'member',name:'相手の表示名',mine:false,body:'fallback.png',seq:3,posted:1766801100,read:[],likes:[],
       thumbnail:()=>{window.previewRequests.push('thumbnail');return new Promise(resolve=>{
        window.releaseThumbnail=()=>resolve(new Blob(['invalid image'],{type:'image/png'}));
       })},
       open:original}
     ]});
   });
   const imageFallback=page.getByRole('button',{name:'プレビュー fallback.png'});
   await imageFallback.waitFor();
   await imageFallback.scrollIntoViewIfNeeded();
   assert.equal(await imageFallback.textContent(),'');
   await page.waitForFunction(()=>typeof window.releaseThumbnail==='function');
   await page.locator('.covo-inline-image[aria-busy=true]').waitFor();
   assert.equal(await imageFallback.textContent(),'');
   await page.evaluate(()=>window.releaseThumbnail());
   await page.locator('.covo-inline-image[data-ready=true] img[alt="fallback.png"]').waitFor({timeout:8000});
   assert.deepEqual(await page.evaluate(()=>window.previewRequests),['thumbnail','original']);
   assert.equal(await page.getByText('fallback.png',{exact:true}).count(),0);
   assert.equal(await page.getByRole('log').locator('time').count(),3);
   assert.ok(await imageFallback.evaluate(image=>{
    const heading=image.closest('article').querySelector('.covo-message-heading');
    const author=heading.querySelector('.covo-message-author').getBoundingClientRect();
    const time=heading.querySelector('time').getBoundingClientRect();
    return time.left>=author.right&&time.top<author.bottom&&time.bottom>author.top;
   }));
   if(width===1280){
    await imageFallback.hover();
    await page.mouse.wheel(0,-120);
    await page.waitForFunction(()=>{
     const img=document.querySelector('[data-timeline]').shadowRoot.querySelector('img[alt="fallback.png"]');
     return new DOMMatrix(getComputedStyle(img).transform).a>1.05;
    });
   }
   await imageFallback.click();
   const imageDialog=page.getByRole('dialog',{name:'fallback.png'});
   await imageDialog.getByRole('heading',{name:'fallback.png'}).waitFor();
   await imageDialog.locator('.covo-image-zoom').evaluate(el=>{
    const bounds=el.getBoundingClientRect();
    el.setPointerCapture=()=>{};
    for(const [type,offset] of [['pointerdown',0],['pointermove',80],['pointerup',80]])el.dispatchEvent(new PointerEvent(type,{
     bubbles:true,pointerId:34,button:0,isPrimary:true,pointerType:'touch',clientX:bounds.left+bounds.width/2+offset,clientY:bounds.top+50
    }));
   });
   assert.equal(await page.getByRole('button',{name:'返信を取り消す'}).count(),0);
   const closeImage=imageDialog.getByRole('button',{name:'プレビューを閉じる'});
   const saveImage=imageDialog.getByRole('link',{name:'表示中のファイルを保存'});
   const zoomArea=imageDialog.locator('.covo-image-zoom');
   const zoomImage=zoomArea.locator('img');
   await zoomImage.evaluate(img=>img.decode());
   await zoomImage.click();
   assert.ok(await imageDialog.isVisible());
   const saveStyle=await saveImage.evaluate(el=>getComputedStyle(el).backgroundColor);
   assert.equal(saveStyle,await closeImage.evaluate(el=>getComputedStyle(el).backgroundColor));
   assert.notEqual(saveStyle,'rgba(0, 0, 0, 0)');
   const closeBox=await closeImage.boundingBox(),saveBox=await saveImage.boundingBox();
   assert.ok(closeBox.x-saveBox.x-saveBox.width>=10);
   const download=page.waitForEvent('download');
   await saveImage.click();
   assert.equal((await download).suggestedFilename(),'fallback.png');
   assert.ok(await imageDialog.isVisible());
   const blank={x:4,y:4};
   if(width===1280)await zoomArea.tap({position:blank});
   else await zoomArea.click({position:blank});
   await imageDialog.waitFor({state:'hidden'});
   assert.equal(await imageFallback.evaluate(el=>getComputedStyle(el).outlineStyle),'none');
   await page.evaluate(()=>window.setTheme('light'));
   await page.locator('.covo-thread-surface[data-theme=light]').waitFor();
   await imageFallback.click();
   assert.equal(await imageDialog.evaluate(el=>getComputedStyle(el).color),'rgb(39, 50, 65)');
   assert.equal(await imageDialog.evaluate(el=>getComputedStyle(el,'::backdrop').backgroundColor),'rgba(239, 242, 247, 0.96)');
   await closeImage.click();
   await imageDialog.waitFor({state:'hidden'});
   await page.evaluate(()=>window.setTheme('ash'));
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=24;
    window.revisitFetches=0;
    const rows=Array.from({length:105},(_,index)=>({
     id:'revisit-'+index,name:'qa',mine:true,body:'履歴 '+index,seq:index+1,read:[],likes:[],
    }));
    Object.assign(rows.at(-1),{body:'revisit.png',open:async()=>{
     window.revisitFetches++;
     return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    }});
    host.renderThread({room:'image-revisit',direct:false,title:'一般',uid:'qa',me:'qa',rows,
     observer:new IntersectionObserver(()=>{}),waiting:false,locked:false});
   });
   const revisit=page.getByRole('button',{name:'プレビュー revisit.png'});
   await revisit.locator('img').waitFor();
   const awayStart=await page.evaluate(()=>performance.now());
   await page.getByRole('log').evaluate(el=>{el.scrollTop=0});
   await revisit.waitFor({state:'detached'});
   await page.getByRole('button',{name:'最新のメッセージへ'}).click();
   await revisit.locator('img').waitFor();
   const revisitMetrics=await page.evaluate(start=>({requests:window.revisitFetches,ms:Math.round(performance.now()-start)}),awayStart);
   assert.equal(revisitMetrics.requests,1);
   console.log('image revisit',engine.name(),width,revisitMetrics);
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=24;
    window.retryImageFetches=0;
    const open=async()=>{
     if(++window.retryImageFetches===1)throw Error('offline');
     return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    };
    host.renderThread({room:'image-retry',direct:true,title:'相手',uid:'qa',me:'qa',observer:new IntersectionObserver(()=>{}),
     waiting:false,locked:false,rows:[{id:'revisit-104',name:'qa',mine:true,body:'revisit.png',seq:1,read:[],likes:[],open}]});
   });
   const retryImage=page.getByRole('button',{name:'再試行',exact:true});
   await retryImage.waitFor();
   assert.equal(await revisit.isDisabled(),true);
   assert.equal(await revisit.textContent(),'');
   await retryImage.click();
   const retryViewer=page.getByRole('dialog',{name:'revisit.png'});
   await retryViewer.getByRole('img',{name:'revisit.png'}).waitFor();
   assert.equal(await page.evaluate(()=>window.retryImageFetches),2);
   await retryViewer.getByRole('button',{name:'プレビューを閉じる'}).click();
   await retryViewer.waitFor({state:'hidden'});
   if(width===375){
    await page.evaluate(()=>{
     const host=document.querySelector('#log');
     const canvas=document.createElement('canvas');canvas.width=canvas.height=24;
     const png=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
     window.originalFetches=0;
     host.renderThread({room:'bad-original',direct:true,title:'相手',uid:'qa',me:'qa',observer:new IntersectionObserver(()=>{}),
      waiting:false,locked:false,rows:[{id:'bad-original',name:'qa',mine:true,body:'original.png',seq:1,read:[],likes:[],
       thumbnail:png,open:async()=>++window.originalFetches===1?new Blob(['invalid image'],{type:'image/png'}):png()}]});
    });
    const tile=page.getByRole('button',{name:'プレビュー original.png'});
    await tile.locator('img').waitFor();
    await tile.click();
    await retryImage.waitFor({state:'visible',timeout:3000});
    const viewer=page.getByRole('dialog',{name:'original.png'});
    await viewer.waitFor({state:'hidden'});
    await retryImage.click();
    await viewer.getByRole('img',{name:'original.png'}).evaluate(img=>img.decode());
    await viewer.getByRole('button',{name:'プレビューを閉じる'}).click();
    await viewer.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.originalFetches),2);
    await page.evaluate(()=>{
     const host=document.querySelector('#log');
     const canvas=document.createElement('canvas');canvas.width=canvas.height=16;
     window.reconnectFetches=0;
     const open=async()=>{
      if(++window.reconnectFetches===1)throw Error('network disconnected');
      return new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
     };
     host.renderThread({room:'image-reconnect',direct:false,title:'一般',uid:'qa',me:'qa',observer:new IntersectionObserver(()=>{}),
      waiting:false,locked:false,rows:[{id:'image-reconnect',name:'qa',mine:true,body:'reconnect.png',seq:1,read:[],likes:[],open}]});
    });
    await retryImage.waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    const recovered=page.getByRole('button',{name:'プレビュー reconnect.png'});
    await recovered.locator('img').evaluate(img=>img.decode());
    await retryImage.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.reconnectFetches),2);
   }
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const rows=Array.from({length:62},(_,i)=>({id:'resume-'+i,actor:'peer',name:'相手',mine:false,body:'復帰 '+i,seq:i+1,posted:1766801100+i,read:[],likes:[]}));
    const model={direct:false,title:'一般',uid:'qa',me:'qa',room:'resume-latest',readThrough:3,waiting:false,locked:false,rows,
     observer:new IntersectionObserver(()=>{})};
    localStorage.setItem('covo.read.v1.'+JSON.stringify(['qa',model.room]),JSON.stringify({ids:['withdrawn'],seq:62}));
    window.openUnread=()=>host.renderThread({...model,room:'resume-unread',readThrough:46});
    host.renderThread(model);
   });
   const log=page.getByRole('log');
   await log.getByText('復帰 61',{exact:true}).waitFor();
   await page.waitForFunction(()=>{
    const log=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return log.scrollTop>0&&log.scrollHeight-log.clientHeight-log.scrollTop<4;
   });
   assert.equal(await log.getByRole('button',{name:/過去のメッセージ/}).count(),0);
   await log.evaluate(el=>{el.dispatchEvent(new WheelEvent('wheel',{deltaY:-30}));el.scrollTop-=30});
   await page.waitForFunction(()=>document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]').hasAttribute('data-scrollbar-active'));
   const scrollBox=await log.boundingBox();
   await page.mouse.move(scrollBox.x+scrollBox.width-3,scrollBox.y+50);
   await log.evaluate(el=>el.scrollTop=el.scrollHeight);
   await page.mouse.move(scrollBox.x+30,scrollBox.y+50);
   await page.waitForFunction(()=>!document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]').hasAttribute('data-scrollbar-active'));
   assert.equal(await log.getByRole('separator',{name:'新規メッセージ'}).count(),0);
   await page.waitForFunction(()=>{
    const el=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return el.scrollHeight-el.clientHeight-el.scrollTop<4;
   });
   await log.getByText('復帰 61',{exact:true}).evaluate(el=>{el.style.minHeight='300px'});
   await page.waitForFunction(()=>{
    const log=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return log.scrollHeight-log.clientHeight-log.scrollTop<4;
   });
   await page.evaluate(()=>window.openUnread());
   await log.getByRole('separator',{name:'新規メッセージ'}).waitFor();
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const batch=(from,n)=>Array.from({length:n},(_,i)=>({id:'page-'+(from+i),actor:'peer',name:'相手',mine:false,body:'履歴 '+(from+i),seq:from+i,posted:1766801100+(from+i)*62,read:[],likes:[]}));
    const first=batch(31,30),earlier=batch(1,30);
    const model={direct:false,title:'一般',uid:'qa',me:'qa',room:'automatic-history',readThrough:60,waiting:false,locked:false,observer:new IntersectionObserver(()=>{})};
    window.historyLoads=0;
    const older={cursor:31,load:()=>{
     window.historyLoads++;
     return new Promise(resolve=>{window.finishOlder=()=>{host.renderThread({...model,rows:[...earlier,...first]});resolve(true)}});
    }};
    host.renderThread({...model,older,rows:first});
   });
   await log.getByText('履歴 60',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.historyLoads),0);
   await log.evaluate(el=>{el.scrollTop=Math.round(el.clientHeight*.45)});
   await page.waitForFunction(()=>window.historyLoads===1);
   const anchored=await log.evaluate(el=>{
    const top=el.getBoundingClientRect().top;
    const row=Array.from(el.querySelectorAll('[data-chat-row]')).find(row=>row.getBoundingClientRect().bottom>top);
    return {id:row.dataset.chatRow,top:row.getBoundingClientRect().top-top,scrollTop:el.scrollTop};
   });
   assert.ok(anchored.scrollTop>0);
   await page.setViewportSize({width,height:720});
   assert.equal(await page.evaluate(()=>window.historyLoads),1);
   const resizedTop=await log.evaluate(async(el,id)=>{
    const row=el.querySelector('[data-chat-row="'+id+'"]');
    const position=()=>row.getBoundingClientRect().top-el.getBoundingClientRect().top;
    let previous=position(),stable=0;
    for(let frame=0;frame<20;frame++){
     await new Promise(resolve=>requestAnimationFrame(resolve));
     const current=position();
     stable=Math.abs(current-previous)<.5?stable+1:0;
     if(stable===3)return current;
     previous=current;
    }
    throw Error('The resized history did not settle before the next page arrived');
   },anchored.id);
   await page.evaluate(()=>window.finishOlder());
   await log.locator('[data-chat-row="page-30"]').waitFor();
   await log.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const result=await log.evaluate((el,anchor)=>{
    const rect=el.querySelector('[data-chat-row="'+anchor.id+'"]').getBoundingClientRect();
    const viewport=el.getBoundingClientRect();
    return {delta:rect.top-viewport.top-anchor.top,scroll:el.scrollTop,zoom:el.currentCSSZoom,scale:viewport.height/el.offsetHeight};
   },{...anchored,top:resizedTop});
   assert.ok(Math.abs(result.delta)<=4,JSON.stringify({browser:engine.name(),width,before:anchored,resizedTop,result}));
   assert.equal(await page.evaluate(()=>window.historyLoads),1);
   await log.getByText('これより前のメッセージはありません',{exact:true}).waitFor();
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const rows=Array.from({length:30},(_,i)=>({id:'retry-'+i,actor:'peer',name:'相手',mine:false,body:'再試行 '+i,seq:i+31,posted:1766801100+i,read:[],likes:[]}));
    const base={direct:false,title:'一般',uid:'qa',me:'qa',room:'history-failure',readThrough:60,waiting:false,locked:false,rows,observer:new IntersectionObserver(()=>{})};
    window.retryCalls=0;
    const older={cursor:31,load:async()=>{
     if(++window.retryCalls===1)return false;
     host.renderThread({...base,older:undefined});return true;
    }};
    window.restoreOlder=()=>host.renderThread({...base,older});
    window.restoreOlder();
   });
   await log.getByText('再試行 29',{exact:true}).waitFor();
   await log.evaluate(el=>{el.scrollTop=0});
   const retryHistory=log.getByRole('button',{name:'過去のメッセージの読み込みを再試行'});
   await retryHistory.waitFor();
   assert.equal(await page.evaluate(()=>window.retryCalls),1);
   await retryHistory.click();
   await log.getByText('これより前のメッセージはありません',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.retryCalls),2);
   await page.evaluate(()=>window.restoreOlder());
   await log.evaluate(el=>{el.scrollTop=0});
   await page.waitForFunction(()=>window.retryCalls===3);
   await page.setViewportSize({width,height:800});
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const canvas=document.createElement('canvas');canvas.width=10;canvas.height=10;
    const batch='12345678-1234-1234-1234-123456789abc';
    const rows=[31,32].map(seq=>({id:'read-album-'+seq,actor:'peer',name:'相手',mine:false,body:seq+'.png',batch,seq,
     posted:1766801100,read:[],likes:[],open:()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'))}));
    const room='read-album';
    host.renderThread({direct:false,title:'写真',uid:'qa',me:'qa',room,waiting:false,locked:false,rows,observer:new IntersectionObserver(()=>{})});
   });
   await log.locator('.covo-attachment-album').waitFor();
   await page.waitForFunction(()=>{
    const saved=JSON.parse(localStorage.getItem('covo.read.v1.'+JSON.stringify(['qa','read-album']))||'null');
    return saved?.seq===32;
   });
   const literal='<strong data-covo-literal>タグ付きの文字</strong> <script type="text/plain">文字として扱う</script>';
   await page.evaluate(text=>{
    const host=document.querySelector('#log');
    const model={direct:false,title:'一般',uid:'qa',me:'qa',room:'literal-html',waiting:false,locked:false,observer:new IntersectionObserver(()=>{}),send:async()=>true};
    host.renderThread({...model,rows:[
      {id:'html-source',actor:'peer',name:'相手',mine:false,body:text,seq:1,posted:1766801100,read:[],likes:[]},
      {id:'html-reply',actor:'qa',name:'自分',mine:true,body:'返信',reply:'html-source',seq:2,posted:1766801102,read:[],likes:[]},
      {id:'current-send',name:'自分',mine:true,body:'送信前',pending:true,seq:0,read:[],likes:[]}
    ]});
   },literal);
   await log.locator('#next-html-source').getByText(literal,{exact:true}).waitFor();
   assert.ok((await log.locator('.covo-reply-reference').textContent()).includes('<strong data-covo-literal>'));
   assert.equal(await log.locator('[data-covo-literal],script').count(),0);
   const sending=log.locator('#next-current-send .covo-thread-meta').getByText('送信中',{exact:true});
   await sending.waitFor();
   assert.equal(await sending.evaluate(el=>getComputedStyle(el).fontSize),await log.locator('#next-html-reply time').evaluate(el=>getComputedStyle(el).fontSize));
   await page.evaluate(()=>{
    const host=document.querySelector('#log');
    const model={direct:true,title:'会話',uid:'qa',me:'qa',room:'attachment-abort',waiting:false,locked:false,
     observer:new IntersectionObserver(()=>{})};
    window.clearMedia=()=>host.renderThread({...model,rows:[]});
    host.renderThread({...model,rows:[{id:'audio',name:'qa',mine:true,body:'音声.mp3',seq:1,read:[],likes:[],open:signal=>{
     window.mediaStarted=true;
     return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{
      window.mediaAborted=true;
      reject(signal.reason);
     },{once:true}));
    }}]});
   });
   const preview=page.getByRole('button',{name:'プレビュー 音声.mp3'});
   await preview.waitFor();
   assert.equal(await page.evaluate(()=>window.mediaStarted),undefined);
   await preview.click();
   await page.waitForFunction(()=>window.mediaStarted===true);
   await page.evaluate(()=>window.clearMedia());
   await page.waitForFunction(()=>window.mediaAborted===true);
   await preview.waitFor({state:'hidden'});
   await page.setViewportSize({width,height:320});
   await page.evaluate(()=>{
    const log=document.querySelector('#log');
    const today=new Date();
    today.setHours(12,0,0,0);
    const yesterday=new Date(today);
    yesterday.setDate(today.getDate()-1);
    const rows=Array.from({length:26},(_,i)=>({id:'history-'+i,name:'qa',mine:false,body:'History '+i,seq:i+1,posted:(i>=13?+today:+yesterday)/1000,read:[],likes:[]}));
    window.drawDates=direct=>log.renderThread({direct,title:'履歴',uid:'qa',me:'qa',room:'two dates '+direct,waiting:false,locked:false,rows,observer:new IntersectionObserver(()=>{})});
    window.drawDates(true);
   });
   const history=page.getByRole('log');
   await history.getByText('History 2',{exact:true}).waitFor();
   assert.equal(await history.locator('.covo-day-divider').count(),2);
   assert.equal(await history.locator('article[data-grouped]').count(),24);
   const rowGap=selector=>history.locator(selector).first().evaluate(el=>parseFloat(getComputedStyle(el).paddingBottom));
   assert.ok(await rowGap('[data-chat-row]:has(> .covo-thread-entry:not([data-continuation]))')>
    await rowGap('[data-chat-row]:has(> [data-continuation="peer"])'));
   const days=await history.locator('.covo-day-divider').allTextContents();
   assert.deepEqual(days,['昨日','今日']);
   const centered=await history.locator('.covo-day-divider span').first().evaluate(el=>{
    const range=document.createRange();range.selectNodeContents(el);
    const text=range.getBoundingClientRect(),pill=el.getBoundingClientRect();
    return Math.abs((pill.left+pill.right-text.left-text.right)/2)<=1;
   });
   assert.ok(centered);
   const getDay=async(index,label)=>{
    const chip=page.locator('.covo-scroll-day[data-visible]').getByText(label,{exact:true});
    for(let attempt=0;attempt<6;attempt++){
     await history.evaluate(async(el,index)=>{
      const row=el.querySelector('#next-history-'+index);
      el.dispatchEvent(new WheelEvent('wheel',{deltaY:1}));
      el.scrollTop+=row.getBoundingClientRect().top-el.getBoundingClientRect().top+2;
      el.dispatchEvent(new Event('scroll'));
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     },index);
     if(await chip.isVisible())return;
    }
    await chip.waitFor({timeout:3000});
   };
   for(const direct of [true,false]){
    if(!direct)await page.evaluate(()=>window.drawDates(false));
    await getDay(3,days[0]);
    const handoff=gap=>history.evaluate(async (el,gap)=>{
     const day=el.querySelectorAll('.covo-day-divider span')[1];
     const header=el.parentElement.querySelector('.covo-scroll-day');
     el.dispatchEvent(new WheelEvent('wheel',{deltaY:1}));
     el.scrollTop+=day.getBoundingClientRect().top-header.getBoundingClientRect().top-gap;
     el.dispatchEvent(new Event('scroll'));
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     const incoming=day.getBoundingClientRect(),floating=header.firstElementChild.getBoundingClientRect();
     return {text:header.textContent,center:(incoming.left+incoming.right-floating.left-floating.right)/2,
      gap:incoming.top-floating.bottom,height:incoming.height,docked:day.hasAttribute('data-day-docked')};
    },gap);
    const beforePush=await handoff(48);
    assert.ok(beforePush.gap>beforePush.height*0.4);
    const approaching=await handoff(25);
    assert.equal(approaching.text,'昨日');
    assert.ok(Math.abs(approaching.center)<=1,JSON.stringify(approaching));
    assert.ok(Math.abs(approaching.gap-approaching.height*3/7)<=1,JSON.stringify(approaching));
    const crossed=await handoff(-4);
    assert.equal(crossed.text,'今日');
    assert.ok(crossed.docked&&Math.abs(crossed.center)<=1,JSON.stringify(crossed));
    const reversed=await handoff(10);
    assert.equal(reversed.text,'昨日');
    assert.ok(!reversed.docked&&Math.abs(reversed.gap-reversed.height*3/7)<=1,JSON.stringify(reversed));
    await getDay(15,days[1]);
   }
   await page.locator('.covo-scroll-day[data-visible]').waitFor({state:'detached'});
   for(let i=0;i<4;i++){
    assert.ok(await history.evaluate(async el=>{
     el.dispatchEvent(new Event('scroll'));
     await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
     return !el.closest('.covo-view').querySelector('.covo-scroll-day[data-visible]');
    }));
   }
   await page.setViewportSize({width,height:800});
   await page.evaluate(()=>{window.includeReply=true;window.draw(true,false)});
   for(const bubble of [false,true]){
    await page.evaluate(bubble=>window.setFont(15,0,bubble),bubble);
    const layout=page.locator(bubble?'.covo-thread-surface[data-bubbles]':'.covo-thread-surface:not([data-bubbles])');
    const quote=layout.locator('#next-answer button.covo-reply-reference');
    const body=layout.locator('#next-answer .covo-message-body');
    const [referenceRect,bodyRect]=await Promise.all([quote.boundingBox(),body.boundingBox()]);
    assert.ok(referenceRect&&bodyRect&&referenceRect.y+referenceRect.height<=bodyRect.y);
    assert.equal(await quote.locator('.covo-reply-author').textContent(),'qa');
    assert.equal(await quote.locator('.covo-reply-preview').textContent(),'quote target');
    const image=quote.locator('.covo-reply-avatar img');
    await image.waitFor();
    assert.equal(await image.getAttribute('src'),'/covo.png');
    const aligned=await quote.evaluate(el=>{
     const center=node=>{const rect=node.getBoundingClientRect();return rect.top+rect.height/2};
     return Math.abs(center(el.querySelector('.covo-reply-avatar'))-center(el.querySelector('.covo-reply-author')))<=1;
    });
    assert.ok(aligned);
    assert.equal(await quote.evaluate(el=>getComputedStyle(el.closest('[data-chat-row]')).paddingBottom),bubble?'3px':'16px');
    assert.equal(await layout.locator('.covo-pin-marker').count(),0);
    if(width===375){
     const style=await quote.evaluate(el=>getComputedStyle(el).backgroundColor);
     await quote.hover();
     assert.equal(await quote.evaluate(el=>getComputedStyle(el,'::before').borderTopColor),'rgb(149, 199, 255)');
     assert.equal(await quote.evaluate(el=>getComputedStyle(el).backgroundColor),style);
    }
    const target=layout.locator('#next-reference');
    const row=target.locator('[data-id="reference"]');
    if(bubble){
     await layout.locator('[role=log]').evaluate(log=>Promise.allSettled(log.getAnimations({subtree:true}).filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished)));
     const bounds=await layout.locator('[role=log]').evaluate(log=>{
      const rect=log.getBoundingClientRect();
      const peer=log.querySelector('#next-answer .covo-thread-profile-trigger').getBoundingClientRect();
      const own=log.querySelector('#next-reference .covo-message-body').getBoundingClientRect();
      return {start:peer.left-rect.left,end:rect.right-own.right,client:log.clientWidth,scroll:log.scrollWidth};
     });
     assert.ok(bounds.start>=8&&bounds.start<=18&&bounds.end>=10&&bounds.end<=20,JSON.stringify(bounds));
     assert.equal(bounds.client,bounds.scroll);
     const [normal,selected]=await target.evaluate(el=>{
      const body=el.querySelector('.covo-message-body');
      body.style.transition='none';
      const normal=getComputedStyle(body).backgroundColor;
      el.dataset.menuSelected='';
      const selected=getComputedStyle(body).backgroundColor;
      delete el.dataset.menuSelected;
      body.style.removeProperty('transition');
      return [normal,selected];
     });
     assert.notEqual(selected,normal);
    }
    await quote.click();
    assert.ok(await target.evaluate(el=>el.getRootNode().activeElement===el));
    if(bubble)assert.deepEqual(await row.evaluate(el=>
     el.getAnimations().filter(animation=>animation.id==='covo-bubble-jump').map(({effect})=>[
      effect.getTiming().duration,effect.getKeyframes().map(frame=>frame.transform)])),
     [[1000,['translateX(0px)','translateX(-7px)','translateX(6px)','translateX(-4px)','translateX(3px)','translateX(0px)']]]);
   }
   await checkJumps(page,log,width);
   await page.close();console.log(engine.name(),width,"safe area, timestamps, date overlay, swipe, composer and attachments");

  }
 }finally{await browser.close()}
}

async function verifyAttachments(page,videoSupport){
 const image=Buffer.from(await page.evaluate(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=1200;canvas.height=650;
  const ctx=canvas.getContext('2d');
  for(let y=0;y<650;y+=2)for(let x=0;x<1200;x+=2){
   ctx.fillStyle='rgb('+((x*y)%255)+','+((x+y)%255)+','+((y*31+x)%255)+')';
   ctx.fillRect(x,y,2,2);
  }
  return canvas.toDataURL('image/png').split(',')[1];
 }), 'base64');
 const wave=Buffer.alloc(44+96_000);
 wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);
 wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);
 wave.writeUInt32LE(48_000,24);wave.writeUInt32LE(96_000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);
 wave.write('data',36);wave.writeUInt32LE(96_000,40);
 for(let n=0;n<48_000;n++)wave.writeInt16LE(Math.round(1000*Math.sin(n/17)),44+n*2);
 const inputs=[
  {name:'chart.png',mimeType:'image/png',buffer:Buffer.concat([image,Buffer.alloc(512*1024)])},
  {name:'signal.wav',mimeType:'audio/wav',buffer:wave},
 ];
 if(videoSupport&&!videoSource){
  const bytes=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
   const ctx=canvas.getContext('2d'),motion=canvas.captureStream(30);
   const audio=new AudioContext(),destination=audio.createMediaStreamDestination();
   const tone=audio.createOscillator(),volume=audio.createGain();
   volume.gain.value=.02;tone.frequency.value=440;tone.connect(volume).connect(destination);
   await audio.resume();tone.start();
   motion.addTrack(destination.stream.getAudioTracks()[0]);
   const rec=new MediaRecorder(motion,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:8_000_000});
   const parts=[];
   rec.ondataavailable=e=>parts.push(e.data);
   const done=new Promise(resolve=>rec.onstop=resolve);
   let seed=1;
   const paint=setInterval(()=>{
    const frame=ctx.createImageData(640,360);
    for(let i=0;i<frame.data.length;i+=4){
     seed=(Math.imul(1664525,seed)+1013904223)|0;
     frame.data[i]=(seed>>>24);frame.data[i+1]=(seed>>>16)&255;frame.data[i+2]=(seed>>>8)&255;frame.data[i+3]=255;
    }
    ctx.putImageData(frame,0,0);
   },34);
   rec.start();await new Promise(resolve=>setTimeout(resolve,1250));rec.stop();await done;
   clearInterval(paint);motion.getTracks().forEach(track=>track.stop());tone.stop();await audio.close();
   return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
  });
  videoSource=Buffer.from(bytes);
 }
 inputs.push({name:'motion.webm',mimeType:'video/webm',buffer:videoSource});
 const pick=page.locator('input[type=file][multiple]').last();
 const quality=page.getByRole('button',{name:'添付の画質'});
 const send=async(original)=>{
  await page.evaluate(()=>{window.attachments=null});
  await pick.setInputFiles(inputs);
  await quality.waitFor();
  assert.match(await quality.innerText(),/容量を抑える/);
  await quality.click();
  const menu=page.getByRole('group',{name:'添付の画質を選択'});
  assert.deepEqual(await menu.getByRole('button').allTextContents(),['容量を抑える','オリジナル']);
  assert.ok((await menu.boundingBox()).y<(await quality.boundingBox()).y);
  await menu.getByRole('button',{name:original?'オリジナル':'容量を抑える',exact:true}).click();
  await page.locator('.covo-send').click();
  await page.waitForFunction(()=>window.attachments?.length>0);
  await quality.waitFor({state:'hidden'});
  return page.evaluate(()=>window.attachments);
 };
 assert.deepEqual(await page.getByRole('button',{name:'添付の画質'}).count(),0);
 const original=await send(true);
 const {createHash}=await import('node:crypto');
 assert.deepEqual(original.map(({name,size,sha})=>[name,size,sha]),inputs.map(f=>[f.name,f.buffer.length,[...createHash('sha256').update(f.buffer).digest()].join(',')]));
 const compressed=await send(false);
 assert.ok(compressed[0].size<original[0].size);
 if(videoSupport){
  assert.ok(compressed[1].size<original[1].size,'Chromium audio compressed');
  assert.ok(compressed[2].size<original[2].size,'Chromium video compressed');
  assert.deepEqual(await page.evaluate(async()=>{
   const video=document.createElement('video');
   const url=URL.createObjectURL(window.files[2]);
   video.muted=true;
   try{
    await new Promise((resolve,reject)=>{video.oncanplay=resolve;video.onerror=reject;video.src=url;});
    const stream=video.captureStream();
    const tracks=[stream.getVideoTracks().length,stream.getAudioTracks().length];
    stream.getTracks().forEach(track=>track.stop());
    return tracks;
   }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url)}
  }),[1,1]);

 }else{
  assert.equal(compressed[1].sha,original[1].sha);
  assert.equal(compressed[2].sha,original[2].sha);
  await page.getByText('圧縮できなかったファイルはオリジナルで送信しました。').waitFor();
 }
 if(videoSupport){
  const files=Array.from({length:6},(_,index)=>({name:'sample-'+index+'.txt',mimeType:'text/plain',buffer:Buffer.from('attachment')}));
  await pick.setInputFiles([files[0],{name:'empty.txt',mimeType:'text/plain',buffer:Buffer.alloc(0)}]);
  await page.getByText('空のファイルや48 MiBを超えるファイルは添付できません。').waitFor();
  assert.equal(await page.locator('.covo-draft-attachment').count(),1);
  await pick.setInputFiles(files.slice(1));
  await page.getByText('一度に添付できるファイルは5件までです。').waitFor();
  assert.equal(await page.locator('.covo-draft-attachment').count(),5);
  await page.evaluate(()=>{window.pauseAttachment=true});
  await page.locator('.covo-send').click();
  await page.getByText('ファイルを送信中 5/5',{exact:true}).waitFor();
  await page.getByRole('log').getByRole('progressbar').first().waitFor();
  assert.equal(await page.getByRole('log').getByRole('progressbar').count(),5);
  assert.equal(await page.locator('.covo-send').isDisabled(),true);
  await page.evaluate(()=>{window.pauseAttachment=false;window.finishUpload()});
  await page.locator('.covo-draft-attachment').first().waitFor({state:'hidden'});
 }
 console.log('attachments',videoSupport?'Chromium':'WebKit',original.map(x=>x.size),compressed.map(x=>x.size));
}
