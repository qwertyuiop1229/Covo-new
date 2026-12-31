import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium,webkit} from "playwright";
import {bundle,styles} from "../build.mjs";
const {version}=JSON.parse(readFileSync(new URL("../../package.json",import.meta.url),"utf8"));
const [{code},css]=await Promise.all([bundle(true),styles()]);
for(const engine of (process.argv.includes('--webkit')?[webkit]:[chromium,webkit])){
 const browser=await engine.launch(engine===chromium?{ignoreDefaultArgs:["--hide-scrollbars"]}:{});
 try{
  const desktop=process.argv.includes('--notices');
  for(const width of (desktop?[1000,1250,1500,2000]:[320,390,768,1280,2560])){
   const page=await browser.newPage({viewport:{width,height:width===320?568:900},deviceScaleFactor:desktop?width/1000:1});
   page.setDefaultTimeout(5000);
   const errors=[];page.on("pageerror",e=>errors.push(e.message));
   await page.route("**/*",route=>{
    const {origin,pathname,protocol}=new URL(route.request().url());
    if(protocol==="blob:"&&origin==="https://covo.test")return route.continue();
    if(origin!=="https://covo.test")return route.abort();
    if(pathname==="/")return route.fulfill({contentType:"text/html",body:"<!doctype html><html lang=ja><meta charset=utf-8><meta name=viewport content=\"width=device-width,initial-scale=1\"><link rel=stylesheet href=/app.css><div id=root></div><script type=module src=/app.js></script></html>"});
    if(pathname==="/release.json")return route.fulfill({json:{version,revision:"a".repeat(64)}});
    if(pathname==="/app.css")return route.fulfill({contentType:"text/css",body:css});
    if(pathname==="/app.js")return route.fulfill({contentType:"text/javascript",body:code});
    if(pathname==="/covo-splash-mark.png")return route.fulfill({contentType:"image/png",body:readFileSync(new URL("../../public"+pathname,import.meta.url))});
    return route.abort();
   });
   if(desktop)await page.addInitScript(()=>{window.__COVO_DESKTOP__={version:1,window:async()=>true,notify:async()=>{}}});
   await page.goto("https://covo.test/");
   if(width<768)await page.getByRole("button",{name:"自分",exact:true}).click();
   await page.getByRole("button",{name:"ユーザー設定",exact:true}).click();
   const dialog=page.getByRole("dialog",{name:"ユーザー設定"}),nav=dialog.getByRole("navigation",{name:"設定項目"}),body=dialog.locator(".covo-settings-content");
   async function open(name){
    if(width<768&&await page.getByLabel("設定一覧に戻る").isVisible())await page.getByLabel("設定一覧に戻る").click();
    assert.ok(await nav.evaluate(el=>el.scrollWidth<=el.clientWidth+1),engine.name()+" "+width+" settings menu overflow");
    await nav.getByRole("button",{name,exact:true}).click();
    await body.getByRole("heading",{name:name==="アプリ情報"?"Covo":name,exact:true}).first().waitFor();
    const overflow=await body.evaluate(el=>el.scrollWidth-el.clientWidth);
    assert.ok(overflow<=1,engine.name()+" "+width+" "+name+" overflow="+overflow);
   }
   if(desktop){
    await open('外観');
    for(const theme of await body.locator('.covo-settings-themes button').all()){
     await theme.click();
     await open('通知');
     const notices=body.getByRole('region',{name:'Windows 通知'});
     const list=notices.getByRole('combobox');
     assert.ok(await list.evaluate(el=>getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)'&&parseFloat(getComputedStyle(el).borderTopWidth)*devicePixelRatio>=.99&&el.offsetHeight<=48));
     for(const option of ['sender','hidden','detail'])await list.selectOption(option);
     const toggle=notices.getByRole('switch').first();
     await toggle.click();
     assert.equal(await toggle.getAttribute('aria-checked'),'false');
     if(engine===chromium)await notices.screenshot({path:'full-app/results/switch-'+width+'-'+await list.evaluate(el=>el.closest('[data-theme]')?.dataset.theme)+'.png',animations:'disabled'});
     await toggle.press('Space');
     assert.equal(await toggle.getAttribute('aria-checked'),'true');
     await open('外観');
    }
    console.log(engine.name(),width,'four notification themes passed');
    await page.close();continue;
   }
   if(width===1280){
    await page.setViewportSize({width:1180,height:734});
    await dialog.evaluate(el=>el.style.setProperty('--covo-safe-bottom','20px'));
    await open('マイアカウント');
    assert.equal(await dialog.evaluate(el=>getComputedStyle(el).paddingBottom),'0px');
    assert.ok(await body.evaluate(el=>Math.abs(el.closest('[role=dialog]').getBoundingClientRect().bottom-el.getBoundingClientRect().bottom)<2));
    await dialog.evaluate(el=>el.style.removeProperty('--covo-safe-bottom'));
    await page.setViewportSize({width,height:900});
   }
   for(const tab of ["マイアカウント","プロフィール","セキュリティセンター","プライバシー・安全","アクセシビリティ","メッセージ","通知","キーボード操作","アプリ情報","診断情報","外観"])await open(tab);
   if(width===320||width===1280){
    await open("アプリ情報");
    await body.getByRole("button",{name:"更新を確認する"}).click();
    const latest=body.getByRole("status").filter({hasText:"最新バージョンです。"});
    await latest.waitFor();
    assert.equal(await latest.getAttribute("data-state"),"latest");
    assert.equal(await latest.locator("svg").count(),1);
    assert.ok(await body.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   }
   await open("プロフィール");
   const preview=body.locator(".covo-profile-preview-avatar");
   const dimensions=()=>preview.evaluate(el=>{
    const avatar=el.querySelector(".rounded-full").getBoundingClientRect();
    return [el.offsetHeight,avatar.width,avatar.height];
   });
   const user=await dimensions();
   if([390,1280].includes(width)){
    const banner=body.getByRole("button",{name:"背景画像を変更",exact:true});
    const avatar=body.getByRole("button",{name:"プロフィール画像を変更",exact:true});
    for(const [trigger,name] of [[banner,"背景画像"],[avatar,"プロフィール画像"]]){
     const [chooser]=await Promise.all([page.waitForEvent("filechooser"),trigger.click()]);
     await chooser.setFiles({name:"profile.png",mimeType:"image/png",buffer:readFileSync(new URL("../../public/covo-splash-mark.png",import.meta.url))});
     await body.getByRole("button",{name:"適用",exact:true}).click().catch(async error=>{
      throw Error(engine.name()+" "+width+" "+name+" "+(await body.getByRole("alert").allTextContents()).join(", "),{cause:error});
     });
     await trigger.locator("img[src^='data:image/']").waitFor();
     const reset=body.getByRole("button",{name:name+"を初期状態に戻す",exact:true});
     const cardEnd=await body.locator(".covo-profile-image-controls").evaluate(el=>el.previousElementSibling.getBoundingClientRect().bottom);
     assert.ok((await reset.boundingBox()).y>=cardEnd);
     await reset.click();
     await trigger.locator("img[src^='data:image/']").waitFor({state:"detached"});
    }
    console.log(engine.name(),width,"profile background and avatar click, crop and reset outside card");
   }
   await body.getByRole("button",{name:"サーバーごとのプロフィール",exact:true}).click();
   assert.deepEqual(await dimensions(),user);
   await open("外観");
   const zoom=body.getByRole("slider",{name:"ズームレベル"});
   await zoom.scrollIntoViewIfNeeded();
   const unscaledBounds=await dialog.boundingBox();
   for(const level of [85,115,100]){
    await zoom.fill(String(level));
    await page.waitForFunction(scale=>Number(getComputedStyle(document.documentElement).zoom)===scale,level/100);
    const settingBounds=await dialog.boundingBox();
    for(const dimension of ['width','height'])assert.ok(Math.abs(settingBounds[dimension]-unscaledBounds[dimension])<=2,
     JSON.stringify({engine:engine.name(),width,level,dimension,unscaledBounds,settingBounds}));
    const dimensions=await page.locator(".covo-app-shell").evaluate(element=>{
     const box=element.getBoundingClientRect();
     return {top:box.top,left:box.left,right:box.right,bottom:box.bottom,width:window.innerWidth,height:window.innerHeight};
    });
    assert.ok(Math.abs(dimensions.top)<=2&&Math.abs(dimensions.left)<=2&&
     Math.abs(dimensions.right-dimensions.width)<=2&&Math.abs(dimensions.bottom-dimensions.height)<=2,
    JSON.stringify({engine:engine.name(),width,level,...dimensions}));
   }
   console.log(engine.name(),width,"workspace fills the viewport at 85%, 100%, and 115%");
   const scroll=await body.evaluate(el=>{
    el.style.paddingBottom="500px";
    el.scrollTop=100;
    const button=getComputedStyle(el,"::-webkit-scrollbar-button");
    const result={button:button.display,buttonHeight:button.height,scrollable:el.scrollHeight>el.clientHeight&&el.scrollTop>0};
    el.scrollTop=0;
    el.style.removeProperty("padding-bottom");
    return result;
   });
   assert.equal(scroll.scrollable,true);
   if(engine===chromium)assert.deepEqual(scroll,{button:"none",buttonHeight:"0px",scrollable:true});
   assert.equal(await body.evaluate(el=>getComputedStyle(el).borderTopLeftRadius),width>=768?"12px":"0px");
   const bounds=await dialog.boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width+1);
   if(process.env.COVO_SETTINGS_SCREENSHOTS&&engine===chromium&&[390,1280].includes(width)){
    await page.screenshot({path:process.env.COVO_SETTINGS_SCREENSHOTS+"/settings-"+width+".png",animations:"disabled"});
   }
   const themes=body.locator(".covo-settings-themes button");
   for(const theme of await themes.all()){
    await theme.click();assert.equal(await theme.getAttribute("aria-pressed"),"true");
    assert.equal(await themes.filter({visible:true}).count(),4);
    await body.getByRole("button",{name:"吹き出し",exact:true}).click();
    assert.equal(await body.locator(".covo-settings-chat-preview").getAttribute("data-layout"),"bubbles");
    assert.ok(await body.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   }
   if(width<768){
    await page.getByLabel("設定一覧に戻る").click();
    await page.waitForFunction(()=>document.activeElement?.textContent.trim()==="外観");
   }
   await page.getByLabel("設定を閉じる").click();
   if([390,1280].includes(width)){
    // Resetting the fixture's saved image leaves an unsaved profile change.
    await page.getByRole("button",{name:"編集に戻る",exact:true}).click();
    assert.ok(await dialog.isVisible());
    await page.getByLabel("設定を閉じる").click();
    await page.getByRole("button",{name:"破棄して閉じる",exact:true}).click();
   }
   await dialog.waitFor({state:"hidden"});assert.deepEqual(errors,[]);
   console.log(engine.name(),width,"11 sections, four themes, bubble preview, overflow, navigation");
   await page.close();
  }
 }finally{await browser.close()}
}
