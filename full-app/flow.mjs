import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Optional loopback baseline. Never write URLs, payloads or account identifiers.
async function startSample(liveTest, pages, scenario){
 if(process.env.COVO_BASELINE!=='1')return;
 assert.equal(typeof liveTest?.traffic,'function','baseline requires COVO_TRAFFIC_CHECK=1');
 const requests=[];
 const collect=request=>{
  const url=new URL(request.url());
  if(url.hostname==='127.0.0.1'||url.hostname==='localhost')requests.push(request);
 };
 const before=await liveTest.traffic();
 for(const page of pages)page.on('request',collect);
 const start=performance.now();
 return async()=>{
  const elapsedMs=Math.round(performance.now()-start);
  for(const page of pages)page.off('request',collect);
  const after=await liveTest.traffic();
  const delta=Object.fromEntries(Object.keys(after).filter(k=>typeof after[k]==='number').map(k=>[k,after[k]-before[k]]));
  let requestBytes=0,responseBytes=0,unknown=0;
  await Promise.all(requests.map(async req=>{
   requestBytes+=req.postDataBuffer()?.length??0;
   // Long-lived streams must not delay the next scenario.
   if(req.url().includes('/Listen/channel')||req.url().includes('/Write/channel')){unknown++;return}
   const sizes=await Promise.race([req.sizes().catch(()=>null),new Promise(resolve=>setTimeout(resolve,250,null))]);
   if(sizes?.responseBodySize>=0)responseBytes+=sizes.responseBodySize;
   else unknown++;
  }));
  if(['dm-delivery','dm-concurrent','first-shell','restore'].includes(scenario)){
   const operations=requests.filter(r=>r.method()==='POST'&&r.url().endsWith(':8795/direct')).map(r=>{
    const {op,cmd}=r.postDataJSON();
    return [op,cmd].filter(part=>typeof part==='string'&&/^[a-zA-Z]+$/.test(part)).join('/');
   });
   console.log('baseline operations',scenario,JSON.stringify(operations));
  }
  console.log('desktop baseline',JSON.stringify({scenario,elapsedMs,requests:requests.length,requestBytes,responseBytes,unknown,...delta}));
 };
}

async function measureWithdrawal(liveTest, sender, recipient, kind, publish){
 const direct=kind==='dm';
 const action=direct?'送信を取り消す':'メッセージを削除';
 const text='本人取り消し試験 '+kind;
 const message=page=>page.getByRole('log').getByText(text,{exact:true});
 const desktop=process.env.COVO_DESKTOP_CHECK==='1'&&await recipient.evaluate(()=>!!window.__COVO_DESKTOP__);
 if(desktop)await recipient.evaluate(()=>{
  Object.defineProperty(document,'hasFocus',{value:()=>false,configurable:true});
  window.dispatchEvent(new Event('blur'));
 });
 await publish(text);
 let tag;
 if(desktop){
  await recipient.waitForFunction(text=>window.testNotices?.some(n=>n.text===text),text,{timeout:8000});
  tag=await recipient.evaluate(text=>window.testNotices.find(n=>n.text===text).tag,text);
  assert.ok(await recipient.evaluate(tag=>JSON.parse(sessionStorage.getItem('mock-native-notices')).includes(tag),tag));
 }
 for(const page of [sender,recipient])await message(page).waitFor();
 await message(sender).click({button:'right'});
 await sender.getByLabel('メッセージの操作').getByRole('button',{name:action,exact:true}).click();
 const confirm=sender.getByRole('dialog').getByRole('button',{name:direct?action:'削除する',exact:true});
 await confirm.waitFor();
 const finish=await startSample(liveTest,[sender,recipient],kind+'-withdraw');
 await confirm.click();
 await Promise.all([sender,recipient].map(page=>message(page).waitFor({state:'hidden',timeout:8000})));
 await finish();
 if(desktop){
  await recipient.waitForFunction(tag=>!JSON.parse(sessionStorage.getItem('mock-native-notices')).includes(tag),tag,{timeout:6000});
  await recipient.evaluate(()=>{delete document.hasFocus;window.dispatchEvent(new Event('focus'))});
  console.log(kind,'withdrawal removed the exact unread notification without focus');
 }
}

async function measureChatOpen(page,kind,open,marker){
 const calls=[];
 const trace=!!process.env.COVO_SQL_TRACE;
 const operations=[];
 const received=response=>{
  const call=calls.find(item=>item.request===response.request());
  if(call)call.received=Math.round(performance.now()-started);
 };
 const collect=request=>{
  if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return;
  const data=request.postDataJSON();
  if(trace)operations.push([data.op,data.cmd,data.kind].filter(Boolean).join('/'));
  const relevant=kind==='dm'?['list','pull'].includes(data.op):
   data.op==='guild'&&data.cmd==='show'||data.op==='channel'&&data.cmd==='history'||kind==='server-resume'&&data.op==='list';
  if(relevant)calls.push({request,op:data.activeGuild?.history?'list+guild/show+history':
   data.op==='guild'&&data.history?'guild/show+history':[data.op,data.cmd].filter(Boolean).join('/')});
 };
 page.on('request',collect);
 if(trace)page.on('response',received);
 const started=performance.now();
 try{
  await open();
  await marker.waitFor();
 }catch(error){
  console.log('chat open failed',kind,await Promise.all(calls.map(async ({request,op})=>{
   const response=await request.response();
   const data=await response?.json().catch(()=>null);
   const history=data?.guildView?.history??data?.history??data;
   return {op,status:response?.status(),after:request.postDataJSON().history?.after,
    page:history?.page?.length,last:history?.last,reset:history?.reset};
  })),await page.evaluate(()=>({online:navigator.onLine,hidden:document.hidden})));
  throw error;
 }finally{page.off('request',collect);page.off('response',received)}
 const visibleMs=Math.round(performance.now()-started);
 const responses=await Promise.all(calls.map(({request})=>request.response()));
 const lengths=await Promise.all(responses.map(async response=>(await response.body()).length));
 const presence=responses.flatMap(response=>{
  const raw=response.headers()['x-covo-test-presence'];
  return raw?[JSON.parse(raw)]:[];
 });
 const result={kind,calls:calls.map(x=>x.op),requestBytes:calls.reduce((n,x)=>n+x.request.postDataBuffer().length,0),
  responseBytes:lengths.reduce((n,bytes)=>n+bytes,0),visibleMs,
  ...(kind==='server-resume'?{presence}: {}),
  ...(trace?{operations,responseMs:calls.at(-1)?.received}:{})};
 console.log('chat open',JSON.stringify(result));
 assert.ok(calls.some(x=>(kind==='dm'?['pull']:['channel/history','guild/show+history','list+guild/show+history']).includes(x.op)));
 return result;
}

async function setting(page,tab,name,on){
 await page.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'ユーザー設定'});
 await dialog.getByRole('button',{name:tab,exact:true}).click();
 const control=dialog.getByRole('switch',{name,exact:true});
 await control.waitFor();
 if((await control.getAttribute('aria-checked')==='true')!==on)await control.click();
 assert.equal(await control.getAttribute('aria-checked'),String(on));
 await dialog.getByLabel('設定を閉じる',{exact:true}).click();
 await dialog.waitFor({state:'hidden'});
}

async function composerSettings(sender,receiver,label,tabLabel){
 const editor=sender.getByLabel(label,{exact:true});
 const log=receiver.getByRole('log');
 await setting(sender,'メッセージ','Enterで送信',false);
 await editor.fill(tabLabel+'の下書き');
 await editor.press('Enter');
 assert.equal(await editor.evaluate(el=>el.hasAttribute('contenteditable')?el.innerText:el.value).then(s=>s.includes('\n')),true);
 assert.equal(await log.getByText(tabLabel+'の下書き',{exact:true}).count(),0);
 await setting(sender,'メッセージ','Enterで送信',true);
 const text=tabLabel+'のEnter送信';
 await editor.fill(text);
 await editor.press('Shift+Enter');
 assert.equal(await editor.evaluate(el=>el.hasAttribute('contenteditable')?el.innerText:el.value).then(s=>s.includes('\n')),true);
 await editor.fill(text);
 await editor.dispatchEvent('keydown',{key:'Enter',code:'Enter',isComposing:true});
 assert.equal(await log.getByText(text,{exact:true}).count(),0);
 await editor.press('Enter');
 await log.getByText(text,{exact:true}).waitFor();
 assert.equal(await log.getByText(text,{exact:true}).count(),1);
 const thread=sender.locator('.covo-app-shell[data-bubbles]').filter({has:sender.getByLabel(label,{exact:true})}).last();
 await setting(sender,'アクセシビリティ','モーションを減らす',true);
 assert.equal(await thread.getAttribute('data-reduce-motion'),'true');
 const own=thread.getByRole('log').getByText(text,{exact:true});
 await own.waitFor();
 assert.ok(await own.evaluate(el=>parseFloat(getComputedStyle(el).transitionDuration)<.01));
 assert.equal(await own.evaluate(el=>getComputedStyle(el).getPropertyValue('--covo-message-font').trim()),'18px');
 const baseline=await own.evaluate(el=>getComputedStyle(el).backgroundColor);
 await own.click({button:'right'});
 const menu=sender.getByLabel('メッセージの操作',{exact:true});
 await menu.waitFor();
 assert.notEqual(await own.evaluate(el=>getComputedStyle(el).backgroundColor),baseline);
 assert.equal(await own.evaluate(el=>getComputedStyle(el.closest('article')).outlineStyle),'none');
 await sender.keyboard.press('Escape');
 await menu.waitFor({state:'hidden'});
 assert.equal(await own.evaluate(el=>getComputedStyle(el).getPropertyValue('--covo-message-gap').trim()),'20px');
 assert.equal(await sender.evaluate(()=>getComputedStyle(document.documentElement).zoom),'1.05');
 const input=thread.getByLabel(label,{exact:true});
 await input.press('Control+k');
 const quick=sender.getByRole('dialog',{name:'クイックスイッチャー'});
 await quick.waitFor();
 await sender.keyboard.press('Escape');
 await quick.waitFor({state:'hidden'});
 console.log(tabLabel+' composer, IME, motion and keyboard passed');
}
async function resumeBurst(page,event,change,verify,isHistory){
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),received=Promise.withResolvers();
 const reads=[];
 let frames=0;
 const arrivals=new Set();
 const capture=socket=>{
  if(!socket.url().endsWith('/watch'))return;
  socket.on('framereceived',({payload})=>{
   let frame;
   try{frame=JSON.parse(String(payload))}catch{return}
   if(frame!==event){
    if(!event.startsWith('dm/')||frame?.room!==event||!Number.isSafeInteger(frame.dmArrival)||arrivals.has(frame.dmArrival))return;
    arrivals.add(frame.dmArrival);
   }
   if(++frames===3)received.resolve();
  });
 };
 const hold=async route=>{
  const request=route.request();
  if(request.method()!=='POST')return route.continue();
  const body=request.postDataJSON();
  if(isHistory(body))reads.push(request.postDataBuffer().length);
  if(body.op==='list'){
   entered.resolve();
   await release.promise;
  }
  return route.continue();
 };
 const endpoint='http://127.0.0.1:8795/direct';
 page.on('websocket',capture);
 await page.route(endpoint,hold);
 try{
  await page.evaluate(()=>{
   window.dispatchEvent(new Event('pagehide'));
   window.dispatchEvent(new Event('pageshow'));
   document.dispatchEvent(new Event('visibilitychange'));
   window.dispatchEvent(new Event('online'));
  });
  const deadline=(promise,label)=>new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error(label)),10000);
   promise.then(value=>{clearTimeout(timeout);resolve(value)});
  });
  await deadline(entered.promise,'Reconnect did not fetch the directory');
  await change();
  await deadline(received.promise,'Missing chat refresh signals');
  release.resolve();
  await verify();
  await page.waitForTimeout(900);
  console.log('resume burst',event.startsWith('dm/')?'DM':'channel','history requests',reads.length,'body bytes',reads.reduce((a,b)=>a+b,0));
  assert.equal(reads.length,2);
 }finally{
  release.resolve();
  await page.unroute(endpoint,hold);
  page.off('websocket',capture);
 }
}

export async function exercise({mail,g,click,open:newBrowser,verifyReviewer,host,liveTest,count,reviewer,password,email,selectGoogle,expireDeviceRequest}){
 let requests=0;
 for(const p of [mail,g]){
  p.on('request',r=>{if(r.url().endsWith('/direct')||new URL(r.url()).port==='8795')requests++});
  await p.setViewportSize({width:1280,height:800});
  await p.getByLabel('ユーザーID',{exact:true}).fill(p===mail?'sora':'dev');
  const startupEnd=await startSample(liveTest,[p],'first-shell');
  await click(p,'このIDで始める');
  await p.locator('.covo-app-shell').first().waitFor();
  await startupEnd?.();
  await click(p,'フレンド');
 }
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 const dialog=mail.getByRole('dialog',{name:'ユーザー設定'});
 await dialog.getByText('Googleを連携',{exact:true}).waitFor();
 await dialog.getByRole('list',{name:'設定済みのログイン方法'}).getByText('メールとパスワード',{exact:true}).waitFor();
 await dialog.getByRole('region',{name:'アカウントの削除'}).getByRole('button',{name:'アカウントを削除',exact:true}).waitFor();
 await dialog.getByRole("button",{name:"セキュリティセンター",exact:true}).click();
 await dialog.getByRole("button",{name:"端末の操作を開く",exact:true}).click();
 const deviceTools=mail.getByRole("dialog",{name:"この端末",exact:true});
 const signOutButton=deviceTools.getByRole("button",{name:"ログアウト",exact:true});
 await signOutButton.waitFor();
 const reviewButton=deviceTools.getByRole('button',{name:'端末の申請を確認',exact:true});
 const [reviewBox,signOutBox]=await Promise.all([reviewButton.boundingBox(),signOutButton.boundingBox()]);
 assert.ok(signOutBox.y-reviewBox.y-reviewBox.height>=8);
 await reviewButton.click();
 await deviceTools.locator('[data-device-action-notice]').getByText('確認が必要な端末はありません。',{exact:true}).waitFor();
 assert.ok((await deviceTools.locator('[data-device-action-notice]').boundingBox()).y<64);
 await deviceTools.getByRole("button",{name:"閉じる",exact:true}).click();
 await dialog.getByRole("button",{name:"プロフィール",exact:true}).click();
 const avatar=dialog.getByRole('button',{name:'プロフィール画像を変更'});
 await avatar.hover();
 const [chooser]=await Promise.all([mail.waitForEvent('filechooser'),avatar.click()]);
 await chooser.setFiles({
  name:'profile.png',mimeType:'image/png',
  buffer:readFileSync(new URL('../public/covo-splash-mark.png',import.meta.url)),
 });
 await dialog.getByText('プロフィール画像の位置を調整',{exact:true}).waitFor();
 await dialog.getByRole('button',{name:'適用',exact:true}).click();
 await avatar.locator('img[src^="data:image/"]').waitFor();
 if(liveTest){
  const restore=dialog.getByRole('button',{name:'初期のバナーカラーに戻す'});
  assert.ok(await restore.isEnabled());
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
  await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
  const generated=JSON.parse(await liveTest.db.prepare('SELECT profile FROM next_profiles').first('profile'));
  assert.match(generated.defaultBannerColor,/^#[0-9a-f]{6}$/i);
  assert.notEqual(generated.bannerColor,generated.defaultBannerColor);
  await restore.click();
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
  await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
  const restored=JSON.parse(await liveTest.db.prepare('SELECT profile FROM next_profiles').first('profile'));
  assert.equal(restored.bannerColor,generated.defaultBannerColor);
 }
 const theme=dialog.getByRole('button',{name:'ミッドナイト',exact:true});
 await theme.click();
 assert.equal(await theme.getAttribute('aria-pressed'),'true');
 const banner=dialog.getByRole('button',{name:'バナーカラー #5485CE',exact:true});
 await banner.click();
 assert.equal(await banner.getAttribute('aria-pressed'),'true');
 const decoration=dialog.getByRole('button',{name:'フロスト',exact:true});
 await decoration.click();
 assert.equal(await decoration.getAttribute('aria-pressed'),'true');
 const bio=dialog.locator('textarea[maxlength="190"]');
 await bio.fill('新環境でプロフィールを確認');
 await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
 await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
 await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden',timeout:7000});
 await bio.fill('保存せずに破棄する下書き');
 const saveSurface=dialog.locator('.covo-profile-save-surface');
 await saveSurface.waitFor();
 const surface=await saveSurface.evaluate(el=>({background:getComputedStyle(el).backgroundColor,shadow:getComputedStyle(el).boxShadow}));
 assert.match(surface.background,/^rgb\(/);
 assert.notEqual(surface.shadow,'none');
 await dialog.getByRole('button',{name:'設定を閉じる',exact:true}).click();
 const discard=mail.getByRole('dialog',{name:'未保存のプロフィール変更'});
 await discard.waitFor();
 await discard.getByRole('button',{name:'編集に戻る'}).click();
 assert.equal(await bio.inputValue(),'保存せずに破棄する下書き');
 await dialog.getByRole('button',{name:'設定を閉じる',exact:true}).click();
 await discard.getByRole('button',{name:'破棄して閉じる'}).click();
 await dialog.waitFor({state:'hidden'});
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await dialog.getByRole('button',{name:'プロフィール',exact:true}).click();
 assert.notEqual(await bio.inputValue(),'保存せずに破棄する下書き');
 if(liveTest){
  const bannerEditor=dialog.locator('[data-image-kind=banner]');
  const bannerButton=dialog.getByRole('button',{name:'背景画像を変更'});
  assert.equal(await dialog.getByRole('button',{name:'背景画像を選択'}).count(),0);
  const [bannerChooser]=await Promise.all([mail.waitForEvent('filechooser'),bannerButton.click()]);
  await bannerChooser.setFiles({name:'banner.png',mimeType:'image/png',buffer:readFileSync(new URL('../public/covo-splash-mark.png',import.meta.url))});
  await bannerEditor.getByRole('button',{name:'適用',exact:true}).click();
  await bannerButton.locator('img[src^="data:image/"]').waitFor();
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
  await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
  const stored=async()=>JSON.parse((await liveTest.db.prepare("SELECT profile FROM next_profiles WHERE uid=(SELECT uid FROM handles WHERE name='sora')").first()).profile);
  assert.match((await stored()).bannerUrl,/^data:image\/(webp|jpeg);base64,/);
  assert.ok((await stored()).bannerUrl.length<=32000);
  const oldAvatar=(await stored()).avatarUrl;
  assert.ok(oldAvatar.length<=8192);
  const [replacement]=await Promise.all([mail.waitForEvent('filechooser'),avatar.click()]);
  await replacement.setFiles({name:'replacement.png',mimeType:'image/png',buffer:readFileSync(new URL('../public/favicon-48x48.png',import.meta.url))});
  await dialog.locator('[data-image-kind=avatar]').getByRole('button',{name:'適用',exact:true}).click();
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
  await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
  const current=await stored();
  assert.notEqual(current.avatarUrl,oldAvatar);
  assert.equal(await avatar.locator('img').getAttribute('src'),current.avatarUrl);
  assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM next_profiles WHERE uid=(SELECT uid FROM handles WHERE name='sora')").first()).n,1);
  assert.ok(!JSON.stringify(current).includes(oldAvatar)||current.bannerUrl===oldAvatar);
  const previewCard=dialog.locator('.covo-profile-preview');
  const resetAvatar=previewCard.getByRole('button',{name:'プロフィール画像を初期状態に戻す'});
  const resetBanner=previewCard.getByRole('button',{name:'背景画像を初期状態に戻す'});
  for(const width of [1280,390]){
   await mail.setViewportSize({width,height:800});
   const card=await bannerButton.boundingBox();
   assert.ok((await resetAvatar.boundingBox()).y>card.y+card.height);
   assert.ok((await resetBanner.boundingBox()).y>card.y+card.height);
  }
  await mail.setViewportSize({width:1280,height:800});
  await resetBanner.click();
  await banner.click();
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
  await dialog.getByRole('button',{name:'保存中…',exact:true}).waitFor({state:'hidden'});
  await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
  assert.equal((await stored()).bannerUrl,undefined);
 }
 console.log('profile saved');
 await dialog.getByRole('button',{name:'セキュリティセンター',exact:true}).click();
 await click(mail,'サーバー履歴を同期');
 await dialog.getByText(/同じサーバーの履歴を共有できる端末|ほかの端末から追加できる履歴|履歴を読める端末に同期を依頼/).waitFor();
 console.log('manual history sync passed');
 await dialog.getByRole('button',{name:'外観',exact:true}).click();
 const preview=dialog.locator('.covo-settings-chat-preview');
 const canvasColor=()=>preview.evaluate(el=>getComputedStyle(el).backgroundColor);
 const initial=await canvasColor();
 await click(mail,'テーマを作る');
 const studio=mail.locator('.color-studio');
 await studio.getByText('深く',{exact:true}).click();
 await mail.locator('.covo-app-shell[style*="--dc-bg-canvas"]').first().waitFor({state:'visible'});
 await studio.getByRole('button',{name:'隠す'}).click();
 await click(mail,'パレットを表示');
 await click(mail,'自由な色');
 await studio.locator('.color-field').click({position:{x:80,y:42}});
 await studio.getByRole('button',{name:'次へ',exact:true}).click();
 await studio.getByRole('slider',{name:'チャット幅の上限',exact:true}).fill('960');
 await studio.getByText('デフォルトに戻す').click();
 await click(mail,'保存して閉じる');
 const mine=dialog.locator('.color-cards button').first();
 await mine.click();
 assert.equal(await studio.count(),0);
 await mine.click({button:'right'});
 await mail.locator('.color-menu').getByText('編集',{exact:true}).click();
 await studio.waitFor();
 assert.equal(await studio.getByText('削除',{exact:true}).count(),0);
 await studio.getByText('キャンセル',{exact:true}).click();
 await mine.click({button:'right'});
 await mail.locator('.color-menu').getByText('削除',{exact:true}).click();
 await dialog.getByText(/マイテーマ.*0 \/ 5/).waitFor();
 console.log('palette saved, reopened and removed');
 if(process.env.COVO_STORAGE_QUOTA==='1'){
  await mail.evaluate(()=>{
   const original=Storage.prototype.setItem;
   window.restoreStorage=()=>{Storage.prototype.setItem=original;delete window.restoreStorage};
   Storage.prototype.setItem=function(key,value){
    if(this===localStorage&&key.startsWith('next-display/'))throw new DOMException('Full','QuotaExceededError');
    return original.call(this,key,value);
   };
  });
  try{
   await dialog.getByText('ライト',{exact:true}).click();
   await mail.getByText('設定を保存できませんでした。',{exact:true}).first().waitFor();
   assert.equal(await canvasColor(),initial);
  }finally{await mail.evaluate(()=>window.restoreStorage())}
  console.log('display storage failure reported and previous theme retained');
 }
 await dialog.getByText('ライト',{exact:true}).click();
 assert.notEqual(await canvasColor(),initial);
 const light=await canvasColor();
 await dialog.getByText('オニキス',{exact:true}).click();
 assert.notEqual(await canvasColor(),light);
 await dialog.getByText('ライト',{exact:true}).click();
 await dialog.getByText('吹き出し',{exact:true}).click();
 if(process.env.COVO_SETTINGS_TEST){
  await dialog.getByRole('slider',{name:'チャットフォントサイズ'}).fill('18');
  const spacing=dialog.getByRole('slider',{name:'メッセージグループ間のスペース'});
  await spacing.fill('0');
  await spacing.press('ArrowRight');
  assert.equal(await spacing.inputValue(),'1');
  await spacing.fill('48');
  assert.equal(await spacing.inputValue(),'48');
  await spacing.fill('20');
  const bottom=dialog.getByRole('slider',{name:'画面下の余白'});
  await bottom.fill('-6');
  await bottom.press('ArrowRight');
  assert.equal(await bottom.inputValue(),'-5');
  await dialog.getByRole('button',{name:'標準の余白に戻す'}).click();
  assert.equal(await bottom.inputValue(),'0');
  await dialog.getByRole('slider',{name:'ズームレベル'}).fill('105');
 }
 assert.equal(await preview.getAttribute('data-layout'),'bubbles');
 assert.equal(await preview.locator('.covo-settings-preview-own').evaluate(el=>getComputedStyle(el).flexDirection),'row-reverse');
 await mail.getByLabel('設定を閉じる',{exact:true}).click();
 await dialog.waitFor({state:'hidden'});
 if(liveTest){
  await mail.getByLabel('プロフィールとアカウント',{exact:true}).first().click();
  assert.equal(await mail.getByRole('button',{name:'退席中',exact:true}).count(),0);
  await mail.getByLabel('プロフィールとアカウント',{exact:true}).first().click();
  const value=await liveTest.db.prepare("SELECT profile FROM next_profiles LIMIT 1").first('profile');
  assert.equal(JSON.parse(value).avatarDecoration,'frost');
  assert.equal(JSON.parse(value).bannerColor.toUpperCase(),'#5485CE');
  assert.match(JSON.parse(value).avatarUrl,/^data:image\/(webp|jpeg);base64,/);
  assert.equal(JSON.parse(value).status,undefined);assert.equal(JSON.parse(value).bio,'新環境でプロフィールを確認');
 }
 await click(mail,'フレンドを追加');
 await g.getByRole('button',{name:/保留中/}).first().click();
 const ask=async()=>{
  await mail.getByPlaceholder(/ユーザーIDを入力/).fill('@dev');
  await click(mail,'フレンド申請を送信');
  await g.getByLabel('sora を承認').waitFor();
 };
 await click(mail,'DMを作成');
 await mail.getByRole('dialog',{name:'ユーザーを検索してDMを開始'}).getByRole('textbox').fill('@dev');
 await click(mail,'@dev にフレンド申請');
 await g.getByLabel('sora を承認').waitFor();
 await click(g,'sora を拒否');
 await g.getByLabel('sora を承認').waitFor({state:'hidden'});
 await mail.evaluate(()=>window.addEventListener('next-signal',e=>{if(e.detail.presence?.length||e.detail.connected)document.body.dataset.connected='yes'}));
 await ask();await click(g,'sora を承認');
 if(liveTest){
  await mail.locator('body[data-connected=yes]').waitFor({timeout:7000});
  const activeFriends=mail.getByRole('complementary',{name:'アクティブなフレンド'});
  const devCard=activeFriends.getByRole('button',{name:/dev/});
  const previousViewport=mail.viewportSize();
  await mail.setViewportSize({width:1500,height:800});
  await devCard.getByText('オンライン',{exact:true}).waitFor({timeout:7000});
  await mail.setViewportSize(previousViewport);
  console.log('friend online via active sockets, shown in the Active Friends panel');
  if(process.env.COVO_PRESENCE_TEST==='1'){
   await mail.evaluate(()=>window.addEventListener('next-signal',event=>{
    if(event.detail.name==='dev'&&event.detail.status)document.body.dataset.friendStatus=event.detail.status;
   }));
   const visibility=hidden=>g.evaluate(hidden=>{
    if(hidden)Object.defineProperty(document,'hidden',{configurable:true,value:true});else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
   },hidden);
   await mail.setViewportSize({width:1500,height:800});
   await visibility(true);
   await mail.locator('body[data-friend-status=offline]').waitFor({timeout:5000});
   await activeFriends.getByText('現在オンラインのフレンドはいません。').waitFor();
   await visibility(false);
   await mail.locator('body[data-friend-status=online]').waitFor({timeout:5000});
   await devCard.getByText('オンライン',{exact:true}).waitFor();
   await mail.setViewportSize(previousViewport);
   console.log('hidden tab immediately disappeared from friend presence and resumed on return');
   const foreground=()=>{
    Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});
    Object.defineProperty(document,'hidden',{configurable:true,value:false});
   };
   await g.evaluate(foreground);
   await g.evaluate(()=>window.dispatchEvent(new Event('focus')));
   const sibling=await g.context().newPage();
   try{
    await sibling.addInitScript(foreground);
    const activeSocket=sibling.waitForEvent('websocket',{predicate:ws=>ws.url().endsWith('/watch')});
    const activePresence=activeSocket.then(ws=>ws.waitForEvent('framesent',{predicate:frame=>frame.payload.startsWith('presence:online')}));
    await sibling.goto(g.url());
    await activePresence;
    await sibling.locator('.covo-app-shell').first().waitFor();
    await mail.evaluate(()=>{
     document.body.dataset.offlineEvents='0';
     window.addEventListener('next-signal',event=>{
      if(event.detail.name==='dev'&&event.detail.status==='offline')
       document.body.dataset.offlineEvents=String(Number(document.body.dataset.offlineEvents)+1);
     });
    });
    await sibling.close();
    await mail.locator('body[data-friend-status=online][data-offline-events="0"]').waitFor();
    await visibility(true);
    await mail.locator('body[data-friend-status=offline][data-offline-events="1"]').waitFor();
    await g.bringToFront();
    await g.evaluate(()=>{delete document.hasFocus;delete document.hidden;window.dispatchEvent(new Event('focus'))});
    await visibility(false);
    await mail.locator('body[data-friend-status=online]').waitFor();
    await visibility(true);
    await mail.locator('body[data-friend-status=offline][data-offline-events="2"]').waitFor();
    const peer=await liveTest.db.prepare("SELECT uid FROM handles WHERE name='dev'").first('uid');
    const newSocket=mail.waitForEvent('websocket',{predicate:ws=>ws.url().endsWith('/watch')});
    const initialList=newSocket.then(ws=>ws.waitForEvent('framereceived',{predicate:frame=>{
     const packet=JSON.parse(frame.payload);
     return Array.isArray(packet?.presence)&&!packet.uid;
    }}));
    await mail.context().setOffline(true);
    await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
    await mail.context().setOffline(false);
    const snapshot=JSON.parse((await initialList).payload);
    assert.ok(!snapshot.presence.includes(peer));
    assert.ok(snapshot.lastSeen.some(([uid,seen])=>uid===peer&&Number.isSafeInteger(seen)&&seen>0));
    await g.bringToFront();
    await visibility(false);
    await mail.locator('body[data-friend-status=online]').waitFor();
    console.log('Browser reconnection restored last online on the first list and then received the live online update');
   }finally{
    if(!sibling.isClosed())await sibling.close();
    await g.evaluate(()=>{delete document.hasFocus;delete document.hidden});
   }
  }
 }
 const open=async(p,name)=>p.locator('.covo-dm-item .covo-directory-row').filter({hasText:name}).first().click();
 const home=mail.locator('.dc-server-item').filter({has:mail.getByRole('button',{name:'ダイレクトメッセージ',exact:true})}).first();
 await home.waitFor();
 if(process.env.COVO_SETTINGS_TEST){
  const divider=mail.getByRole('separator',{name:'チャンネルリストの幅を調整'});
  await divider.press('End');
  assert.equal(await divider.getAttribute('aria-valuenow'),'380');
  await divider.press('ArrowLeft');
  assert.equal(await divider.getAttribute('aria-valuenow'),'368');
  await divider.press('Enter');
  assert.equal(await divider.getAttribute('aria-valuenow'),'248');
 }
 assert.ok(await home.evaluate(item=>{
  const pill=item.querySelector('.dc-pill').getBoundingClientRect();
  const icon=item.querySelector('button').getBoundingClientRect();
  return Math.abs(pill.top+pill.height/2-icon.top-icon.height/2)<1;
 }));
 await click(mail,"フレンド");
 await mail.setViewportSize({width:1500,height:800});
 const friend=mail.locator(".covo-friend-row").filter({hasText:"dev"});
 await friend.hover();
 const geometry=await friend.evaluate(row=>{
  const list=row.parentElement,
   dot=row.querySelector(".covo-status-dot").getBoundingClientRect();
  return {overflow:list.scrollWidth>list.clientWidth,radius:parseFloat(getComputedStyle(row).borderRadius),
   dot:Math.abs(dot.width-dot.height)};
 });
 assert.equal(geometry.overflow,false);assert.ok(geometry.radius>=8&&geometry.dot<1);
 const seam=await friend.evaluate(row=>{
  const view=row.closest(".covo-friends-view"),section=view.querySelector(".covo-active-friends");
  const line=getComputedStyle(view,"::after"),layout=view.getBoundingClientRect(),body=section.getBoundingClientRect();
  return {offset:Math.abs(layout.right-body.left-body.width),width:line.width,top:line.top,bottom:line.bottom,visible:line.content!== "none"};
 });
 assert.ok(seam.offset<=1&&Math.abs(parseFloat(seam.width)-1)<0.05&&seam.top==="0px"&&seam.bottom==="0px"&&seam.visible,JSON.stringify(seam));
 if(process.env.COVO_SETTINGS_TEST){
  const divider=mail.getByRole("separator",{name:"チャンネルリストの幅を調整"});
  const rect=await divider.boundingBox(),session=await mail.context().newCDPSession(mail);
  const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
  await session.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:1});
  await session.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
  await session.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:x+36,y}]});
  await session.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
  assert.ok(Number(await divider.getAttribute("aria-valuenow"))>248);
  await divider.press("Enter");
  await session.send("Emulation.setTouchEmulationEnabled",{enabled:false});await session.detach();
 }
 await mail.setViewportSize({width:1280,height:800});
 await mail.route("**/direct",async route=>{
  const req=route.request();
  if(req.method()==="POST"&&req.postDataJSON()?.op==="pull")await new Promise(resolve=>setTimeout(resolve,550));
  await route.fallback();
 });
 await open(mail,"dev");
 const skeleton=mail.getByRole("status",{name:"メッセージを読み込んでいます",exact:true});
 await skeleton.waitFor();
 assert.equal(await mail.locator("[data-dm-view]>h2").isVisible(),false);
 assert.equal(await mail.locator(".covo-utility-dialog:not([open]) summary:visible").count(),0);
 assert.equal(await mail.locator("[data-chat-skeleton] .covo-chat-skeleton-header").count(),1);
 assert.equal(await mail.locator("[data-chat-skeleton] .covo-chat-skeleton-composer").count(),1);
 await skeleton.waitFor({state:"hidden"});
 await mail.unroute("**/direct");
 await mail.getByRole("button",{name:"履歴のバックアップ",exact:true}).click();
 const history=mail.getByRole("dialog",{name:"会話の履歴",exact:true});
 await history.getByRole("button",{name:"保存して復元コードを表示",exact:true}).waitFor();
 await history.getByRole("button",{name:"閉じる",exact:true}).click();
 await mail.route("**/direct",async route=>{
  const request=route.request();
  if(request.method()==="POST"&&request.postDataJSON()?.op==="list")await new Promise(resolve=>setTimeout(resolve,550));
  await route.fallback();
 });
 await click(mail,"フレンド");
 await mail.getByRole("status",{name:"フレンドを読み込んでいます",exact:true}).waitFor();
 assert.equal(await mail.locator("[slot=thread]>article:visible").count(),0);
 assert.equal(await mail.locator(".covo-utility-dialog[aria-label=\"会話の履歴\"]").count(),0);
 await mail.locator(".covo-friend-row").filter({hasText:"dev"}).waitFor();
 await mail.unroute("**/direct");
 await open(mail,"dev");
 await g.locator(".covo-send").waitFor();
 const send=async(p,q,v)=>{
  await p.getByLabel('メッセージ',{exact:true}).fill(v);await click(p,'暗号化して送信');
  for(const t of [p,q]){
   const item=t.getByRole('log').getByText(v,{exact:true});
   await item.waitFor();assert.equal(await item.count(),1);
  }
 };
 if(liveTest){
  await mail.getByLabel('メッセージ',{exact:true}).fill('下書き');
  await g.getByText('sora が入力中…').waitFor({timeout:5500});
  console.log('typing received');
 }
 const dmDeliveryEnd=await startSample(liveTest,[mail,g],'dm-delivery');
 await send(mail,g,'はじめまして');
 await dmDeliveryEnd?.();
 await g.getByRole('log').getByRole('button',{name:'soraのプロフィールを表示'}).click();
 const messageProfile=g.getByRole('dialog',{name:'soraのプロフィール'});
 await messageProfile.waitFor();
 if(liveTest){
  await messageProfile.getByLabel('プロフィールの操作').click();
  await messageProfile.getByRole('button',{name:'プロフィール全体を表示'}).click();
  const fullProfile=g.locator('dialog.covo-full-profile[open]');
  await fullProfile.getByRole('button',{name:'詳細プロフィールを閉じる'}).click();
  await fullProfile.waitFor({state:'hidden'});
  await g.getByRole('log').getByRole('button',{name:'soraのプロフィールを表示'}).click();
  await messageProfile.waitFor();
 }
 await g.mouse.click(3,90);
 await messageProfile.waitFor({state:'hidden'});
 await g.getByRole('log').getByRole('button',{name:'soraのプロフィールを表示'}).click();
 await messageProfile.getByRole('button',{name:'ダイレクトメッセージを開く'}).click();
 await messageProfile.waitFor({state:'hidden'});
 await send(g,mail,'返信です');
 if(process.env.COVO_SETTINGS_TEST){
  await composerSettings(mail,g,'メッセージ','個チャ');
  await click(g,'フレンド');
  await g.getByLabel('メッセージ',{exact:true}).waitFor({state:'hidden'});
  await mail.getByLabel('メッセージ',{exact:true}).fill('個チャの未読確認');
  if(process.env.COVO_NOTICE_TEST==='1'){
   await g.bringToFront();
   await mail.getByRole('button',{name:'暗号化して送信'}).dispatchEvent('click');
   const notice=g.getByRole('complementary',{name:'新着メッセージ通知'}).getByRole('button',{name:/ダイレクトメッセージ/});
   await notice.waitFor();
   assert.equal(await notice.locator('..').locator('.covo-notice-meter').count(),1);
  }else await click(mail,'暗号化して送信');
  const badge=g.locator('.covo-dm-item').filter({hasText:'sora'}).locator('.covo-dm-unread');
  await badge.waitFor();
  assert.equal(await badge.textContent(),'');
  await setting(g,'通知','未読バッジを表示',false);
  await badge.waitFor({state:'hidden'});
  await setting(g,'通知','未読バッジを表示',true);
  await badge.waitFor();
  await open(g,'sora');
  await g.getByRole('log').getByText('個チャの未読確認',{exact:true}).waitFor();
  console.log('DM unread badge hidden and restored');
 }
 if(process.env.COVO_DEVICE_SYNC_CHECK==='1'){
  await click(mail,'フレンド');
  await mail.getByLabel('メッセージ',{exact:true}).waitFor({state:'hidden'});
  await mail.context().setOffline(true);
  await g.context().setOffline(true);
  const phone=await newBrowser(375);
  await password(phone,email,false);
  await click(phone,'手元にないのでCovo運営に頼む');
  await phone.locator('output').waitFor();
  await expireDeviceRequest();
  await phone.getByText('この端末でも使いますか？',{exact:true}).waitFor();
  assert.equal(await phone.locator('output').count(),0);
  assert.equal(await phone.locator('.covo-app-shell').count(),0);
  await phone.waitForTimeout(1100);
  await click(phone,'手元にないのでCovo運営に頼む');
  const code=await phone.locator('output').innerText();
  assert.match(code,/^[0-9]{3} [0-9]{3}$/);
  console.log('expired device request returned to choices automatically and could be sent again');
  const other=await newBrowser(375);
  await password(other,email,false);
  await other.getByText('別の端末の申請が残っています',{exact:true}).waitFor();
  assert.equal(await other.locator('output').count(),0);
  await click(phone,'戻る');
  await phone.getByText('端末の承認を待っています',{exact:true}).waitFor();
  await click(reviewer,'端末の申請を確認');
  assert.equal(await reviewer.locator('output').innerText(),code);
  const startupRequests=[];
  const trackStartup=req=>{
   if(req.method()==='POST'&&req.url().endsWith('/direct')&&req.postDataJSON()?.op==='app')startupRequests.push(req);
  };
  phone.on('request',trackStartup);
  await phone.evaluate(()=>{
   const splash=document.querySelector('[data-covo-splash]');
   const steps=[];
   const observer=new MutationObserver(()=>{
    const progress=Number(splash.dataset.progress);
    steps.push({progress,covered:!document.querySelector('main').checkVisibility({visibilityProperty:true})&&
     splash.checkVisibility({visibilityProperty:true}),ready:!!document.querySelector('[data-next-workspace]')?.shadowRoot?.querySelector('.covo-app-shell')});
   });
   observer.observe(splash,{attributes:true,attributeFilter:['data-progress']});
   window.approvalTrace=()=>{observer.disconnect();return steps};
  });
  await click(reviewer,'許可する');
  await phone.locator('.covo-app-shell').first().waitFor();
  await phone.locator('[data-covo-splash]').waitFor({state:'hidden'});
  phone.off('request',trackStartup);
  const steps=await phone.evaluate(()=>window.approvalTrace());
  console.log('approval splash',JSON.stringify(steps), 'app requests',startupRequests.length);
  assert.equal(startupRequests.length,1);
  assert.ok(steps.some(step=>step.progress<=50&&step.progress>0));
  assert.ok(steps.some(step=>step.progress>=79&&step.progress<100));
  assert.ok(steps.every((step,i)=>step.progress>(steps[i-1]?.progress??0)&&(step.progress===100||step.covered)));
  assert.equal(steps.at(-1).progress,100);
  assert.equal(steps.at(-1).ready,true);
  await other.getByText('この端末を追加しますか？',{exact:true}).waitFor();
  assert.equal(await other.locator('.covo-app-shell').count(),0);
  await other.context().close();
  const read=()=>liveTest.db.prepare("SELECT l.joined,r.frozen FROM links l JOIN rooms r ON r.id=l.room WHERE l.uid=(SELECT uid FROM handles WHERE name='sora')").first();
  async function waitForState(predicate){
   for(let i=0;i<60;i++){
    const state=await read();
    if(state&&predicate(state))return state;
    await new Promise(resolve=>setTimeout(resolve,200));
   }
   assert.fail('Unexpected DM device state: '+JSON.stringify(await read()));
  }
  assert.equal((await waitForState(s=>s.joined===null)).frozen,0);
  await mail.bringToFront();
  await mail.context().setOffline(false);
  const state=await waitForState(s=>s.joined>1);
  assert.equal(state.frozen,0);
  assert.equal(await mail.getByLabel('メッセージ',{exact:true}).count(),0);
  await open(phone,'dev');
  await phone.getByRole('log').getByText('返信です',{exact:true}).waitFor();
  await g.context().setOffline(false);
  await send(phone,g,'自動で準備した端末から');
  console.log('DM device prepared without opening either thread, offline did not freeze the room, existing history and new send passed');
  const settings=async(page,section)=>{
   await page.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   if(section!=='マイアカウント')await click(page,section);
  };
  const close=page=>page.getByLabel('設定を閉じる',{exact:true}).click();
  await phone.setViewportSize({width:1280,height:800});
  await settings(phone,'マイアカウント');
  await phone.getByLabel('端末名',{exact:true}).fill('持ち歩き用');
  await click(phone,'端末名を保存');
  await phone.locator('.covo-notice-card').getByText('端末名を保存しました。',{exact:true}).waitFor();
  await close(phone);
  await settings(mail,'マイアカウント');
  await mail.getByLabel('端末名',{exact:true}).fill('持ち歩き用');
  await click(mail,'端末名を保存');
  await mail.getByText('同じ名前の端末があります。別の名前を入力してください。',{exact:true}).waitFor();
  await click(mail,'セキュリティセンター');
  let item=mail.getByRole('listitem',{name:'持ち歩き用',exact:true});
  await item.getByRole('button',{name:'名前を変更',exact:true}).click();
  const unchangedRequests=[];
  const captureNameRequest=request=>{
   if(/\/documents:(?:batchGet|commit)$/.test(new URL(request.url()).pathname))unchangedRequests.push(request.method());
  };
  mail.on('request',captureNameRequest);
  try{
   const save=item.getByRole('button',{name:'端末名を保存',exact:true});
   assert.equal(await save.isDisabled(),true);
   const name=item.getByLabel('端末名',{exact:true});
   await name.fill(' 持ち歩き用 ');
   assert.equal(await save.isDisabled(),true);
   await name.press('Enter');
   assert.deepEqual(unchangedRequests,[]);
  }finally{mail.off('request',captureNameRequest)}
  console.log('unchanged device name: no Firestore read or commit');
  await item.getByLabel('端末名',{exact:true}).fill('出先用');
  await item.getByRole('button',{name:'端末名を保存',exact:true}).click();
  item=mail.getByRole('listitem',{name:'出先用',exact:true});
  await item.getByRole('button',{name:'ログアウト',exact:true}).click();
  await item.getByRole('button',{name:'ログアウトする',exact:true}).click();
  await mail.locator('.covo-notice-card').getByText('選んだ端末からログアウトしました。',{exact:true}).waitFor();
  await phone.getByRole('button',{name:'ログイン',exact:true}).waitFor();
  await new Promise(resolve=>setTimeout(resolve,1100));
  await password(phone,email,false);
  await phone.locator('.covo-app-shell').first().waitFor();
  await item.getByRole('button',{name:'登録を削除',exact:true}).click();
  await item.getByRole('button',{name:'登録を削除する',exact:true}).click();
  await item.waitFor({state:'detached'});
  await phone.locator('.covo-app-shell').first().waitFor({state:'detached'});
  if(await phone.getByRole('button',{name:'ログイン',exact:true}).count())await password(phone,email,false);
  await phone.getByRole('button',{name:'この端末を登録し直す',exact:true}).click();
  await phone.getByRole('button',{name:'この端末を追加する',exact:true}).waitFor();
  assert.equal(await phone.locator('.covo-app-shell').count(),0);
  await close(mail);
  await open(mail,'dev');
  await send(mail,g,'元の端末は利用可能');
  await click(phone,'登録済み端末が使えないのでCovo運営に頼む');
  await phone.getByText('端末を追加しています',{exact:true}).waitFor();
  await click(reviewer,'戻る');
  await reviewer.locator('details.admission-tools').waitFor();
  await click(reviewer,'端末の申請を確認');
  await reviewer.getByText('端末を追加しますか？',{exact:true}).waitFor();
  assert.equal(await reviewer.locator('output').innerText(),await phone.locator('output').innerText());
  await click(reviewer,'許可する');
  await phone.locator('.covo-app-shell').first().waitFor();
  console.log('reused a retired registration as addition');
  if(process.env.COVO_REMOVE_WINDOWS==='1'){
   mail.on('response',async res=>{
    if(!res.url().endsWith('/direct')||res.request().method()!=='POST')return;
    const op=res.request().postDataJSON().op;
    if(!['rotate','pull','send'].includes(op))return;
    const info=await res.json().catch(()=>({}));
    console.log('Removal sync',op,res.status(),info?.epoch,!!info?.committed,!!info?.waiting,!!info?.frozen,info?.removed?.length);
   });
   await phone.addInitScript(()=>{
    window.__COVO_REMOVING__=true;
    window.__COVO_DESKTOP__={version:1,window:async op=>{
     if(op.startsWith('remove-'))sessionStorage.setItem('removal-result',op);
     return true;
    }};
   });
   phone.on('response',res=>{if(res.url().endsWith('/direct')&&res.request().method()==='POST'&&res.request().postDataJSON().op==='stopDevice')console.log('Windows removal status',res.status())});
   phone.once('dialog',async dialog=>{
    console.log('Windows removal prompt',dialog.type());
    if(dialog.type()==='confirm'&&dialog.message().includes('端末登録を解除'))await dialog.accept();
    else await dialog.dismiss();
   });
   await phone.reload();
   await phone.waitForFunction(()=>sessionStorage.getItem('removal-result')!==null,null,{timeout:20000});
   assert.equal(await phone.evaluate(()=>sessionStorage.getItem('removal-result')),'remove-confirmed');
   await send(mail,g,'Windows 版の解除後も利用可能');
   console.log('Windows self removal confirmed and primary still available');
  }
  console.log('current name, remote rename, per-device logout, login without re-enrollment, device removal, and primary unaffected passed');
  return;
 }
 if(process.env.COVO_SIX_TEST){
  const family=[mail];
  for(let n=2;n<=8;n++){
   const fresh=await newBrowser(1280);
   await password(fresh,email,false);
   if(n>=7){
    await fresh.getByText('交換する端末を選んでください').waitFor();
    assert.equal(await fresh.getByText('この端末を追加する',{exact:true}).count(),0);
    await fresh.locator('[data-replace-device-slot="'+(n===7?'2':'1')+'"]').click();
    await click(fresh,'別の登録済み端末で承認する');
   }else if(n===2){
    await click(fresh,'元の端末で承認する');await click(fresh,'普段の端末に申請する');
   }else await click(fresh,'この端末を追加する');
   const code=await fresh.locator('output').innerText();
   {
    const previous=n<=6?family[n-2]:n===7?family[5]:family[0];
    if(n>=7){
     const old=family[n===7?2:1];
     await old.bringToFront();
     await old.waitForTimeout(500);
     assert.equal(await old.getByRole('dialog',{name:'端末の申請'}).count(),0);
    }
    await previous.bringToFront();
    const dialog=previous.getByRole('dialog',{name:'端末の申請'});
    await dialog.waitFor({timeout:10000});
    assert.equal(await dialog.locator('output').innerText(),code);
    await dialog.getByRole('button',{name:'許可する'}).click();
    await dialog.waitFor({state:'hidden',timeout:10000});
   }
   await fresh.locator('.covo-app-shell').first().waitFor();
   console.log('approved device',n);
   if(n>=7){
    assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM devices WHERE uid=(SELECT uid FROM handles WHERE name='sora') AND revoked=1").first()).n,n-6);
    console.log('revoked before joining');
   }
   await open(fresh,'dev');
   await fresh.getByRole('log').getByText('返信です',{exact:true}).waitFor();
   if(n>=7){await family[n===7?2:1].reload();await family[n===7?2:1].getByText('この端末の利用は終了しました').waitFor();family[n===7?2:1]=fresh}
   else family.push(fresh);
   const measure=n===2||n===6;
   const group=[...family,g],calls={},watch=r=>{
    if(!r.url().endsWith('/direct')||r.method()!=='POST')return;
    const op=r.postDataJSON().op;
    calls[op]=(calls[op]??0)+1;bytes+=r.postDataBuffer().length;
   };
   let bytes=0;
   if(measure){
    await fresh.waitForTimeout(1800);
    for(const tab of group)tab.on('request',watch);
   }
   await send(fresh,g,'from '+n);await send(g,fresh,'to '+n);
   for(const tab of family)await tab.getByRole('log').getByText('to '+n,{exact:true}).waitFor();
   if(measure){
    await fresh.waitForTimeout(2000);
    console.log('DM two messages, replicas + peer, request bytes, operations',n,bytes,JSON.stringify(calls));
    const prior=bytes;
    await fresh.waitForTimeout(2200);
    for(const tab of group)tab.off('request',watch);
    console.log('idle POST bodies',bytes-prior);
   }
   console.log('history and bidirectional, replicas',family.length);
  }
  assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM devices WHERE uid=(SELECT uid FROM handles WHERE name='sora') AND revoked=0").first()).n,6);
  if(process.env.COVO_K){
   await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await click(mail,'セキュリティセンター');await mail.getByRole('listitem').filter({has:mail.getByRole('button',{name:'登録を削除',exact:true})}).nth(2).getByRole('button',{name:'登録を削除',exact:true}).click();
   let tries=0;
   await mail.route('**/direct',async route=>{
    if(route.request().method()!=='POST'||route.request().postDataJSON()?.op!=='stopDevice'||++tries>1)return route.continue();
    const result=await route.fetch();if(process.env.COVO_K_INTERRUPT)assert.equal(result.status(),503);else assert.ok(result.ok());await route.abort();
   });
   await click(mail,'登録を削除する');
   await mail.locator('.covo-notice-card').getByText('端末の登録を削除しました。').waitFor({timeout:14000});
   assert.equal(tries,2);await mail.unroute('**/direct');
   await family[3].reload();await family[3].getByText('この端末の利用は終了しました').waitFor();
   await send(family[4],g,'after stop');await send(g,family[5],'still here');
   console.log('lost stop acknowledgement, retry, denied and kept DM passed');
   const reuse=await newBrowser(390);
   await password(reuse,email,false);await click(reuse,'この端末を追加する');
   await reuse.locator('output').waitFor();
   await mail.bringToFront();
   const reuseDialog=mail.getByRole('dialog',{name:'端末の申請'});
   assert.equal(await reuseDialog.locator('output').innerText(),await reuse.locator('output').innerText());
   await reuseDialog.getByRole('button',{name:'許可する'}).click();await reuse.locator('.covo-app-shell').first().waitFor();
   assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM channel_keys WHERE uid=(SELECT uid FROM handles WHERE name='sora') AND retired=0").first()).n,6);
   console.log('stopped slot reusable at 390px');
  }
  console.log('six registered, seventh replaced third, eighth replaced second');return;
 }
 await mail.getByRole('log').getByText('返信です',{exact:true}).click({button:'right'});
 if(liveTest){
  await click(mail,'メッセージを通報');
  const dialog=mail.locator('dialog[open]').filter({hasText:'通報対象'});
  await dialog.locator('select').selectOption('spam');
  await dialog.locator('button[type=submit]').click();
  await mail.getByText('通報を受け付けました。').waitFor({timeout:6000});
  await mail.locator('dialog[open]').getByText('閉じる').click();
  let rightsCalls=0;
  const counter=r=>{if(r.method()==='POST'&&new URL(r.url()).port==='8795'&&r.postData()?.includes('"cmd":"rights"'))rightsCalls++};
  reviewer.on('request',counter);
  await reviewer.getByRole('button',{name:'ストレージ',exact:true}).evaluate(el=>el.click());
  await click(reviewer,'通報センター');await click(reviewer,'通報を開く');
  reviewer.off('request',counter);
  assert.equal(rightsCalls,0);
  console.log('admin tab changes reused loaded rights');
  const restricted=await reviewer.context().newPage();
  await restricted.route('**/direct',async route=>{
   const request=route.request();
   if(request.method()==='POST'&&request.postDataJSON()?.cmd==='rights')return route.fulfill({json:{readStorage:true}});
   await route.fallback();
  });
  await restricted.goto(new URL('/friends#manage',reviewer.url()).href);
  const tabs=restricted.getByRole('navigation',{name:'運営メニュー'});
  await tabs.getByRole('button',{name:'ストレージ',exact:true}).waitFor();
  assert.deepEqual(await tabs.getByRole('button').allTextContents(),['登録申請','ストレージ']);
  await restricted.close();
  await reviewer.getByText('返信です',{exact:true}).waitFor({timeout:6000});
  await reviewer.locator('[aria-labelledby=platform-reports] select').first().selectOption('reviewing');
  await click(reviewer,'対応状況を保存');
  await reviewer.getByRole('complementary',{name:'システム通知'}).getByText('対応状況を更新しました。').waitFor({timeout:7000});
  console.log('report via message menu passed');
  await mail.getByRole('log').getByText('返信です',{exact:true}).click({button:'right'});
 }
 await click(mail,'ピン留め');
 await click(g,'ピン留め一覧');
 await g.getByLabel('ピン留め済みのメッセージ').getByText(/返信です/).waitFor();
 assert.equal(await g.getByRole('log').getByLabel('ピン留め済み',{exact:true}).count(),0);
 await click(g,'ピン留め一覧');
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  await mail.addInitScript(()=>{
   if(window.top===window && ['127.0.0.1','localhost'].includes(location.hostname)){
    if(sessionStorage.getItem('test-web-only'))return;
    window.testNotices=[];
    const historyKey='mock-native-notices';
    const history=async(remove=[])=>{
     const tags=JSON.parse(sessionStorage.getItem(historyKey)||'[]').filter(tag=>!remove.includes(tag));
     sessionStorage.setItem(historyKey,JSON.stringify(tags));
     return tags;
    };
    window.__COVO_DESKTOP__={version:1,activation:async()=>{
     const tag=sessionStorage.getItem('test-activation');
     sessionStorage.removeItem('test-activation');
     if(tag)window.activationConsumed=true;
     return tag;
    },pair:async()=>{
     const token=sessionStorage.getItem('test-pair');
     sessionStorage.removeItem('test-pair');
     return token;
    },window:async()=>true,history,notify:async data=>{
     const tags=await history();
     sessionStorage.setItem(historyKey,JSON.stringify([...new Set([...tags,data.tag])]));
     window.testNotices.push(data);
     return 'submitted';
    }};
   }
  });
 }
 const restoreEnd=await startSample(liveTest,[mail,g],'restore');
 console.log('DM pin received');
 if(liveTest){
  let releaseStyle;
  const delayedStyle=new Promise(resolve=>{releaseStyle=resolve});
  const routedStyles=[];
  const routeStyle=route=>{
   const finish=delayedStyle.then(()=>route.continue());
   routedStyles.push(finish);
   return finish;
  };
  const threadStyle=/\/account\.css(?:\?|$)/;
  await mail.route(threadStyle,routeStyle);
  try{
   await mail.reload({waitUntil:'domcontentloaded'});
   await mail.locator('[data-timeline-pending]').waitFor({state:'attached',timeout:20000});
   const splash=mail.locator('[data-covo-splash]');
   await splash.waitFor({state:'visible'});
   const progress=Number(await splash.getAttribute('data-progress'));
   assert.ok(progress>=79&&progress<100,'progress waits for thread styles '+progress);
   assert.equal(await mail.locator('main').isVisible(),false);
  }finally{
   releaseStyle();
   await Promise.all(routedStyles);
   await mail.unroute(threadStyle,routeStyle);
  }
 }else await mail.reload();
 await mail.getByRole('log').getByText('返信です',{exact:true}).waitFor();
 await mail.locator('[data-covo-splash]').waitFor({state:'hidden'});
 if(process.env.COVO_PROTECTED_TEST==='1')assert.equal(await mail.locator('[data-covo-splash]').getAttribute('data-progress'),'100');
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  const intro=mail.getByRole('dialog',{name:'通知の受け取り方'});
  await intro.getByText('通知を受け取る',{exact:true}).first().waitFor({timeout:12000});
  const lead= intro.getByRole('switch').first();
  assert(await lead.isChecked());
  await lead.click();assert(!await lead.isChecked());
  await lead.click();assert(await lead.isChecked());
  const bounds=await intro.boundingBox();
  assert(Math.abs(bounds.y+bounds.height/2-mail.viewportSize().height/2)<25);
  await intro.getByRole('button',{name:'スキップ'}).click();
 }
 console.log('Reload keeps splash visible until the restored DM is rendered');
 await restoreEnd?.();
 await click(mail,'ピン留め一覧');
 await mail.getByLabel('ピン留め済みのメッセージ').getByText(/返信です/).first().waitFor({timeout:5000});
 await click(mail,'ピン留め一覧');
 console.log('DM pin after reload passed');
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  const tabs=mail.getByRole('tablist',{name:'会話タブ'});
  const message=mail.getByRole('log').getByText('返信です',{exact:true});
  const input=mail.getByLabel('メッセージ',{exact:true});
  await input.fill('タブ下書きの保持');
  const reads=[];
  const capture=r=>{if(r.method()==='POST'&&r.url().endsWith(':8795/direct'))reads.push(r.postDataJSON().op)};
  mail.on('request',capture);
  try{
   const sync=mail.waitForResponse(r=>r.url().endsWith(':8795/direct')&&r.request().method()==='POST');
   await mail.getByRole('button',{name:'このタブを再読み込み',exact:true}).click();
   await mail.keyboard.press('Control+r');
   await sync;
   await mail.waitForTimeout(800);
   assert.equal(await input.inputValue(),'タブ下書きの保持');
   assert.equal(await tabs.getByRole('tab').count(),1);
   console.log('single tab reload operations',reads);
   assert.equal(reads.filter(op=>op==='pull').length,1);
   assert.ok(!reads.some(op=>['app','list','guild'].includes(op)));
  }finally{mail.off('request',capture)}
  const alignment=await mail.locator('.covo-wide-directory-search').evaluate(el=>{
   const header=document.querySelector('[data-timeline]').shadowRoot.querySelector('.covo-chat-header');
   return el.getBoundingClientRect().bottom-header.getBoundingClientRect().bottom;
  });
  console.log('directory header difference',alignment);
  assert.ok(Math.abs(alignment)<1);
  const dmSide=await mail.locator('.covo-dm-profile-track').count();
  await mail.evaluate(()=>{window.originalTimeline=document.querySelector('[data-timeline]')});
  await mail.getByRole('button',{name:'新しいタブ',exact:true}).click();
  const jump=mail.getByRole('dialog',{name:'会話を検索'});
  await jump.getByRole('button',{name:'フレンド',exact:true}).click();
  await message.waitFor({state:'hidden'});
  const slowPull=async route=>{
   if(route.request().method()==='POST'&&route.request().postDataJSON().op==='pull')await mail.waitForTimeout(900);
   await route.continue();
  };
  await mail.route('**/direct',slowPull);
  await tabs.getByRole('tab').first().click();
  await mail.locator('[data-covo-tab-preview]').getByText('返信です',{exact:true}).waitFor({timeout:700});
  assert.equal(await mail.locator('.covo-dm-profile-track').count(),dmSide);
  await message.waitFor();
  await mail.unroute('**/direct',slowPull);
  const waitDraft=()=>mail.waitForFunction(()=>document.querySelector('[data-timeline]')?.shadowRoot?.querySelector('textarea.covo-message-input')?.value==='タブ下書きの保持');
  await waitDraft();
  assert.ok(await mail.evaluate(()=>window.originalTimeline===document.querySelector('[data-timeline]')),'DM timeline reused');
  await mail.evaluate(()=>{delete window.originalTimeline});
  await send(mail,g,'復帰したタブからの送信');
  await input.fill('タブ下書きの保持');
  await tabs.getByRole('tab').last().click({button:'middle'});
  await mail.reload();
  await waitDraft();
  assert.equal(await input.inputValue(),'タブ下書きの保持');
  await input.fill('');
  assert.equal(await tabs.getByRole('tab').count(),1);
  console.log('desktop tab DM draft and room restore passed');
 }
 if(process.env.COVO_CHAT_OPEN==='1'&&liveTest){
  await click(mail,'フレンド');
  const marker=mail.getByRole('log').getByText('返信です',{exact:true});
  await marker.waitFor({state:'hidden'});
  const dmOpenEnd=await startSample(liveTest,[mail],'dm-open');
  await measureChatOpen(mail,'dm',async()=>{
   await mail.locator('.covo-wide-navigation .covo-directory-search').click();
   const search=mail.getByRole('dialog',{name:'ユーザーを検索してDMを開始'});
   await search.getByText('@dev',{exact:true}).waitFor();
   await search.getByRole('textbox').fill('@dev');
   await search.getByText('@dev',{exact:true}).click();
  },marker);
  assert.equal(await mail.getByText('この機能は移行中です。').count(),0);
  console.log('DM search opens the selected friend');
  await dmOpenEnd?.();
 }
 if(process.env.COVO_DM_REOPEN==='1'&&liveTest){
  const home=mail.getByRole('button',{name:'フレンド',exact:true}).first();
  const marker=mail.getByRole('log').getByText('返信です',{exact:true});
  const samples=[];
  const baseline=process.env.COVO_DM_REOPEN_BASELINE==='1';
  const back=async()=>{
   const updated=mail.waitForResponse(r=>r.url().endsWith(':8795/direct')&&
    r.request().method()==='POST'&&r.request().postDataJSON()?.op==='list');
   await home.click();
   assert.ok((await updated).ok());
   await marker.waitFor({state:'hidden'});
  };
  for(let i=0;i<7;i++){
   await back();
   const result=await measureChatOpen(mail,'dm',()=>open(mail,'dev'),marker);
   assert.deepEqual(result.calls,baseline?['list','pull']:['pull']);
   samples.push(result);
  }
  const median=field=>samples.map(x=>x[field]).sort((a,b)=>a-b)[3];
  console.log('DM reopen median',JSON.stringify({
   samples:samples.length,calls:samples[0].calls,requestBytes:median('requestBytes'),
   responseBytes:median('responseBytes'),visibleMs:median('visibleMs')
  }));
  if(!baseline){
   await back();
   let denied=false;
   const endpoint='http://127.0.0.1:8795/direct';
   const rejectFirstPull=async route=>{
    const request=route.request();
    if(!denied&&request.method()==='POST'&&request.postDataJSON()?.op==='pull'){
     denied=true;
     return route.fulfill({status:403,body:'',headers:{'Access-Control-Allow-Origin':new URL(mail.url()).origin}});
    }
    return route.fallback();
   };
   await mail.route(endpoint,rejectFirstPull);
   try{
    const result=await measureChatOpen(mail,'dm',()=>open(mail,'dev'),marker);
    assert.deepEqual(result.calls,['pull','list','pull']);
    assert.ok(denied);
    console.log('DM reopen recovers from a rejected pull via directory refresh');
   }finally{await mail.unroute(endpoint,rejectFirstPull)}
  }
 }
 await mail.locator('.covo-app-shell[data-theme=light][data-bubbles] .covo-send').waitFor();
 await g.setViewportSize({width:375,height:800});
 await g.reload();
 await g.locator('.covo-mobile-layer[data-open=false]').waitFor({state:'attached'});
 await g.getByRole('log').getByText('返信です',{exact:true}).waitFor();
 await click(g,'一覧に戻る');
 await g.locator('.covo-mobile-workspace .covo-dm-item .covo-directory-row').first().click();
 if(liveTest){
  const editor=g.getByLabel('メッセージ',{exact:true});
  const draftMark=g.locator('.covo-mobile-workspace .covo-dm-item').getByRole('img',{name:'下書きあり'});
  const value='入力途中のDM\n2行目  ';
  await editor.fill(value);
  await click(g,'一覧に戻る');
  await draftMark.waitFor();
  await g.reload();
  await g.waitForFunction(text=>document.querySelector('[data-timeline]')?.shadowRoot?.querySelector('textarea.covo-message-input')?.value===text,value);
  await click(g,'一覧に戻る');
  await draftMark.waitFor();
  await g.locator('.covo-mobile-workspace .covo-dm-item .covo-directory-row').first().click();
  await editor.fill('同時送信B');
  await click(g,'一覧に戻る');
  await draftMark.waitFor();
  await g.locator('.covo-mobile-workspace .covo-dm-item .covo-directory-row').first().click();
 }
 if(process.env.COVO_DESKTOP_CHECK==='1'&&liveTest)await mail.evaluate(()=>{
  Object.defineProperty(document,'hasFocus',{value:()=>false,configurable:true});
  window.dispatchEvent(new Event('blur'));
 });
 const nine=liveTest&&process.env.COVO_DESKTOP_NINE==='1'&&process.env.COVO_DESKTOP_CHECK==='1';
 const slots=mail.getByRole('tablist',{name:'会話タブ'}).getByRole('tab');
 const subscriptions=[];
 const socketWatch=()=>subscriptions.push('socket');
 if(nine){
  mail.on('websocket',socketWatch);
  for(let i=1;i<9;i++){
   await mail.evaluate(()=>window.dispatchEvent(new CustomEvent('covo-background-tab',{cancelable:true,detail:{key:'home'}})));
   await slots.nth(i).waitFor({timeout:4000});
  }
 }
 const concurrentEnd=await startSample(liveTest,[mail,g],'dm-concurrent');
 await Promise.all([send(mail,g,'同時送信A'),send(g,mail,'同時送信B')]);
 await concurrentEnd?.();
 if(nine){
  assert.equal(await slots.count(),9);
  for(let i=8;i>0;i--)await slots.nth(i).click({button:'middle'});
  mail.off('websocket',socketWatch);
  assert.deepEqual(subscriptions,[]);
  console.log('Nine conversation tabs shared the existing socket during simultaneous delivery');
 }
 if(process.env.COVO_DESKTOP_CHECK==='1'&&liveTest){
  await mail.waitForFunction(()=>window.testNotices?.some(n=>n.text==='同時送信B'),null,{timeout:6000});
  const incoming=await mail.evaluate(()=>window.testNotices.filter(n=>n.text==='同時送信B'));
  assert.equal(incoming.length,1);
  assert.equal(incoming[0].current,true);
  assert.match(incoming[0].tag,/^[a-zA-Z0-9_-]{16}$/);
  await click(mail,'フレンド');
  await mail.getByRole('log').getByText('同時送信B',{exact:true}).waitFor({state:'hidden'});
  await mail.evaluate(()=>{delete document.hasFocus;window.dispatchEvent(new Event('focus'))});
  if(process.env.COVO_COLD_CLICK==='1'){
   await mail.evaluate(tag=>sessionStorage.setItem('test-activation',tag),incoming[0].tag);
   await mail.reload();
   await mail.waitForFunction(()=>window.activationConsumed===true,null,{timeout:12000});
   console.log('Protocol activation consumed after cold reload');
  }else await mail.evaluate(tag=>window.dispatchEvent(new CustomEvent('covo-native-activation',{detail:tag})),incoming[0].tag);
  await mail.getByRole('log').getByText('同時送信B',{exact:true}).waitFor({timeout:7000});
  const windowsTabs=mail.getByRole('tablist',{name:'会話タブ'}).getByRole('tab');
  assert.equal(await windowsTabs.count(),2);
  await windowsTabs.first().click({button:'middle'});
  await mail.bringToFront();
  await mail.waitForFunction(tag=>!JSON.parse(sessionStorage.getItem('mock-native-notices')||'[]').includes(tag),incoming[0].tag,{timeout:7000});
  console.log('desktop DM visible receipt cleared the matching Windows notification');
  console.log('desktop DM decrypted once and authenticated notification opened the right conversation');
 }
 if(liveTest){
  await click(g,'一覧に戻る');
  await g.locator('.covo-mobile-workspace .covo-dm-item').getByRole('img',{name:'下書きあり'}).waitFor({state:'hidden'});
  await g.locator('.covo-mobile-workspace .covo-dm-item .covo-directory-row').first().click();
  console.log('DM draft survives navigation and reload, and its pencil clears after successful send');
 }
 await g.context().setOffline(true);
 await mail.getByLabel('メッセージ',{exact:true}).fill('復帰後に確認');
 await click(mail,'暗号化して送信');
 await mail.getByRole('log').getByText('復帰後に確認',{exact:true}).waitFor();
 await g.context().setOffline(false);
 await g.getByRole('log').getByText('復帰後に確認',{exact:true}).waitFor();
 const expectedMessages=(process.env.COVO_SETTINGS_TEST?7:5)+Number(process.env.COVO_DESKTOP_CHECK==='1');
 for(const t of [mail,g]){
  assert.equal(await t.getByRole('log').locator('article.covo-message').count(),expectedMessages);
  assert.ok(await t.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 const records=liveTest?(await liveTest.db.prepare('SELECT * FROM events').all()).results:await host.audit();
 assert.equal(records.length,expectedMessages);
 assert.doesNotMatch(JSON.stringify(records),/はじめまして|返信です|同時送信|復帰したタブ|復帰後/);
 await mail.waitForTimeout(1000);
 const idleEnd=await startSample(liveTest,[mail,g],'idle');
 const before=requests;
 await mail.waitForTimeout(2000);assert.equal(requests,before);
 await idleEnd?.();
 console.log('shell encrypted roundtrip, reload, requests',before,'idle 0',liveTest?count():JSON.stringify(host.metrics()));
 if(process.env.COVO_DESKTOP_CHECK==='1'&&liveTest){
  const previous=await mail.evaluate(()=>{
   Object.defineProperty(document,'hidden',{value:true,configurable:true});
   document.dispatchEvent(new Event('visibilitychange'));
   return window.testNotices.length;
  });
  try{
   // Longer than the browser's ten-second background grace period.
   await mail.waitForTimeout(11000);
   await verifySticker(g,mail,true,async()=>{
    await mail.waitForFunction(n=>window.testNotices.length>n,previous,{timeout:6000});
    const tag=await mail.evaluate(()=>window.testNotices.at(-1).tag);
    assert.ok(await mail.evaluate(t=>JSON.parse(sessionStorage.getItem('mock-native-notices')).includes(t),tag));
    await mail.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))});
   });
   assert.equal(await mail.evaluate(()=>window.testNotices.length),previous+1);
   console.log('desktop notification after background grace period passed');
  }finally{
   await mail.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))});
  }
 }else await verifySticker(g,mail,true);
 if(process.env.COVO_MEMBER_TEST&&liveTest){
  await click(mail,'フレンド');
  const messages=['既読位置の確認1','既読位置の確認2'];
  for(const text of messages){
   await g.getByLabel('メッセージ',{exact:true}).fill(text);
   await click(g,'暗号化して送信');
   await g.getByRole('log').getByText(text,{exact:true}).waitFor();
  }
  const receipt=text=>g.locator('article.covo-message').filter({has:g.getByText(text,{exact:true})}).locator('.covo-read-label');
  assert.equal(await receipt(messages[1]).count(),0);
  await mail.bringToFront();
  await open(mail,'dev');
  for(const text of messages)await receipt(text).waitFor();
  console.log('Latest DM read position marks both recent posts read');
 }
 if(liveTest&&process.env.COVO_DEVICE_FOCUS_TEST==='1'){
  const extra=await newBrowser(390);
  try{
   await password(extra,email,false);
   await click(extra,'元の端末で承認する');
   await click(extra,'普段の端末に申請する');
   await extra.getByLabel('6桁の確認番号').waitFor();
   await mail.bringToFront();
   const approval=mail.getByRole('dialog',{name:'端末の申請'});
   await approval.waitFor();
   assert.equal(await approval.locator('output').innerText(),await extra.locator('output').innerText());
   await approval.getByRole('button',{name:'心当たりがない・断る'}).click();
   await approval.waitFor({state:'hidden'});
   console.log('background device request opened on the original device on focus, without manual refresh');
  }finally{await extra.context().close()}
 }
 if(liveTest){
  let profileRequests=0;
  const noteRequests=[];
  const trackProfile=request=>{
   if(request.method()!=='POST'||new URL(request.url()).port!=='8795')return;
   const payload=request.postDataJSON();
   if(payload?.op==='profileDetails')profileRequests++;
   if(payload?.op==='profileNote')noteRequests.push({operation:payload.data?.body===undefined?'read':'save',bytes:Buffer.byteLength(request.postData())});
  };
  g.on('request',trackProfile);
  const toggle=g.getByRole('button',{name:'プロフィール表示を切り替える'});
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  const profilePane=g.locator('.covo-dm-profile');
  await profilePane.getByRole('button',{name:'プロフィール全体を表示'}).waitFor();
  const avatar=g.locator('.covo-dm-item .covo-dm-avatar').first();
  if(await avatar.isVisible()){
   const selected=g.locator('.covo-dm-item .covo-directory-row[aria-current]');
   const activeConversation=await selected.allTextContents();
   await avatar.click();
   await g.getByRole('dialog',{name:/のプロフィール$/}).waitFor();
   assert.deepEqual(await selected.allTextContents(),activeConversation);
   await g.keyboard.press('Escape');
  }
  const composer=g.locator('.covo-thread-surface .covo-composer');
  const dock=g.locator('.covo-desktop-userdock');
  if(await dock.isVisible()){
   const [input,dockBox]=await Promise.all([composer.boundingBox(),dock.boundingBox()]);
   assert.ok(Math.abs(input.y-dockBox.y)<=2&&Math.abs(input.height-dockBox.height)<=2,JSON.stringify({input,dockBox}));
  }
  const resize=g.getByRole('separator',{name:'個チャのプロフィールの幅'});
  if(await resize.isVisible()){
   await resize.hover({position:{x:3,y:30}});
   const before=Number(await resize.getAttribute('aria-valuenow'));
   const box=await resize.boundingBox();
   const logBox=await g.getByRole('log').boundingBox();
   assert.ok(box.x-logBox.x-logBox.width>=3);
   await g.mouse.move(box.x+3,box.y+30);
   await g.mouse.down();
   await g.mouse.move(box.x-21,box.y+30,{steps:4});
   await g.mouse.up();
   await resize.evaluate((el,before)=>new Promise((resolve,reject)=>{
    const updated=()=>Number(el.getAttribute('aria-valuenow'))>before;
    if(updated()){resolve();return;}
    const observer=new MutationObserver(()=>{if(updated()){clearTimeout(end);observer.disconnect();resolve()}});
    const end=setTimeout(()=>{observer.disconnect();reject(Error('Profile width did not increase'));},1500);
    observer.observe(el,{attributes:true,attributeFilter:['aria-valuenow']});
   }),before);
   await resize.press('Home');
   assert.equal(await resize.getAttribute('aria-valuenow'),'232');
  }
  if(await resize.isVisible()){
   const search=g.locator('.covo-dm-search-dock input');
   await search.fill('プロフィールテスト');
   await g.getByRole('region',{name:'メッセージ検索'}).waitFor();
   await search.press('Escape');
   await g.getByRole('region',{name:'メッセージ検索'}).waitFor({state:'hidden'});
   const input=await composer.boundingBox(),card=await profilePane.locator('.covo-dm-profile-card').boundingBox();
   assert.ok(card.x-input.x-input.width>=6&&card.x-input.x-input.width<=10);
  }
  const panelRequests=profileRequests;
  await profilePane.getByRole('button',{name:'プロフィール全体を表示'}).click();
  const profile=g.locator('dialog.covo-full-profile[open]');
  await profile.locator('dt').getByText('フレンドになった日').waitFor();
  await profile.locator('dt:has-text("フレンドになった日") + dd').filter({hasText:/\d{4}年\d{1,2}月\d{1,2}日/}).waitFor();
  await profile.getByRole('button',{name:'共通のサーバー 0'}).click();
  await profile.getByText('共通のサーバーはありません。').waitFor();
  assert.ok(profileRequests<=1 && profileRequests>=panelRequests);
  assert.deepEqual(noteRequests,[]);
  await profile.getByRole('button',{name:'プロフィール',exact:true}).click();
  await profile.locator('.covo-profile-note summary').click();
  const memo=profile.getByRole('textbox',{name:'メモ（自分だけに表示）'});
  await memo.fill('個人メモの保存確認');
  await profile.getByRole('button',{name:'メモを保存'}).click();
  await profile.getByText('メモを保存しました。').waitFor();
  assert.equal(await liveTest.db.prepare('SELECT body FROM next_profile_notes').first('body'),'個人メモの保存確認');
  await profile.getByRole('button',{name:'詳細プロフィールを閉じる'}).click();
  await profile.waitFor({state:'hidden'});
  if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
  await profilePane.getByRole('button',{name:'プロフィール全体を表示'}).click();
  await profile.locator('.covo-profile-note summary').click();
  await memo.waitFor();
  assert.equal(await memo.inputValue(),'個人メモの保存確認');
  await profile.getByRole('button',{name:'詳細プロフィールを閉じる'}).click();
  await profile.waitFor({state:'hidden'});
  if(await toggle.getAttribute('aria-expanded')==='true')await toggle.click();
  const searchToggle=g.getByRole('button',{name:'復号済みメッセージを検索'});
  await searchToggle.click();
  const search=g.getByLabel('メッセージ本文を検索');
  const calls=[];
  const collect=request=>{
   if(request.method()==='POST'&&new URL(request.url()).port==='8795')calls.push(request.postDataJSON());
  };
  g.on('request',collect);
  try{
   for(const query of ['復帰後に確認','同時送信A','実際には存在しない文字列']){
    await search.fill(query);
    const results=g.getByRole('region',{name:'メッセージ検索'});
    if(query.startsWith('実際')){
     await results.getByText('0件',{exact:true}).waitFor();
    }else{
     const hit=results.getByRole('button',{name:new RegExp(query)});
     await hit.getByText('sora',{exact:true}).waitFor();
     await hit.locator('img').waitFor();
    }
    await g.waitForTimeout(370);
   }
   assert.ok(calls.every(call=>call.op!=='pull'&&!JSON.stringify(call).includes('実際には存在しない文字列')));
   console.log('loaded DM searches triggered no history requests');
  }finally{g.off('request',collect)}
  await search.press('Escape');
  await g.getByRole('region',{name:'メッセージ検索'}).waitFor({state:'hidden'});
  g.off('request',trackProfile);
  assert.deepEqual(noteRequests.map(row=>row.operation),['read','save','read']);
  console.log('Profile note request bodies',JSON.stringify(noteRequests));
  console.log('DM sidebar and full profile reused their shared details lookup');
 }
 if(process.env.COVO_ATTACHMENT_CHECK==='1')await verifyMediaTransport(g,mail,liveTest, process.env.COVO_STORAGE_ACTIONS==='1'?reviewer:undefined);
 if(process.env.COVO_ATTACHMENT_RACE==='1')await verifyAttachmentRace(g,mail);
 if(process.env.COVO_RESUME==='1'){
  let lists=0;
  const measure=r=>{if(r.method()==='POST'&&new URL(r.url()).port==='8795'){
   try{if(r.postDataJSON().op==='list')lists++}catch{}
  }};
  const resumeEnd=await startSample(liveTest,[mail,g],'resume');
  mail.on('request',measure);
  await mail.evaluate(()=>{
   window.dispatchEvent(new Event('pagehide'));
   window.dispatchEvent(new Event('pageshow'));
   document.dispatchEvent(new Event('visibilitychange'));
   window.dispatchEvent(new Event('online'));
  });
  await mail.waitForTimeout(1600);
  mail.off('request',measure);
  console.log('three resume events, directory calls',lists);
  await resumeEnd?.();
  assert.equal(lists,1);
  if(liveTest){
   let watchCount=0;
   const capture=socket=>{
    if(socket.url().endsWith('/watch'))watchCount++;
   };
   lists=0;
   mail.on('websocket',capture);
   mail.on('request',measure);
   try{
    await mail.context().setOffline(true);
    await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
    const fresh=mail.waitForRequest(r=>r.method()==='POST'&&r.url().endsWith('/direct')&&r.postDataJSON()?.op==='list');
    await mail.context().setOffline(false);
    await mail.evaluate(()=>window.dispatchEvent(new Event('online')));
    const response=await (await fresh).response();
    assert.ok(response?.ok());
    await mail.evaluate(()=>{
     window.dispatchEvent(new Event('pageshow'));
     document.dispatchEvent(new Event('visibilitychange'));
     window.dispatchEvent(new Event('online'));
    });
    await mail.waitForTimeout(700);
    console.log('offline recovery and late online, watches',watchCount,'directory calls',lists);
    assert.equal(watchCount,1);
    assert.equal(lists,1);
   }finally{
    mail.off('websocket',capture);
    mail.off('request',measure);
   }
   const {room}=await liveTest.db.prepare('SELECT room FROM friends WHERE welcome IS NOT NULL').first();
   const messages=['復帰試験 1','復帰試験 2','復帰試験 3'];
   await resumeBurst(mail,room,async()=>{
    for(const text of messages){
     await g.getByLabel('メッセージ',{exact:true}).fill(text);
     await click(g,'暗号化して送信');
     await g.getByRole('log').getByText(text,{exact:true}).waitFor();
    }
   },async()=>{
    const timeline=mail.getByRole('log');
    await timeline.getByText(messages.at(-1),{exact:true}).waitFor();
    assert.deepEqual(await timeline.getByText(/^復帰試験 [123]$/).allTextContents(),messages);
   },body=>body.op==='pull'&&body.room===room);
  }
 }
 if(process.env.COVO_SEVEN==='1'){
  const old=await mail.context().newPage();
  old.setDefaultTimeout(9000);
  old.on('console',m=>{if(/^direct/.test(m.text()))console.log('legacy',m.text().slice(0,80))});
  old.on('pageerror',e=>console.log('legacy',e.message.slice(0,100)));
  await old.goto(mail.url().split('#')[0]+'#published-contract');
  const openOld=old.getByRole('button',{name:'@dev と話す'});
  await old.getByRole('log').or(openOld).first().waitFor().catch(async()=>console.log('legacy controls',await old.getByRole('button').allTextContents()));
  if(await openOld.isVisible())await openOld.click();
  await old.getByRole('log').getByText(/復帰後に確認/).first().waitFor();
  await old.getByLabel('メッセージ',{exact:true}).fill('旧呼出から新版');
  await click(old,'送信');
  await g.getByRole('log').getByText('旧呼出から新版',{exact:true}).waitFor();
  await g.getByLabel('メッセージ',{exact:true}).fill('新版から旧呼出');
  await click(g,'暗号化して送信');
  await old.getByRole('log').getByText(/新版から旧呼出/).first().waitFor();
  await old.close();await mail.bringToFront();
  console.log('published 7 argument contract DM roundtrip passed');
 }
 if(process.env.COVO_BASELINE==='1'){
  if(process.env.COVO_DESKTOP_CHECK==='1')await measureWithdrawal(liveTest,g,mail,'dm',text=>send(g,mail,text));
  else await measureWithdrawal(liveTest,mail,g,'dm',text=>send(mail,g,text));
 }
 if(liveTest)return guild({open,send,mail,g,click,verifyReviewer,newBrowser,liveTest,count,reviewer,password,email,selectGoogle});
 await host.block();
 await mail.getByLabel('メッセージ',{exact:true}).fill('ブロック後');
 await click(mail,'暗号化して送信');
 await mail.getByText('再接続',{exact:true}).waitFor();
 assert.equal(await mail.getByRole('log').count(),0);
 assert.equal((await host.audit()).length,expectedMessages+1);
 await mail.locator('summary').filter({hasText:'端末の確認・ログアウト'}).click();
 await click(mail,'ログアウト');await mail.getByText('ログイン',{exact:true}).first().waitFor();
 console.log('blocked send, cleared history and logout passed');
}

async function guild({open,send,mail,g,click,verifyReviewer,newBrowser,liveTest,count,reviewer,password,email,selectGoogle}){
 const see=(p,v)=>p.getByText(v,{exact:true}).first().waitFor();
 const post=async(p,text)=>{
  await p.getByLabel('グループメッセージ',{exact:true}).fill(text);
  await click(p,'グループメッセージを送信');
 };
 const both=[mail,g];
 await g.setViewportSize({width:1280,height:800});
 await click(mail,'サーバーを追加');
 await mail.locator('input[name=serverName]').fill('放課後');
 await cropImage(mail.getByRole('dialog',{name:'サーバーを追加・参加'}).locator('[data-image-kind=server]'));
 await click(mail,'新規作成');
 await mail.getByLabel('グループメッセージ',{exact:true}).waitFor();
 assert.equal(await mail.getByText('所有者　·　1 / 30人',{exact:true}).isVisible(),false);
 const initialIcon=(await liveTest.db.prepare("SELECT icon FROM guilds WHERE title='放課後'").first()).icon;
 assert.match(initialIcon,/^data:image\/(webp|jpeg);base64,/);
 await mail.locator('.dc-server-icon[aria-label="放課後"] img').waitFor();
 await mail.locator('.covo-server-title').click();
 const settingsItem=mail.getByRole('button',{name:'サーバー設定',exact:true});
 await settingsItem.hover();
 await mail.mouse.down();
 await settingsItem.evaluate(el=>new Promise((ok,reject)=>{
  setTimeout(()=>el.isConnected?ok():reject(Error('server menu closed during pointer down')),175);
 }));
 await mail.mouse.up();
 const description=mail.getByPlaceholder('サーバーの雰囲気や参加ルールなどを記入...');
 await description.fill('テスト用の部屋');
 await click(mail,'変更を保存');
 const noticeStack=mail.getByRole('complementary',{name:'システム通知'});
 await noticeStack.getByText('設定を保存しました。',{exact:true}).last().waitFor();
 assert.ok((await noticeStack.boundingBox()).y<80);
 if(process.env.COVO_NOTICE_TEST==='1'){
  const viewport=mail.viewportSize();
  await mail.setViewportSize({width:390,height:600});
  await mail.evaluate(()=>{
   const prefix='covo-system-notices/';
   const uid=Object.keys(localStorage).find(key=>key.startsWith(prefix)).slice(prefix.length);
   for(let index=1;index<=24;index++)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message:'通知テスト '+index}}));
  });
  const cards=noticeStack.locator('article');
  await cards.filter({hasText:'通知テスト 24'}).waitFor({state:'attached'});
  assert.equal(await cards.count(),1);
  await noticeStack.getByRole('button',{name:/20件の通知を表示/}).click();
  assert.equal(await cards.count(),20);
  const scroller=noticeStack.locator('.covo-notice-scroll');
  await noticeStack.locator('.covo-notice-scroll[data-fade=true]').waitFor({state:'attached',timeout:2000}).catch(async error=>{
   console.log('notice scroll geometry',await scroller.evaluate(el=>({scroll:el.scrollHeight,client:el.clientHeight,style:getComputedStyle(el).maxHeight,overflow:getComputedStyle(el).overflowY})));
   throw error;
  });
  assert.equal(await cards.first().locator('p').textContent(),'通知テスト 24');
  await scroller.evaluate(el=>el.scrollTop=el.scrollHeight);
  assert.ok(await scroller.evaluate(el=>el.scrollTop>0));
  await mail.mouse.click(4,300);
  await noticeStack.waitFor({state:'hidden',timeout:10000});
  await mail.setViewportSize(viewport);
  await mail.keyboard.press('Escape');
  await description.waitFor({state:'hidden'});
  await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
  const dialog=mail.getByRole('dialog',{name:'ユーザー設定'});
  await dialog.getByRole('button',{name:'通知',exact:true}).click();
  const settings=dialog.getByRole('region',{name:'システム通知の履歴'});
  await settings.getByRole('button',{name:'履歴を開く'}).click();
  const archive=mail.getByRole('dialog',{name:'システム通知の履歴'});
  assert.equal(await archive.getByRole('listitem').count(),20);
  const first=archive.getByRole('listitem').first();
  await mail.bringToFront();
  await mail.context().grantPermissions(['clipboard-read','clipboard-write']);
  await first.getByRole('button',{name:'通知をコピー'}).click();
  assert.equal(await mail.evaluate(()=>navigator.clipboard.readText()),'通知テスト 24');
  await first.getByRole('button',{name:'通知を削除'}).click();
  assert.equal(await archive.getByRole('listitem').count(),19);
  await archive.getByLabel('履歴を最小化').click();
  await archive.waitFor({state:'hidden'});
  await settings.getByRole('button',{name:'履歴を開く'}).click();
  assert.equal(await archive.getByRole('listitem').count(),19);
  await mail.keyboard.press('Escape');
  await archive.waitFor({state:'hidden'});
  await dialog.getByLabel('設定を閉じる',{exact:true}).click();
  await mail.locator('.covo-server-title').click();
  await click(mail,'サーバー設定');
  await description.waitFor();
  console.log('notification queue, overflow, expiry, clipboard, history cap and deletion passed');
 }
 assert.equal((await liveTest.db.prepare('SELECT description FROM guilds').first()).description,'テスト用の部屋');
 const settingsPane=mail.getByRole('region',{name:'放課後 のサーバー設定'});
 if(process.env.COVO_LINKS_CHECK==='1'){
  const code=crypto.randomUUID().replaceAll('-','');
  await liveTest.db.prepare("INSERT INTO guild_share_links SELECT ?,id,owner,unixepoch()+600,21 FROM servers WHERE id IN (SELECT id FROM guilds WHERE title='放課後')").bind(code).run();
  try{
   await settingsPane.getByRole('button',{name:'招待',exact:true}).click();
   const url=settingsPane.getByRole('textbox',{name:/の招待URL$/});
   await url.waitFor({timeout:6000});
   assert.equal(new URL(await url.inputValue()).searchParams.get('invite'),code);
   await settingsPane.getByText(/作成者.*（自分）/).waitFor();
   await settingsPane.getByText(/残り21回/).waitFor();
   await settingsPane.getByRole('button',{name:'サーバー概要',exact:true}).click();
   await description.waitFor();
   console.log('Server settings invite URL, sender and remaining uses passed');
  }finally{await liveTest.db.prepare('DELETE FROM guild_share_links WHERE code=?').bind(code).run()}
 }
 await settingsPane.getByRole('navigation',{name:'設定項目'}).waitFor();
 const wide=mail.viewportSize();
 await mail.setViewportSize({width:390,height:844});
 await settingsPane.getByRole('button',{name:'チャンネルに戻る'}).waitFor();
 await mail.locator('.covo-mobile-layer').waitFor({state:'attached'});
 const paneSize=await settingsPane.evaluate(el=>({scroll:el.scrollWidth,width:el.clientWidth}));
 assert.ok(paneSize.width>0&&paneSize.scroll<=paneSize.width,JSON.stringify(paneSize));
 await mail.setViewportSize(wide);
 const iconEditor=mail.locator('[data-image-kind=server]');
 await cropImage(iconEditor);
 await click(mail,'変更を保存');
 await mail.locator('.dc-server-icon[aria-label="放課後"] img').waitFor();
 const savedIcon=(await liveTest.db.prepare("SELECT icon FROM guilds WHERE title='放課後'").first()).icon;
 assert.match(savedIcon,/^data:image\/(webp|jpeg);base64,/);
 assert.ok(savedIcon.length<=8192);
 await iconEditor.getByRole('button',{name:'初期画像に戻す'}).click();
 await click(mail,'変更を保存');
 await mail.locator('.dc-server-icon[aria-label="放課後"] img').waitFor({state:'hidden'});
 assert.equal((await liveTest.db.prepare("SELECT icon FROM guilds WHERE title='放課後'").first()).icon,'');

 await mail.keyboard.press('Escape');await description.waitFor({state:'hidden'});
 const selectedMarker='.dc-server-item[data-active="true"]:has(button[aria-label="放課後"]) .dc-pill';
 const markerStyle=locator=>locator.evaluate(el=>{
  const {width,maxHeight,left,backgroundColor,borderTopRightRadius}=getComputedStyle(el);
  return {width:Math.round(parseFloat(width)),maxHeight,left,backgroundColor,borderTopRightRadius,height:el.style.height};
 });
 const desktopMarker=await markerStyle(mail.locator(selectedMarker+':visible'));
 assert.equal(desktopMarker.height,'36px');
 assert.equal(desktopMarker.width,4);
 await mail.setViewportSize({width:390,height:844});
 const mobileMenu=mail.getByRole('region',{name:'モバイルナビゲーション'});
 await click(mail,'一覧に戻る');
 assert.deepEqual(await markerStyle(mobileMenu.locator(selectedMarker)),desktopMarker);
 await mobileMenu.locator('.covo-server-title').click();
 await mobileMenu.getByRole('button',{name:'サーバー設定',exact:true}).click();
 await settingsPane.getByRole('button',{name:'サーバーアイコンを変更'}).waitFor();
 await settingsPane.getByRole('button',{name:'チャンネルに戻る'}).click();
 await mail.setViewportSize(wide);
 const splitter=mail.getByRole('separator',{name:'メンバー一覧の幅'});
 await splitter.press('ArrowLeft');
 assert.equal(await splitter.getAttribute('aria-valuenow'),'252');
 const boundary=async()=>{
  const handle=await splitter.boundingBox();
  const members=await mail.locator('.covo-member-list').boundingBox();
  const history=await mail.getByRole('log').boundingBox();
  assert.ok(Math.abs(handle.x-members.x)<1,'resize handle must begin on the member pane edge');
  assert.ok(handle.x-history.x-history.width>=3,'scrollbar and resize target must have separate hit areas');
  assert.equal(await splitter.evaluate(el=>getComputedStyle(el,'::after').left),'0px');
  return handle;
 };
 const handle=await boundary();
 await mail.mouse.move(handle.x+handle.width/2,handle.y+120);
 await mail.mouse.down();
 await mail.mouse.move(handle.x+handle.width/2+24,handle.y+120,{steps:4});
 await mail.mouse.up();
 assert.ok(Math.abs(Number(await splitter.getAttribute('aria-valuenow'))-228)<=1);
 await boundary();
 await click(mail,'メンバー管理');
 await mail.getByRole('heading',{name:'メンバー管理'}).waitFor();
 await splitter.waitFor({state:'hidden'});
 await click(mail,'サーバー一覧');
 const directory=mail.locator('[data-next-server-panel="directory"]');
 await directory.getByRole('heading',{name:'サーバー一覧'}).waitFor();
 await mail.locator('.covo-app-shell').waitFor();
 const desktop=mail.viewportSize();
 await mail.setViewportSize({width:390,height:844});
 await mail.locator('.covo-mobile-layer').waitFor({state:'attached'});
 const sizes=await directory.evaluate(el=>({scroll:el.scrollWidth,visible:el.clientWidth}));
 assert.ok(sizes.visible>0&&sizes.scroll<=sizes.visible,JSON.stringify(sizes));
 await directory.getByRole('button',{name:'放課後'}).click();
 await directory.waitFor({state:'hidden'});
 await mail.locator('[data-timeline]').waitFor();
 assert.equal(await mail.locator('.covo-mobile-layer').getAttribute('data-open'),'false');
 await mail.setViewportSize(desktop);
 await splitter.waitFor();
 await click(reviewer,'サーバー');
 await reviewer.getByText('サーバー情報を編集',{exact:true}).first().waitFor({timeout:6000});
 await click(reviewer,'チャンネル・ロール管理');
 await reviewer.locator('option[value="createChannel"]').waitFor({state:'attached',timeout:6000});
 await click(reviewer,'登録申請');await click(reviewer,'サーバー');
 await click(reviewer,'サーバー削除');
 await reviewer.locator('input[name=confirmation]').waitFor({timeout:6000});
 await click(reviewer,'登録申請');await click(reviewer,'サーバー');
 await click(reviewer,'サーバー情報を編集');
 await reviewer.locator('input[name=name]').first().waitFor({timeout:6000});
 await click(reviewer,'登録申請');
 console.log('guild created and updated');
 if(process.env.COVO_11X_TEST==='1'){
  await mail.locator('.covo-server-title').click();await click(mail,'友達を招待');
  await click(mail,'共有招待リンクを作成');
  const share=mail.getByRole('textbox',{name:'リンクを共有'});
  await share.waitFor();
  const href=await share.inputValue();
  await mail.goto(href);
  const preview=mail.getByRole('dialog',{name:'サーバー招待'});
  await preview.getByRole('heading',{name:'放課後'}).waitFor();
  await preview.getByRole('button',{name:'今はしない'}).click();
  await mail.locator('.covo-server-title').click();await click(mail,'友達を招待');
  await share.waitFor();
  assert.equal(await share.inputValue(),href);
  await click(mail,'共有リンクを無効にする');
  await share.waitFor({state:'hidden'});
  await click(mail,'チャンネルに戻る');
  await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
  await click(mail,'履歴を表示');
  await mail.getByRole('region',{name:'操作履歴'}).getByText(/共有招待リンクを無効化/).waitFor();
  await mail.keyboard.press('Escape');
  console.log('shared link navigation, restoration, revocation and audit UI passed');
 }
 const rail=mail.locator('button[aria-label="放課後"]').first();
 await rail.click({button:'right'});
 mail.once('dialog',d=>d.accept('学校'));
 await mail.getByRole('menuitem',{name:'フォルダーを作成'}).click();
 const group=mail.getByRole('button',{name:'フォルダー 学校'});
 await group.waitFor({timeout:6000});
 await rail.click({button:'right'});
 await mail.getByRole('menuitem',{name:'フォルダーから出す'}).click();
 await group.waitFor({state:'hidden',timeout:6000});
 console.log('folder creation and removal passed');
 if(process.env.COVO_ORDER_TEST==='1'){
  const title='並び順の試験';
  await click(mail,'サーバーを追加');
  await mail.locator('input[name=serverName]').fill(title);
  await click(mail,'新規作成');
  await mail.locator('.covo-server-title').getByText(title,{exact:true}).waitFor();
  const serverButtons=mail.locator('.covo-wide-navigation [data-rail-server] button');
  const railOrder=()=>serverButtons.evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label')));
  const original=await railOrder();
  const saveOrder=mail.getByRole('button',{name:'並び順を保存'});
  assert.equal(await saveOrder.count(),0);
  await serverButtons.first().press('Alt+ArrowDown');
  await saveOrder.waitFor();
  const draft=[...original].reverse();
  assert.deepEqual(await railOrder(),draft);
  assert.equal(await mail.locator('.covo-conversation').evaluate(el=>Boolean(el.closest('[inert][data-server-order-muted]'))),true);
  assert.equal(await liveTest.db.prepare("SELECT definition FROM next_folders WHERE id='@server-order'").first(),null);
  let writes=0;
  const directRoute='http://127.0.0.1:8795/**';
  async function failFirstSave(route){
   let body;
   try{body=route.request().postDataJSON()}catch{}
   if(body?.op==='serverOrder'&&++writes===1)return route.abort();
   return route.fallback();
  }
  await mail.route(directRoute,failFirstSave);
  await saveOrder.click();
  await mail.getByRole('status').filter({hasText:'保存失敗'}).waitFor();
  assert.deepEqual(await railOrder(),draft);
  assert.equal(await liveTest.db.prepare("SELECT definition FROM next_folders WHERE id='@server-order'").first(),null);
  await saveOrder.click();
  await mail.locator('[data-server-order-controls]').waitFor({state:'hidden'});
  await mail.unroute(directRoute,failFirstSave);
  assert.equal(writes,2);
  assert.equal(await mail.locator('.covo-conversation').evaluate(el=>Boolean(el.closest('[inert][data-server-order-muted]'))),false);
  await mail.reload();
  await serverButtons.last().waitFor();
  assert.deepEqual(await railOrder(),draft);
  await click(mail,title);
  await mail.locator('.covo-server-title').getByText(title,{exact:true}).waitFor();
  await mail.locator('.covo-server-title').click();
  await click(mail,'サーバーを削除');
  await click(mail,'完全に削除する');
  await mail.locator('.covo-server-title').waitFor({state:'detached'});
  await click(mail,'放課後');
  await mail.locator('.covo-server-title').getByText('放課後',{exact:true}).waitFor();
  console.log('server order stays local until save, locks the workspace, retries and survives reload');
 }
 await mail.getByText('イベント',{exact:true}).first().click();
 await click(mail,'イベントを作成');
 await mail.getByPlaceholder('例: 週末デザインレビュー会').fill('テスト予定');
 await click(mail,'イベントを公開');
 await see(mail,'テスト予定');
 await mail.getByRole('button',{name:/参加予定.*1/}).click();
 await mail.getByRole('button',{name:/興味あり.*0/}).waitFor();
 await mail.getByLabel('イベントを削除').click();
 await see(mail,'予定されているイベントはありません');
 await mail.keyboard.press('Escape');
 console.log('events UI passed');
 await click(mail,'一般');
 await post(mail,'参加前の本文');await see(mail,'参加前の本文');
 await click(mail,'メンバー管理');
 await mail.getByText('フレンドを招待',{exact:true}).click();
 await click(mail,'招待する');
 await mail.getByText('招待を取り消す',{exact:true}).first().waitFor();
 const invite=(await liveTest.db.prepare("SELECT ticket FROM guild_invites").first()).ticket;
 const inviteInbox=g.getByRole('button',{name:'受信ボックス',exact:true}).first();
 await inviteInbox.click();
 await g.locator('[aria-label="受信ボックス"]').getByText(/さんからのサーバー招待/).waitFor({timeout:8000});
 await inviteInbox.click();
 console.log('Friend invitation delivered to inbox');
 await click(g,'公開サーバーを発見');
 await g.getByPlaceholder(/招待コード/).fill(invite);
 if(process.env.COVO_EPOCH_RACE==='1'){
  await click(mail,'チャンネルに戻る');
  const editor=mail.getByLabel('グループメッセージ',{exact:true});
  const retained=await editor.elementHandle();
  let release,observed;
  const gate=new Promise(resolve=>{release=resolve});
  const first=new Promise(resolve=>{observed=resolve});
  const sent=[];
  const direct='http://127.0.0.1:8795/direct';
  const hold=async route=>{
   const data=route.request().postDataJSON();
   if(data.op==='channel'&&data.cmd==='publish'){
    sent.push(data.post);
    if(sent.length===1){observed();await gate;}
   }
   await route.continue();
  };
  await mail.route(direct,hold);
  try{
   await post(mail,'参加と同時の送信');
   await Promise.race([first,new Promise((_,reject)=>setTimeout(()=>reject(Error('publish not sent')),7000))]);
   await click(g,'参加する');
   await g.locator('.covo-server-title').waitFor({timeout:6500});
   release();
   await mail.getByRole('log').getByText('参加と同時の送信',{exact:true}).waitFor();
   await g.getByRole('log').getByText('参加と同時の送信',{exact:true}).waitFor();
   assert.equal(sent.length,2);
   assert.equal(sent[0].id,sent[1].id);
   assert.ok(sent[1].epoch>sent[0].epoch);
   assert.equal(await retained.evaluate(el=>el.isConnected),true);
   const committed=await liveTest.db.prepare('SELECT count(*) n FROM channel_posts WHERE id=?').bind(sent[0].id).first('n');
   assert.equal(committed,1);
   console.log('join during publish: one retry, same post id and editor, both clients received the message');
   await click(mail,'メンバー管理');
  }finally{release();await mail.unroute(direct,hold);}
 }else{
  await click(g,'参加する');
  await g.locator('.covo-server-title').waitFor({timeout:6500});
 }
 console.log('discovery join passed');
 await g.locator('.covo-server-title').click();
 await click(g,'サーバーから脱退');
 const leavePrompt=g.getByRole('alertdialog',{name:'サーバーから脱退'});
 await leavePrompt.getByText('キャンセル').click();
 await leavePrompt.waitFor({state:'hidden'});
 await g.locator('.covo-server-title').waitFor();
 await g.getByRole('button',{name:'サーバーから脱退',exact:true}).first().waitFor({state:'hidden'});
 await g.locator('.covo-server-title').click();
 await click(g,'サーバーから脱退');
 await leavePrompt.getByText('脱退する').click();
 await g.locator('.covo-server-title').waitFor({state:'detached',timeout:6000});
 assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM members WHERE room LIKE 'srv/%' AND role='out'").first()).n,1);
 const section=mail.locator('details[data-invite]');
 if(!await section.evaluate(el=>el.open))await mail.getByText('フレンドを招待',{exact:true}).click();
 await click(mail,'招待する');
 await mail.getByText('招待を取り消す',{exact:true}).first().waitFor();
 const reinvite=(await liveTest.db.prepare('SELECT ticket FROM guild_invites').first()).ticket;
 assert.notEqual(reinvite,invite);
 await click(g,'公開サーバーを発見');
 await g.getByPlaceholder(/招待コード/).fill(reinvite);
 await click(g,'参加する');
 await g.locator('.covo-server-title').waitFor({timeout:6500});
 console.log('sidebar leave and fresh invitation passed');
 await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
 await mail.getByRole('button',{name:/^ロール・権限(?:\s*\d+)?$/}).click();
 await click(mail,'ロールを作成');
 if(process.env.COVO_NOTICE_TEST==='1'){
  for(const width of [1280,390]){
   await mail.setViewportSize({width,height:800});
   await mail.getByRole('button',{name:'削除',exact:true}).click();
   const dialog=mail.getByRole('dialog',{name:'ロールの削除確認'});
   const bounds=await dialog.boundingBox();
   assert.ok(bounds.width<=416&&bounds.x>=0&&bounds.x+bounds.width<=width);
   await dialog.getByRole('button',{name:'キャンセル'}).click();
  }
  await mail.setViewportSize({width:1280,height:800});
 }
 await mail.locator('input[value="新しいロール"]').fill('部員');
 const administrator=mail.getByRole('switch',{name:'管理者（全権限）'});
 await administrator.click();
 assert.equal(await administrator.getAttribute('aria-checked'),'true');
 await click(mail,'ロールを保存');
 await mail.getByRole('button',{name:'変更を破棄'}).waitFor({state:'hidden'});
 assert.equal((await liveTest.db.prepare('SELECT count(*) n FROM guild_administrator').first()).n,1);
 await administrator.click();
 await mail.getByRole('switch',{name:'ロールの管理',exact:true}).click();
 await click(mail,'ロールを保存');
 await mail.getByRole('button',{name:'変更を破棄'}).waitFor({state:'hidden'});
 assert.equal((await liveTest.db.prepare('SELECT count(*) n FROM guild_delegation').first()).n,1);
 await mail.getByText('部員',{exact:true}).first().waitFor();
 const members=mail.getByRole('button',{name:/メンバー管理/}).filter({has:mail.locator('span')});
 await members.click();
 await mail.getByPlaceholder('メンバーを検索...').fill('dev');
 const grant=mail.getByRole('button',{name:/部員/});
 await click(mail,'devをタイムアウト');
 await click(mail,'適用する');
 await mail.getByRole('button',{name:'タイムアウト解除'}).waitFor();
 await click(mail,'タイムアウト解除');
 await mail.getByRole('button',{name:'タイムアウト解除'}).waitFor({state:'hidden'});
 await grant.click();
 await click(mail,'割り当てを保存');
 await mail.getByRole('button',{name:/部員/}).locator('svg.lucide-check').first().waitFor();
 await mail.keyboard.press('Escape');await description.waitFor({state:'hidden'});
 await g.locator('.covo-server-title').click();await click(g,'サーバー設定');
 const roleTab=g.getByRole('button',{name:/^ロール・権限(?:\s*\d+)?$/});
 await roleTab.click();
 assert.equal(await g.getByRole('switch',{name:'管理者（全権限）'}).isDisabled(),true);
 await g.keyboard.press('Escape');
 console.log('owner admin toggle and delegated role settings passed');
 if(process.env.COVO_ROLE_COLOR_TEST==='1'){
  await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).first().click();
  const appearance=mail.getByRole('dialog',{name:'ユーザー設定'});
  await appearance.getByRole('button',{name:'外観',exact:true}).click();
  await appearance.getByText('ライト',{exact:true}).click();
  await appearance.getByLabel('設定を閉じる',{exact:true}).click();
  const rolesTab=mail.getByRole('button',{name:/^ロール・権限(?:\s*\d+)?$/});
  await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
  await rolesTab.click();await click(mail,'ロールを作成');
  await mail.locator('input[value="新しいロール"]').fill('先輩');
  await mail.getByRole('button',{name:'カスタムロールカラー'}).click();
  const palette=mail.getByRole('button',{name:'カスタムカラーをパレットで選ぶ'});
  await palette.click({position:{x:85,y:24}});
  await palette.locator('.covo-role-color-point').waitFor();
  await palette.press('Escape');
  await palette.waitFor({state:'hidden'});
  await click(mail,'ロールを保存');
  const discard=mail.getByRole('button',{name:'変更を破棄'});
  await discard.waitFor({state:'hidden'});
  const roleColor=await liveTest.db.prepare("SELECT color FROM team_roles WHERE name='先輩'").first('color');
  assert.ok(roleColor&&roleColor.toLowerCase()!=='#949cf7');
  const chosenColor='rgb('+[1,3,5].map(i=>parseInt(roleColor.slice(i,i+2),16)).join(', ')+')';
  await members.click();
  await mail.getByPlaceholder('メンバーを検索...').fill('dev');
  const higher=mail.getByRole('button',{name:/先輩/});
  await higher.scrollIntoViewIfNeeded();
  const assignedChip=mail.locator('[data-role-chip][aria-pressed=true]').filter({hasText:'部員'});
  const source=await higher.boundingBox(),target=await assignedChip.boundingBox();
  assert.ok(source&&target);
  await mail.mouse.move(source.x+source.width/2,source.y+source.height/2);
  await mail.mouse.down();
  await mail.mouse.move(target.x+4,target.y+target.height/2,{steps:10});
  await mail.mouse.up();
  await higher.locator('svg.lucide-check').waitFor();
  const staged=await liveTest.db.prepare("SELECT count(*) n FROM team_grants g JOIN team_roles r ON r.server=g.server AND r.id=g.role WHERE r.name='先輩'").first('n');
  assert.equal(staged,0);
  await click(mail,'割り当てを保存');
  await mail.locator('.covo-member-role-actions').waitFor({state:'hidden'});
  const ordering=JSON.parse((await liveTest.db.prepare("SELECT ordering FROM member_role_order WHERE json_array_length(ordering)=2").first()).ordering);
  assert.equal((await liveTest.db.prepare('SELECT name FROM team_roles WHERE id=?').bind(ordering[0]).first()).name,'先輩');
  await mail.keyboard.press('Escape');await description.waitFor({state:'hidden'});
  await click(mail,'一般');await click(g,'一般');
  await post(g,'ロール色の確認');
  const message=mail.getByRole('log').getByText('ロール色の確認',{exact:true});
  await message.waitFor();
  const author=mail.locator('article.covo-message').filter({hasText:'ロール色の確認'}).locator('.covo-message-author');
  const member=mail.locator('.covo-member-list').getByText('dev',{exact:true});
  const profile=mail.getByRole('dialog',{name:'devのプロフィール'});
  async function verifyRoleDisplay(color,first,second){
   const expected=el=>el.evaluate((node,color)=>{
    const token=getComputedStyle(node).getPropertyValue('--covo-role-ink').trim();
    if(!token)return color;
    const swatch=document.createElement('span');
    swatch.style.color=`color-mix(in srgb, ${color} ${token}, var(--dc-text-primary))`;
    node.append(swatch);
    const adjusted=getComputedStyle(swatch).color;
    swatch.remove();
    return adjusted;
   },color);
   const expectedAuthor=await expected(author);
   await author.evaluate(async(el,color)=>{
    const until=Date.now()+5000;
    while(getComputedStyle(el).color!==color&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,50));
   },expectedAuthor);
   assert.equal(await author.evaluate(el=>getComputedStyle(el).color),expectedAuthor);
   assert.equal(await member.evaluate(el=>getComputedStyle(el).color),await expected(member));
   await author.click();
   const name=profile.getByText('dev',{exact:true});
   assert.equal(await name.evaluate(el=>getComputedStyle(el).color),await expected(name));
   const frame=await profile.evaluate(el=>({padding:parseFloat(getComputedStyle(el).paddingTop),border:parseFloat(getComputedStyle(el).borderTopWidth)}));
   assert.equal(frame.padding,1);
   assert.ok(frame.border>.75&&frame.border<1.25,JSON.stringify(frame));
   assert.equal(await profile.evaluate((el,[first,second])=>{
    const labels=[...el.querySelectorAll('span')];
    const higher=labels.find(node=>node.textContent===first);
    const lower=labels.find(node=>node.textContent===second);
    return Boolean(higher&&lower&&(higher.compareDocumentPosition(lower)&Node.DOCUMENT_POSITION_FOLLOWING));
   },[first,second]),true);
   await mail.keyboard.press('Escape');await profile.waitFor({state:'hidden'});
  }
  await verifyRoleDisplay(chosenColor,'先輩','部員');
  await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
  await rolesTab.click();
  await mail.getByRole('button',{name:'先輩',exact:true}).click();
  await mail.getByLabel(/ロールの順位/).fill('0');
  await click(mail,'ロールを保存');await discard.waitFor({state:'hidden'});
  await mail.keyboard.press('Escape');await description.waitFor({state:'hidden'});
  await click(mail,'一般');
  await verifyRoleDisplay(chosenColor,'先輩','部員');
  const remoteMember=g.locator('.covo-member-list').getByText('dev',{exact:true});
  await remoteMember.click();
  const remoteProfile=g.getByRole('dialog',{name:'devのプロフィール'});
  await remoteProfile.waitFor();
  await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
  await members.click();
  await mail.getByPlaceholder('メンバーを検索...').fill('dev');
  const assigned=mail.locator('[data-role-chip][aria-pressed=true]');
  const blue=await assigned.filter({hasText:'先輩'}).boundingBox();
  const purple=await assigned.filter({hasText:'部員'}).boundingBox();
  assert.ok(blue&&purple);
  const beforeReorder=await liveTest.db.prepare('SELECT ordering FROM member_role_order WHERE json_array_length(ordering)=2').first('ordering');
  await mail.mouse.move(blue.x+blue.width/2,blue.y+blue.height/2);
  await mail.mouse.down();
  await mail.mouse.move(purple.x+purple.width+9,purple.y+purple.height/2,{steps:10});
  await mail.mouse.up();
  assert.equal(await liveTest.db.prepare('SELECT ordering FROM member_role_order WHERE json_array_length(ordering)=2').first('ordering'),beforeReorder);
  await click(mail,'割り当てを保存');
  await mail.locator('.covo-member-role-actions').waitFor({state:'hidden'});
  await remoteProfile.getByText('dev',{exact:true}).evaluate(async el=>{
   const end=Date.now()+5000;
   while(getComputedStyle(el).color!=='rgb(148, 156, 247)'&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,50));
  });
  assert.equal(await remoteProfile.getByText('dev',{exact:true}).evaluate(el=>getComputedStyle(el).color),'rgb(148, 156, 247)');
  await g.keyboard.press('Escape');
  await mail.keyboard.press('Escape');await description.waitFor({state:'hidden'});
  await click(mail,'一般');
  await verifyRoleDisplay('rgb(148, 156, 247)','部員','先輩');
  await mail.reload();
  await message.waitFor();
  await verifyRoleDisplay('rgb(148, 156, 247)','部員','先輩');
  console.log('Saved per-member role order updates the profile, member list and previous messages, across sessions and reload');
 }
 await mail.locator('.covo-server-title').click();await click(mail,'チャンネルを作成');
 const form=mail.locator('form').filter({has:mail.getByPlaceholder('新しいチャンネル')});
 await form.getByText('アナウンス',{exact:true}).click();
 await form.locator('input[name=category]').fill('クラブ');
 await form.getByPlaceholder('新しいチャンネル').fill('部室');
 await form.locator('select[name=gate]').selectOption({label:'部員 と所有者のみ'});
 await form.getByRole('button',{name:'チャンネルを作成',exact:true}).click();
 const channelLink=g.locator('.covo-wide-navigation').getByText('部室',{exact:true}).first();
 await channelLink.waitFor();
 await g.locator('.covo-wide-navigation').getByText('クラブ',{exact:true}).first().waitFor();
 await g.locator('.covo-wide-navigation svg.lucide-megaphone').first().waitFor();
 console.log('category and announcement received');
 await channelLink.click({button:'right'});
 await g.getByRole('menuitem',{name:'チャンネルをミュート'}).click();
 await channelLink.click({button:'right'});
 await g.getByRole('menuitem',{name:'通知をオンにする'}).click();
 await channelLink.click();
 await g.setViewportSize({width:375,height:800});
 await post(mail,'限定投稿');await see(g,'限定投稿');
 console.log('private delivered');
 await g.setViewportSize({width:1280,height:800});
 if(liveTest){
  const editor=g.getByLabel('グループメッセージ',{exact:true});
  const row=g.locator('.covo-wide-navigation .covo-directory-row').filter({hasText:'部室'});
  const draftMark=row.getByRole('img',{name:'下書きあり'});
  const text='入力途中のチャンネル投稿';
  await editor.fill(text);
  await draftMark.waitFor();
  await click(g,'一般');
  await g.getByPlaceholder('一般 にメッセージ').waitFor();
  assert.equal(await editor.inputValue(),'');
  await row.getByText('部室',{exact:true}).click();
  await g.waitForFunction(value=>document.querySelector('[data-timeline]')?.shadowRoot?.querySelector('textarea.covo-message-input')?.value===value,text);
  await editor.fill('');
  await draftMark.waitFor({state:'hidden'});
  console.log('Channel drafts are isolated by room and marked in the sidebar');
 }
 if(process.env.COVO_CHANNEL_SWITCH==='1'){
  const marker=g.getByRole('log').getByText('限定投稿',{exact:true});
  const general=async()=>{
   await click(g,'一般');
   await marker.waitFor({state:'hidden'});
   await g.getByLabel('グループメッセージ',{exact:true}).waitFor();
  };
  const baseline=process.env.COVO_CHANNEL_SWITCH_BASELINE==='1';
  const samples=[];
  for(let i=0;i<7;i++){
   await general();
   const result=await measureChatOpen(g,'server',()=>channelLink.click(),marker);
   assert.deepEqual(result.calls,baseline?['guild/show','channel/history']:['channel/history']);
   samples.push(result);
  }
  const median=field=>samples.map(x=>x[field]).sort((a,b)=>a-b)[3];
  console.log('channel switch median',JSON.stringify({
   samples:samples.length,calls:samples[0].calls,requestBytes:median('requestBytes'),
   responseBytes:median('responseBytes'),visibleMs:median('visibleMs')
  }));
  if(!baseline){
   await general();
   const endpoint='http://127.0.0.1:8795/direct';
   let denied=false;
   const rejectFirstHistory=async route=>{
    const request=route.request();
    const body=request.method()==='POST'?request.postDataJSON():null;
    if(!denied&&body?.op==='channel'&&body.cmd==='history'&&body.room.startsWith('chn/')){
     denied=true;
     return route.fulfill({json:{error:'membership'},headers:{'Access-Control-Allow-Origin':new URL(g.url()).origin}});
    }
    return route.fallback();
   };
   await g.route(endpoint,rejectFirstHistory);
   try{
    const result=await measureChatOpen(g,'server',()=>channelLink.click(),marker);
    assert.deepEqual(result.calls,['channel/history','guild/show+history']);
    assert.ok(denied);
    console.log('channel switch reloads server overview after membership rejection');
   }finally{await g.unroute(endpoint,rejectFirstHistory)}
  }
 }
 await post(mail,'@部員 お知らせ');await see(g,'@部員 お知らせ');
 const roleInbox=g.getByRole('button',{name:'受信ボックス',exact:true}).first();
 await roleInbox.click();
 await g.waitForTimeout(400);
 await g.getByText('メンション',{exact:true}).first().click();
 await g.locator('[aria-label="受信ボックス"]').getByText('@部員 お知らせ',{exact:true}).waitFor({timeout:7000});
 await roleInbox.click();
 await g.setViewportSize({width:375,height:800});
 console.log('role inbox passed');
 await post(mail,'運営削除の確認');await see(g,'運営削除の確認');
 const candidate=await liveTest.db.prepare("SELECT room,id FROM channel_posts WHERE room LIKE 'chn/%' ORDER BY seq DESC LIMIT 1").first();
 await click(reviewer,'サーバー');
 const moderatorDeleteEnd=await startSample(liveTest,[mail,g,reviewer],'moderator-delete');
 await click(reviewer,'メッセージ削除');
 await reviewer.locator('input[name=channel]').fill(candidate.room);
 await reviewer.locator('input[name=target]').fill(candidate.id);
 await reviewer.locator('input[name=reason]').fill('qa');
 await selectGoogle(reviewer,'本人確認して削除','reviewer@example.com');
 await reviewer.getByRole('complementary',{name:'システム通知'}).getByText(/非表示にする更新を記録/).waitFor({timeout:6500});
 for(const p of [mail,g])await p.getByText('運営削除の確認',{exact:true}).waitFor({state:'hidden',timeout:6500});
 await click(reviewer,'登録申請');
 console.log('admin removal on both clients passed');
 await moderatorDeleteEnd?.();
 if(process.env.COVO_BASELINE==='1'){
  if(process.env.COVO_DESKTOP_CHECK==='1')await measureWithdrawal(liveTest,g,mail,'channel',text=>post(g,text));
  else await measureWithdrawal(liveTest,mail,g,'channel',text=>post(mail,text));
 }
 await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
 await mail.getByLabel(/^親チャンネル/).selectOption({label:'#部室'},{timeout:5000});
 await mail.getByLabel('スレッド名',{exact:true}).fill('分室');
 await click(mail,'スレッドを作成');
 await mail.waitForFunction(()=>document.body.textContent.includes('分室'),null,{timeout:6000});
 await mail.keyboard.press('Escape');
 assert.equal(await liveTest.db.prepare("SELECT count(*) n FROM next_threads t JOIN team_channels p ON p.id=t.parent JOIN team_channels c ON c.id=t.id WHERE c.gate=p.gate").first('n'),1);
 console.log('private thread passed');
 await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
 await mail.getByRole('button',{name:/^ロール・権限(?:\s*\d+)?$/}).click();
 await members.click();await mail.getByPlaceholder('メンバーを検索...').fill('dev');
 await grant.click();await click(mail,'割り当てを保存');await g.getByText('限定投稿',{exact:true}).waitFor({state:'hidden'});
 await mail.keyboard.press('Escape');
 const restricted=mail.locator('.covo-wide-navigation').getByText('部室',{exact:true}).first();
 await restricted.click({button:'right'});
 await mail.getByRole('menuitem',{name:'チャンネルを編集'}).click();
 await click(mail,'チャンネルを削除');await click(mail,'削除確定');
 await restricted.waitFor({state:'detached'});
 assert.equal(await liveTest.db.prepare("SELECT count(*) n FROM channel_posts WHERE room LIKE 'chn/%'").first('n'),0);
 assert.equal(await liveTest.db.prepare('SELECT count(*) n FROM next_threads').first('n'),0);
 console.log('channel removal passed');
 await g.setViewportSize({width:1280,height:800});
 assert.equal(await g.getByLabel('グループメッセージ',{exact:true}).count(),0);
 console.log('private revoked');
 await g.context().setOffline(true);
 await g.evaluate(async()=>{
  const req=indexedDB.open('covo-next-direct');
  const db=await new Promise(resolve=>req.onsuccess=()=>resolve(req.result));
  const tx=db.transaction('local','readwrite'),store=tx.objectStore('local');
  const keys=store.getAllKeys();
  keys.onsuccess=()=>{
   const prefix=keys.result.find(k=>k.startsWith('key/')).slice(4);
   const id='chn/11111111-1111-4111-8111-111111111111';
   for(const part of ['outgoing/'+id,'parts/outgoing/'+id,'mls-upload/'+id,'channel-mls/'+JSON.stringify(['Covo channel MLS v1',id,9])])store.put({fixture:true},prefix+part);
  };
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject});db.close();
 });
 await g.waitForTimeout(300);
 await g.context().setOffline(false);
 await g.reload();
 await g.locator('.covo-app-shell').waitFor();
 await roleInbox.click();
 await g.getByText('メンション',{exact:true}).first().click();
 await g.waitForTimeout(650);
 assert.equal(await g.getByText('@部員 お知らせ',{exact:true}).count(),0);
 assert.equal(await g.getByText('限定投稿',{exact:true}).count(),0);
 await roleInbox.click();
 if(!await g.locator('.covo-server-title').count())await click(g,(await liveTest.db.prepare("SELECT title FROM guilds WHERE id LIKE 'srv/%'").first()).title);
 assert.equal(await g.evaluate(async()=>{
  const req=indexedDB.open('covo-next-direct');
  const db=await new Promise(resolve=>req.onsuccess=()=>resolve(req.result));
  const keys=db.transaction('local').objectStore('local').getAllKeys();
  const all=await new Promise(resolve=>keys.onsuccess=()=>resolve(keys.result));db.close();
  return all.filter(k=>k.includes('11111111-1111-4111-8111-111111111111')).length;
 }),0);
 console.log('reconnect and local cleanup after private removal passed');
 for(const p of both)await click(p,'一般');
 await g.getByLabel('グループメッセージ',{exact:true}).waitFor();
 assert.equal(await g.getByText('参加前の本文',{exact:true}).count(),0);
 const calls=new Map();
 const channelDeliveryReadEnd=await startSample(liveTest,[mail,g],'channel-delivery-read');
 const baselineTraffic=await liveTest?.traffic?.();
 const deliveryTimes=[],keyRequests=[],previewScans=[];
 const trafficSince=async start=>{
  const end=await liveTest.traffic();
  const delta=Object.fromEntries(Object.keys(end).filter(k=>k!=='tables').map(k=>[k,end[k]-start[k]]));
  if(end.tables)delta.tables=end.tables.map((tables,i)=>Object.fromEntries(Object.entries(tables).flatMap(([name,value])=>{
   const prior=start.tables[i][name]??{count:0,reads:0};
   return value.count===prior.count?[]:[[name,[value.count-prior.count,value.reads-prior.reads]]];
  })));
  return delta;
 };
 let phase='open';
 let bytes=0;
 const collect=r=>{
  if(r.method()!=='POST'||new URL(r.url()).port!=='8795')return;
  bytes+=r.postDataBuffer()?.length??0;
  try{const {op,cmd}=r.postDataJSON();const key=[op,cmd].filter(Boolean).join('/');
   if(/^[a-zA-Z/]+$/.test(key))calls.set(key,(calls.get(key)??0)+1);
   if(key==='channel/history'&&r.postDataJSON().scan)previewScans.push(phase);
   if(baselineTraffic&&key==='channel/keys'){
    const {kind,pool}=r.postDataJSON();
    keyRequests.push({phase,side:both.indexOf(r.frame().page()),kind:['join','pool','recover','commit','welcome'].includes(kind)?kind:'other',pool:!!pool});
   }
  }catch{}
 };
 for(const p of both)p.on('request',collect);
 const before=count();
 const pinned=mail.getByLabel('ピン留め済みのメッセージ');
 const pinToggle=mail.getByRole('button',{name:'ピン留め一覧',exact:true});
 await pinToggle.click();
 await pinned.getByText('表示できるピン留めはありません。').waitFor();
 await pinToggle.press('Escape');
 await pinned.waitFor({state:'hidden'});
 for(const [from,to,label] of [[mail,g,'A'],[g,mail,'B']]){
  phase=label;
  const start=performance.now();
  await post(from,'サーバーテスト'+label);await see(to,'サーバーテスト'+label);
  deliveryTimes.push(Math.round(performance.now()-start));
 }
 phase='receipt';
 await see(g,'既読 1');
 if(process.env.COVO_RESUME==='1'){
  const {room}=await liveTest.db.prepare("SELECT id AS room FROM guilds WHERE title='放課後'").first();
  const sent=mail.getByRole('log').getByText('サーバーテストB',{exact:true});
  await resumeBurst(g,'edit/'+room,async()=>{
   for(const name of ['ピン留め','ピン留めを外す','ピン留め']){
    await sent.click({button:'right'});
    await mail.getByLabel('メッセージの操作').getByRole('button',{name,exact:true}).click();
    await sent.click({button:'right'});
    await mail.getByLabel('メッセージの操作').getByRole('button',{name:name==='ピン留め'?'ピン留めを外す':'ピン留め',exact:true}).waitFor();
    await mail.keyboard.press('Escape');
   }
  },async()=>{
   await g.getByRole('button',{name:'ピン留め一覧',exact:true}).click();
   await g.getByLabel('ピン留め済みのメッセージ').getByText(/サーバーテストB/).waitFor();
   await g.getByRole('button',{name:'ピン留め一覧',exact:true}).press('Escape');
  },body=>{
   if(body.op==='channel')return body.cmd==='history'&&body.room===room;
   // Reconnect can include the initial history in the directory request.
   const view=body.op==='list'?body.activeGuild:body.op==='guild'&&body.cmd==='show'?body:null;
   return view?.room===room&&!!view.history;
  });
  await sent.click({button:'right'});
  await mail.getByLabel('メッセージの操作').getByRole('button',{name:'ピン留めを外す',exact:true}).click();
  await g.getByRole('button',{name:'ピン留め一覧',exact:true}).click();
  await g.getByLabel('ピン留め済みのメッセージ').getByText('表示できるピン留めはありません。').waitFor();
  await g.getByRole('button',{name:'ピン留め一覧',exact:true}).press('Escape');
 }
 const sentForPin=mail.getByRole('log').getByText('サーバーテストA',{exact:true});
 const authorReceipt=mail.getByRole('log').locator('article').filter({has:mail.getByText('サーバーテストA',{exact:true})}).locator('.covo-read-label');
 const checkAuthorReceipt=async()=>{await authorReceipt.waitFor({timeout:8000});assert.equal(await authorReceipt.innerText(),'既読 1')};
 await checkAuthorReceipt();
 await channelDeliveryReadEnd?.();
 if(process.env.COVO_DESKTOP_CHECK==='1'&&liveTest){
  await mail.waitForFunction(()=>window.testNotices?.some(n=>n.text==='サーバーテストB'),null,{timeout:6000});
  const arrivals=await mail.evaluate(()=>window.testNotices.filter(n=>n.text==='サーバーテストB'));
  assert.equal(arrivals.length,1);
  assert.equal(arrivals[0].current,true);
  assert.ok(arrivals[0].sender);
  assert.ok(arrivals[0].room);
  assert.deepEqual(previewScans,[],'Visible channel notifications must reuse the timeline row');
  console.log('desktop channel arrival reached native bridge without a separate history scan');
  const channelOps=[];
  const collect=r=>{
   if(r.method()==='POST'&&r.url().endsWith(':8795/direct')){
    const {op,cmd}=r.postDataJSON();channelOps.push([op,cmd].filter(Boolean).join('/'));
   }
  };
  mail.on('request',collect);
  try{
   await mail.getByRole('button',{name:'このタブを再読み込み',exact:true}).click();
   await mail.waitForTimeout(1350);
   console.log('channel tab reload operations',channelOps);
   assert.ok(channelOps.includes('channel/history'));
   assert.ok(!channelOps.some(op=>['app','list','guild/show'].includes(op)));
  }finally{mail.off('request',collect)}
 }
 await sentForPin.click({button:'right'});
 await mail.getByLabel('メッセージの操作').getByRole('button',{name:'ピン留め',exact:true}).click();
 await pinToggle.click();
 await pinned.getByText(/サーバーテストA/).waitFor();
 await checkAuthorReceipt();
 await pinned.getByRole('button',{name:/ピン留めを解除.*サーバーテストA/}).click();
 await pinned.getByText('表示できるピン留めはありません。').waitFor();
 await mail.getByRole('log').click({position:{x:3,y:3}});
 await pinned.waitFor({state:'hidden'});
 await checkAuthorReceipt();
 console.log('server pin popover empty, populated, unpin and outside close passed');
 if(baselineTraffic){
  const delta=await trafficSince(baselineTraffic);
  assert.ok(delta.statements>0&&delta.rowsRead>0&&delta.rowsWritten>0);
  console.log('channel traffic',JSON.stringify({...delta,visibleMs:deliveryTimes,keyRequests,bytes,posts:count()-before}));
 }
 if(process.env.COVO_SERVER_HOP==='1'){
  const serverTitle=(await mail.locator('.covo-server-title').innerText()).trim();
  const alternate='切り替え試験';
  await click(mail,'サーバーを追加');
  await mail.locator('input[name=serverName]').fill(alternate);
  await click(mail,'新規作成');
  await mail.locator('.covo-server-title').getByText(alternate,{exact:true}).waitFor();
  await post(mail,'別サーバーの投稿');
  const marker=mail.getByRole('log').getByText('サーバーテストB',{exact:true});
  const alternatePost=mail.getByRole('log').getByText('別サーバーの投稿',{exact:true});
  await alternatePost.waitFor();
  await click(mail,serverTitle);await marker.waitFor();
  await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
  const returnToChannel=mail.getByRole('button',{name:'チャンネルに戻る'});
  await returnToChannel.waitFor();
  await click(mail,alternate);await alternatePost.waitFor();
  await returnToChannel.waitFor({state:'hidden'});
  await click(mail,serverTitle);await marker.waitFor();
  assert.equal(await returnToChannel.count(),0);
  console.log('switching servers closes settings and leaves them closed on return');
  const baseline=process.env.COVO_SERVER_HOP_BASELINE==='1';
  const samples=[];
  for(let i=0;i<7;i++){
   await click(mail,alternate);await alternatePost.waitFor();
   await marker.waitFor({state:'hidden'});
   const result=await measureChatOpen(mail,'server',()=>click(mail,serverTitle),marker);
   assert.deepEqual(result.calls,baseline?['guild/show','channel/history']:['channel/history']);
   assert.equal(await alternatePost.count(),0);
   samples.push(result);
  }
  const median=field=>samples.map(sample=>sample[field]).sort((a,b)=>a-b)[3];
  console.log('server hop median',JSON.stringify({samples:samples.length,requestBytes:median('requestBytes'),
   responseBytes:median('responseBytes'),visibleMs:median('visibleMs')}));
  await click(mail,alternate);await alternatePost.waitFor();
  if(!baseline){
   const endpoint='http://127.0.0.1:8795/direct';
   const stale=async route=>{
    const request=route.request();
    const body=request.method()==='POST'?request.postDataJSON():null;
    if(body?.op!=='channel'||!body.overview)return route.fallback();
    const {origin}=new URL(mail.url());
    const response=await route.fetch();
    const history=await response.json();
    assert.ok(Number.isSafeInteger(history.guildRevision));
    history.guildRevision++;
    return route.fulfill({json:history,headers:{'Access-Control-Allow-Origin':origin}});
   };
   await mail.route(endpoint,stale);
   try{
    const result=await measureChatOpen(mail,'server',()=>click(mail,serverTitle),marker);
    assert.deepEqual(result.calls,['channel/history','guild/show+history']);
    console.log('server hop refreshes mismatched overview revision');
   }finally{await mail.unroute(endpoint,stale)}
   await click(mail,alternate);await alternatePost.waitFor();
  }
  await mail.locator('.covo-server-title').click();await click(mail,'サーバーを削除');
  await mail.getByRole('dialog',{name:'サーバーの削除確認'}).waitFor();
  await click(mail,'完全に削除する');
  await mail.locator('.dc-server-icon').and(mail.getByRole('button',{name:alternate,exact:true})).waitFor({state:'detached'});
  await click(mail,serverTitle);await marker.waitFor();
 }
 if(process.env.COVO_GUILD_HISTORY_TEST==='1'){
  const serverTitle=(await mail.locator('.covo-server-title').innerText()).trim();
  const original=mail.getByRole('log').getByText('サーバーテストB',{exact:true});
  const baseline=process.env.COVO_GUILD_HISTORY_BASELINE==='1';
  const opened=[],resumed=[];
  const target=(await liveTest.db.prepare('SELECT id FROM guilds WHERE title=?').bind(serverTitle).first()).id;
  await liveTest.db.prepare('UPDATE guilds SET icon=? WHERE id=?').bind(savedIcon,target).run();
  const matchingIcon=mail.locator('.dc-server-icon').and(mail.getByRole('button',{name:serverTitle,exact:true})).locator('img');
  const iconResponses=[],roleResponses=[];
  if(!baseline)await liveTest.db.prepare('INSERT INTO team_roles VALUES(?,?,?,?,?)').bind(target,'reconnect-fixture','復帰検証','#6355ff',1).run();
  const collectIcon=response=>{
   const request=response.request();
   if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return;
   const body=request.postDataJSON();
   if(body.op==='list'&&body.iconTags?.[target])iconResponses.push(response.json().then(result=>
    result.guilds.find(row=>row.room===target)?.icon));
   if(body.op==='list'&&body.activeGuild?.room===target&&body.activeGuild.iconTag){
    iconResponses.push(response.json().then(result=>result.guildView?.icon));
    if(Number.isSafeInteger(body.activeGuild.rolesRevision))
     roleResponses.push(response.json().then(result=>result.guildView));
   }
   if(body.op==='guild'&&body.cmd==='show'&&body.room===target&&body.iconTag)iconResponses.push(response.json().then(result=>result.icon));
  };
  mail.on('response',collectIcon);
  for(let i=0;i<5;i++){
   await mail.getByRole('button',{name:'ダイレクトメッセージ',exact:true}).first().click();
   await original.waitFor({state:'hidden'});
   // Measure a cold directory separately from a return over the same live socket.
   await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
   await mail.reload();
   await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
   const openStart=await liveTest.traffic?.();
   const openResult=await measureChatOpen(mail,'server',()=>click(mail,serverTitle),original);
   if(openStart)console.log('open traffic',JSON.stringify(await trafficSince(openStart)));
   assert.deepEqual(openResult.calls,baseline?['guild/show','channel/history']:['guild/show+history']);
   opened.push(openResult);
   if(process.env.COVO_SETTLED_OPEN==='1'&&!baseline){
    await mail.getByRole('button',{name:'ダイレクトメッセージ',exact:true}).first().click();
    await original.waitFor({state:'hidden'});
    await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
    // Comparison only. Let pending DM and inbox requests finish outside the measurement.
    await mail.waitForTimeout(750);
    const start=await liveTest.traffic();
    const quiet=await measureChatOpen(mail,'settled',()=>click(mail,serverTitle),original);
    assert.deepEqual(quiet.calls,['channel/history']);
    console.log('settled traffic',JSON.stringify(await trafficSince(start)));
   }
   await mail.context().setOffline(true);
   await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
   const body='回線復帰の計測 '+i;
   if(!baseline&&i===2){
    await liveTest.db.prepare('UPDATE guilds SET rev=rev+1 WHERE id=?').bind(target).run();
    // The revision trigger rotates the channel epoch. Let the sending tab reload it
    // while the receiving tab remains offline.
    await g.reload();
    await g.getByRole('log').getByText('サーバーテストB',{exact:true}).waitFor();
   }
   const committed=g.waitForResponse(response=>{
    const request=response.request();
    if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return false;
    const data=request.postDataJSON();
    return data.op==='channel'&&data.cmd==='publish'&&data.room===target;
   });
   await post(g,body);
   const published=await (await committed).json();
   assert.ok(!published.error&&published.page.length,'The sender must commit before the offline reader reconnects');
   await g.getByRole('log').getByText(body,{exact:true}).waitFor();
   const latest=mail.getByRole('log').getByText(body,{exact:true});
   const resumeStart=await liveTest.traffic?.();
   const result=await measureChatOpen(mail,'server-resume',()=>mail.context().setOffline(false),latest);
   if(resumeStart)console.log('resume traffic',JSON.stringify(await trafficSince(resumeStart)));
   const expected=baseline?['list','guild/show','channel/history']:['list+guild/show+history'];
   assert.deepEqual(result.calls.slice(0,expected.length),expected);
   if(!baseline){
    assert.deepEqual(result.calls,expected);
    assert.equal(result.presence.length,1);
    assert.ok(result.presence[0].reads>0);
   }
   if(!baseline)assert.equal(await matchingIcon.getAttribute('src'),savedIcon);
   resumed.push(result);
  }
  mail.off('response',collectIcon);
  const reused=await Promise.all(iconResponses);
  if(!baseline){
   assert.ok(reused.length>=10&&reused.every(icon=>icon===null));
   const overview=await Promise.all(roleResponses);
   assert.ok(overview.some(view=>view?.rolesUnchanged===true&&!view.roles));
   assert.ok(overview.some(view=>view?.roles?.some(role=>role.id==='reconnect-fixture')));
  }
  for(const [kind,samples] of [['open',opened],['resume',resumed]]){
   const median=field=>samples.map(sample=>sample[field]).sort((a,b)=>a-b)[2];
   console.log('guild history '+kind+' median',JSON.stringify({samples:samples.length,calls:samples.map(sample=>sample.calls.length),
    requestBytes:median('requestBytes'),responseBytes:median('responseBytes'),visibleMs:median('visibleMs')}));
  }
  if(!baseline){
   const endpoint='http://127.0.0.1:8795/direct';
   const peer=await liveTest.db.prepare("SELECT uid FROM handles WHERE name='dev'").first('uid');
   const owner=await liveTest.db.prepare("SELECT uid FROM handles WHERE name='sora'").first('uid');
   assert.ok(peer&&owner);
   // Reconnect without any intervening publish, while retaining the active
   // timeline and the existing reader badges.
   const reconnectWithoutNewPosts=async predicate=>{
    await mail.context().setOffline(true);
    await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
    const completed=mail.waitForResponse(response=>{
     const request=response.request();
     if(request.method()!=='POST'||request.url()!==endpoint)return false;
     const history=request.postDataJSON().activeGuild?.history;
     return history?.emptyDelta===true&&predicate(history);
    });
    await mail.context().setOffline(false);
    const response=await completed;
    const {guildView}=await response.json();
    // Wait for the client to apply the response before reconnecting again.
    await checkAuthorReceipt();
    await mail.getByRole('log').getByText('回線復帰の計測 4',{exact:true}).waitFor();
    return {history:guildView.history, sent:response.request().postDataJSON().activeGuild.history};
   };
   const empty=await reconnectWithoutNewPosts(()=>true);
   assert.deepEqual(empty.history.page,[]);
   assert.equal(empty.history.reset,false);
   if(empty.sent.seen||empty.sent.receiptVersion===null)assert.ok(empty.history.cursors.length>0);
   const version=empty.history.receiptVersion;
   assert.ok(Number.isSafeInteger(version));
   const repeat=await reconnectWithoutNewPosts(history=>history.receiptVersion===version);
   assert.deepEqual(repeat.history.page,[]);
   assert.equal(repeat.history.cursors,undefined);
   assert.equal(repeat.history.receiptVersion,version);
   console.log('Empty reconnect retained history and read receipts');
   await mail.bringToFront();
   const requestIsCatchUp=request=>{
    if(request.method()!=='POST'||request.url()!==endpoint)return false;
    const body=request.postDataJSON();
    return body.op==='channel'&&body.cmd==='history'&&body.room===target&&body.emptyDelta===true;
   };
   const resumeHistory=Promise.withResolvers();
   let held=false;
   const holdCatchUp=async route=>{
    if(requestIsCatchUp(route.request())&&!held){
     held=true;
     await resumeHistory.promise;
    }
    return route.fallback();
   };
   await mail.route(endpoint,holdCatchUp);
   const firstRequest=mail.waitForRequest(requestIsCatchUp);
   const firstCatchUp=mail.waitForResponse(response=>requestIsCatchUp(response.request()));
   void firstRequest.catch(()=>{});
   void firstCatchUp.catch(()=>{});
   try{
    await liveTest.expireChannel(owner,target);
    await post(g,'再認可の新着 1');
    await firstRequest;
    const trailing=mail.waitForResponse(response=>requestIsCatchUp(response.request())&&
     response.request().postDataJSON().after>repeat.sent.after);
    void trailing.catch(()=>{});
    const secondPost=g.waitForResponse(response=>{
     const request=response.request();
     if(request.method()!=='POST'||request.url()!==endpoint)return false;
     const body=request.postDataJSON();
     return body.op==='channel'&&body.cmd==='publish'&&body.room===target;
    });
    void secondPost.catch(()=>{});
    await post(g,'再認可の新着 2');
    const secondCommit=await (await secondPost).json();
    assert.equal(secondCommit.page.length,1);
    const advancePeer=(seq,epoch)=>liveTest.db.prepare(`INSERT INTO channel_seen
     SELECT m.room,m.uid,h.device,m.since,?,h.name,? FROM members m JOIN handles h ON h.uid=m.uid
     WHERE m.room=? AND m.uid=? AND m.role NOT IN ('out','ban')
     ON CONFLICT(room,uid,device) DO UPDATE SET seq=excluded.seq,since=excluded.since,observed=excluded.observed
     WHERE excluded.seq>channel_seen.seq RETURNING seq,observed`).bind(seq,epoch,target,peer).first();
    await advancePeer(secondCommit.page[0].seq-1,secondCommit.page[0].epoch);
    // Observe live delivery without generating a new local read marker.
    await mail.evaluate(()=>{document.hasFocus=()=>false});
    resumeHistory.resolve();
    const first=await (await firstCatchUp).json();
    assert.equal(first.page.length,2);
    assert.ok(Number.isSafeInteger(first.receiptVersion));
    assert.ok(Array.isArray(first.receiptSize));
    const repeatedResponse=await trailing;
    const repeated=await repeatedResponse.json();
    assert.equal(repeatedResponse.request().postDataJSON().receiptVersion,first.receiptVersion);
    assert.deepEqual(repeatedResponse.request().postDataJSON().receiptSize,first.receiptSize);
    assert.deepEqual(repeated.page,[]);
    assert.equal(repeated.cursors,undefined);
    await mail.getByRole('log').getByText('再認可の新着 2',{exact:true}).waitFor();
    await checkAuthorReceipt();
    console.log('Expired channel caught two live posts, then skipped unchanged history and receipt snapshots');
    // Advance one already authorized reader while the receiver reconnects.
    const latest=first.page.at(-1);
    const ack=await advancePeer(latest.seq,latest.epoch);
    assert.deepEqual(ack,{seq:latest.seq,observed:latest.epoch});
    const advanced=await reconnectWithoutNewPosts(history=>history.receiptDelta===true&&history.receiptVersion===repeated.receiptVersion);
    assert.deepEqual(advanced.sent.receiptSize,first.receiptSize);
    assert.deepEqual(advanced.history.page,[]);
    assert.deepEqual(advanced.history.cursors.find(cursor=>cursor.uid===peer&&cursor.epoch===latest.epoch),
     {uid:peer,name:'dev',seq:latest.seq,epoch:latest.epoch,readerDevice:await liveTest.db.prepare('SELECT device FROM handles WHERE uid=?').bind(peer).first('device')});
    await checkAuthorReceipt();
    console.log('Browser reused authorized receipt snapshot and applied one changed reader on reconnect');
   }finally{
    resumeHistory.resolve();
    await mail.unroute(endpoint,holdCatchUp);
    await mail.evaluate(()=>{delete document.hasFocus});
   }
   const setRole=role=>liveTest.db.batch([
    liveTest.db.prepare('UPDATE members SET role=? WHERE room=? AND uid=?').bind(role,target,owner),
    liveTest.db.prepare('UPDATE guilds SET rev=rev+1 WHERE id=?').bind(target)
   ]);
   await g.bringToFront();
   await g.waitForFunction(()=>document.hasFocus());
   await mail.context().setOffline(true);
   await mail.evaluate(uid=>{
    window.dispatchEvent(new Event('offline'));
    const arrived=event=>{
     const {presence,connected,uid:person}=event.detail;
     if(presence?.includes(uid)||person===uid&&connected){
      document.body.dataset.resumedPresence='online';
      window.removeEventListener('next-signal',arrived);
     }
    };
    window.addEventListener('next-signal',arrived);
   },peer);
   const hold=liveTest.holdGuildResume();
   let finished=false,timer;
   const resumedOverview=mail.waitForResponse(response=>{
    const request=response.request();
    if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return false;
    return request.postDataJSON().activeGuild?.room===target;
   }).then(response=>{finished=true;return response});
   try{
    try{
     await mail.context().setOffline(false);
     await Promise.race([
      Promise.all([hold.entered,mail.waitForFunction(()=>document.body.dataset.resumedPresence==='online')]),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Presence or server-resume gate timed out')),10000)})
     ]);
     assert.equal(finished,false);
     await setRole('reader');
    }finally{clearTimeout(timer);hold.release()}
    const {guildView}=await (await resumedOverview).json();
    assert.equal(guildView.history.role,'reader');
    await mail.getByRole('log').getByText('回線復帰の計測 4',{exact:true}).waitFor();
    await mail.getByLabel('グループメッセージ',{exact:true}).waitFor({state:'detached'});
   }finally{await setRole('owner')}
   console.log('Presence arrived before the delayed overview, and a concurrent permission change removed the composer');
   if(liveTest.mixedLoad){
    let round=0;
    await g.reload();
    await g.getByRole('log').getByText('回線復帰の計測 4',{exact:true}).waitFor();
    await mail.reload();
    await mail.getByLabel('グループメッセージ',{exact:true}).waitFor();
    await liveTest.mixedLoad(async mixed=>{
     const text='混在負荷の投稿 '+(++round);
     if(mixed){
      await mail.context().setOffline(true);
      await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
     }
     const sent=performance.now();
     await post(g,text);
     const reconnectAt=performance.now();
     if(mixed)await mail.context().setOffline(false);
     await mail.getByRole('log').getByText(text,{exact:true}).waitFor();
     const visible=performance.now();
     await mail.bringToFront();
     const receipt=g.getByRole('log').locator('article').filter({has:g.getByText(text,{exact:true})}).locator('.covo-read-label');
     await receipt.filter({hasText:/^既読 1$/}).waitFor({timeout:12000});
     const receiptMs=Math.round(performance.now()-visible);
     await checkAuthorReceipt();
     return {visibleMs:Math.round(visible-sent),resumeMs:mixed?Math.round(visible-reconnectAt):null,receiptMs};
    });
   }
   const omitView=async route=>{
    const request=route.request(),body=request.method()==='POST'?request.postDataJSON():null;
    if(body?.op!=='list'||!body.activeGuild)return route.fallback();
    const response=await route.fetch();
    const {guildView,...directory}=await response.json();
    assert.ok(guildView.history?.page);
    return route.fulfill({response,json:directory});
   };
   await mail.context().setOffline(true);
   await mail.evaluate(()=>window.dispatchEvent(new Event('offline')));
   await g.reload();
   await g.getByRole('log').getByText('回線復帰の計測 4',{exact:true}).waitFor();
   const legacyPost=g.waitForResponse(response=>{
    const request=response.request();
    if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return false;
    const data=request.postDataJSON();
    return data.op==='channel'&&data.cmd==='publish'&&data.room===target;
   });
   await post(g,'以前の一覧応答でも回線復帰');
   assert.ok((await (await legacyPost).json()).page?.length);
   await g.getByRole('log').getByText('以前の一覧応答でも回線復帰',{exact:true}).waitFor();
   await mail.route(endpoint,omitView);
   try{
    const compatible=await measureChatOpen(mail,'server-resume',()=>mail.context().setOffline(false),
     mail.getByRole('log').getByText('以前の一覧応答でも回線復帰',{exact:true}));
    assert.deepEqual(compatible.calls,['list+guild/show+history','guild/show+history']);
    await mail.getByLabel('グループメッセージ',{exact:true}).waitFor();
   }finally{await mail.unroute(endpoint,omitView)}
   let legacyResponse=false;
   const omitHistory=async route=>{
    const request=route.request(),body=request.method()==='POST'?request.postDataJSON():null;
    if(body?.op!=='guild'||body.cmd!=='show'||!body.history)return route.fallback();
    const response=await route.fetch();
    const {history,...view}=await response.json();
    if(history)legacyResponse=true;
    return route.fulfill({response,json:view});
   };
   await mail.getByRole('button',{name:'ダイレクトメッセージ',exact:true}).first().click();
   await original.waitFor({state:'hidden'});
   await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
   await mail.reload();
   await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
   await mail.route(endpoint,omitHistory);
   try{
    const legacy=await measureChatOpen(mail,'server',()=>click(mail,serverTitle),original);
    assert.deepEqual(legacy.calls,['guild/show+history','channel/history']);
    assert.ok(legacyResponse);
   }finally{await mail.unroute(endpoint,omitHistory)}
   const connects=mail.waitForEvent('websocket',{predicate:socket=>socket.url().endsWith('/watch')});
   const restore=await measureChatOpen(mail,'server-resume',()=>mail.reload(),original);
   console.log('startup restore',JSON.stringify(restore));
   assert.deepEqual(restore.calls,['list','list+guild/show+history']);
   await mail.locator('[data-covo-splash]').waitFor({state:'hidden'});
   await checkAuthorReceipt();
   const watch=await connects;
   const delta=watch.waitForEvent('framereceived',{predicate:frame=>{
    try{return !!JSON.parse(frame.payload)?.row?.box}catch{return false}
   }});
   await post(g,'復元直後のリアルタイム配信');
   await delta;
   await mail.getByRole('log').getByText('復元直後のリアルタイム配信',{exact:true}).waitFor();
   console.log('restoring a server with combined history receives the next message over the existing socket');
  }
 }
 if(process.env.COVO_CHAT_OPEN==='1'){
  const serverTitle=(await mail.locator('.covo-server-title').innerText()).trim();
  const marker=mail.getByRole('log').getByText('サーバーテストB',{exact:true});
  const samples=[];
  for(let i=0;i<7;i++){
   await mail.getByRole('button',{name:'ダイレクトメッセージ',exact:true}).first().click();
   await mail.getByRole('log').getByText('返信です',{exact:true}).first().waitFor();
   await marker.waitFor({state:'hidden'});
   const channelOpenEnd=await startSample(liveTest,[mail],'channel-open');
   const result=await measureChatOpen(mail,'server',()=>click(mail,serverTitle),marker);
   await channelOpenEnd?.();
   assert.deepEqual(result.calls,['channel/history']);
   samples.push(result);
  }
  const median=field=>samples.map(sample=>sample[field]).sort((a,b)=>a-b)[3];
  console.log('server open median',JSON.stringify({samples:samples.length,requestBytes:median('requestBytes'),
   responseBytes:median('responseBytes'),visibleMs:median('visibleMs')}));
 }
 if(process.env.COVO_SETTINGS_TEST){
  await composerSettings(mail,g,'グループメッセージ','サーバー');
  const server=(await g.locator('.covo-server-title').innerText()).trim();
  await g.getByRole('button',{name:'ダイレクトメッセージ',exact:true}).first().click();
  if(process.env.COVO_NOTICE_TEST==='1'){
   await mail.getByLabel('グループメッセージ',{exact:true}).fill('サーバーの未読確認');
   await g.bringToFront();
   const sendButton=mail.locator('button[aria-label="グループメッセージを送信"]:enabled');
   await sendButton.waitFor();
   await sendButton.dispatchEvent('click');
   await mail.getByRole('log').getByText('サーバーの未読確認',{exact:true}).waitFor();
   await g.getByRole('complementary',{name:'新着メッセージ通知'}).getByRole('button',{name:/サーバーの新着メッセージ/}).waitFor();
  }else await post(mail,'サーバーの未読確認');
  const badge=g.locator('.dc-server-item').filter({has:g.getByRole('button',{name:server,exact:true})}).locator('[data-unread-marker=true]');
  await badge.waitFor();
  await setting(g,'通知','未読バッジを表示',false);
  await badge.waitFor({state:'hidden'});
  await setting(g,'通知','未読バッジを表示',true);
  await badge.waitFor();
  await g.getByRole('button',{name:server,exact:true}).click();
  await click(g,'一般');
  await see(g,'サーバーの未読確認');
  console.log('server unread badge hidden and restored');
 }
 if(process.env.COVO_MEMBER_TEST){
  const toggle=mail.getByLabel('メンバーリストを表示または非表示');
  const members=mail.getByLabel('メンバーリスト',{exact:true}).first();
  const track=mail.locator('.covo-server-members-track');
  const widthTransition=()=>track.evaluate(el=>el.getAnimations().some(a=>a.transitionProperty==='width'));
  await members.waitFor();
  await toggle.click();
  assert.ok(await widthTransition(),'desktop closing animates the width');
  assert.equal(await track.evaluate(el=>el.inert),true);
  await members.waitFor({state:'hidden'});
  await track.locator('.covo-member-list').waitFor({state:'detached'});
  await toggle.click();
  assert.ok(await widthTransition(),'desktop opening animates the width');
  await track.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
  await members.waitFor();
  await mail.setViewportSize({width:375,height:800});
  await members.waitFor({state:'hidden'});await toggle.click();await members.waitFor();
  const pane=track.locator('.covo-server-members-pane');
  assert.ok(Math.abs((await track.boundingBox()).width-304)<1);
  assert.ok(await pane.evaluate(el=>el.getAnimations().some(a=>a.transitionProperty==='transform')));
  await mail.getByLabel('メンバー一覧を閉じる').click({position:{x:10,y:100}});
  await members.waitFor({state:'hidden'});
  await mail.emulateMedia({reducedMotion:'reduce'});
  await toggle.click();await members.waitFor();
  assert.equal(await pane.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  await members.getByRole('button').first().focus();
  await mail.keyboard.press('Escape');
  await members.waitFor({state:'hidden'});
  assert.ok(await toggle.evaluate(el=>el===el.getRootNode().activeElement));
  await mail.emulateMedia({reducedMotion:null});
  await mail.setViewportSize({width:1280,height:800});
  console.log('member list opened and closed');
 }
 console.log('server roundtrip POST including receipt',count()-before);
 for(const p of both)p.off('request',collect);
 console.log('server request bodies',bytes,JSON.stringify(Object.fromEntries(calls)));
 if(process.env.COVO_DESKTOP_CHECK==='1'&&liveTest){
  const text='常駐中のチャンネル通知';
  const extra=[];
  const capture=r=>{
   if(r.method()!=='POST'||!r.url().endsWith(':8795/direct'))return;
   const p=r.postDataJSON();
   if(p.op==='channel'&&(p.cmd==='seen'||p.cmd==='history'&&p.scan))extra.push(p.cmd);
  };
  await mail.evaluate(()=>{
   Object.defineProperty(document,'hidden',{configurable:true,value:true});
   document.dispatchEvent(new Event('visibilitychange'));
  });
  mail.on('request',capture);
  try{
   await post(g,text);
   await mail.waitForFunction(text=>window.testNotices?.some(n=>n.text===text),text,{timeout:8000});
   assert.deepEqual(extra,[]);
  }finally{
   mail.off('request',capture);
   await mail.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))});
  }
  await see(mail,text);
  console.log('Tray channel preview used authorized ciphertext, no extra scan or premature read, restored on focus');
  const strip=mail.getByRole('tablist',{name:'会話タブ'}).getByRole('tab');
  const activeIndex=await strip.evaluateAll(items=>items.findIndex(t=>t.ariaSelected==='true'));
  const tabServer=await mail.locator('.covo-server-title').innerText();
  await mail.getByRole('button',{name:'新しいタブ',exact:true}).click();
  await mail.getByRole('dialog',{name:'会話を検索'}).getByRole('button',{name:'フレンド',exact:true}).click();
  await mail.getByRole('log').getByText(text,{exact:true}).waitFor({state:'hidden'});
  const delayHistory=async route=>{
   if(route.request().method()==='POST'&&route.request().postDataJSON().cmd==='history')await mail.waitForTimeout(900);
   await route.continue();
  };
  await mail.route('**/direct',delayHistory);
  await strip.nth(activeIndex).click();
  await mail.locator('[data-covo-tab-preview]').getByText(text,{exact:true}).waitFor({timeout:700});
  assert.equal(await mail.locator('.covo-server-title').innerText({timeout:150}),tabServer);
  assert.equal(await mail.locator('[data-covo-tab-preview]').count(),1);
  const size=()=>mail.locator('[data-covo-tab-preview] .covo-chat-header,[data-timeline] .covo-chat-header').last().evaluate(el=>el.getBoundingClientRect().width);
  const beforeWidth=await size();
  await mail.getByRole('log').getByText(text,{exact:true}).waitFor();
  await mail.unroute('**/direct',delayHistory);
  const afterWidth=await size();
  assert.ok(Math.abs(beforeWidth-afterWidth)<=1,JSON.stringify({beforeWidth,afterWidth}));
  console.log('resumed channel width',beforeWidth,afterWidth);
  await strip.last().click({button:'middle'});
  console.log('channel preview visible before history response');
 }
 await verifySticker(g,mail,false);
 if(process.env.COVO_ATTACHMENT_CHECK==='1')await verifyMediaTransport(g,mail,liveTest, process.env.COVO_STORAGE_ACTIONS==='1'?reviewer:undefined);
 const alias=async value=>{
  await mail.locator('.covo-server-title').click();
  await click(mail,'サーバーニックネームを設定');
  const panel=mail.getByRole('dialog',{name:'サーバーニックネームを変更'});
  await panel.locator('input').fill(value);
  await panel.getByRole('button',{name:'保存',exact:true}).click();
  await panel.waitFor({state:'hidden',timeout:4500});
 };
 if(!liveTest.previous){
 const activeTitle=(await mail.locator('.covo-server-title').innerText()).trim();
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 const dialog=mail.getByRole('dialog',{name:'ユーザー設定'});
 await dialog.getByRole('button',{name:'プロフィール',exact:true}).click();
 await dialog.getByRole('button',{name:'サーバーごとのプロフィール',exact:true}).click();
 await dialog.getByLabel('サーバーを選択',{exact:true}).selectOption({label:activeTitle});
 assert.equal(await dialog.getByRole('button',{name:'プロフィール画像を変更'}).count(),0);
 await dialog.getByLabel(/サーバーニックネーム/).fill('そらさん');
 await dialog.getByRole('button',{name:'変更を保存',exact:true}).click();
 await dialog.getByRole('button',{name:'変更を保存',exact:true}).waitFor({state:'hidden'});
 await mail.waitForFunction(()=>{
  const close=document.querySelector('[data-next-workspace]')?.shadowRoot?.querySelector('button[aria-label="設定を閉じる"]');
  return !close||!close.disabled;
 });
 await mail.evaluate(()=>document.querySelector('[data-next-workspace]')?.shadowRoot?.querySelector('button[aria-label="設定を閉じる"]')?.click());
 await dialog.waitFor({state:'hidden'});
 const unchanged=await liveTest.db.prepare("SELECT profile FROM next_profiles WHERE profile LIKE '%新環境でプロフィールを確認%'").first('profile');
 assert.equal(JSON.parse(unchanged).bio,'新環境でプロフィールを確認');
 assert.equal(JSON.parse(unchanged).avatarDecoration,'frost');
 assert.notEqual(JSON.parse(unchanged).displayName,'そらさん');
 const aliasVisible=()=>g.getByRole('log').getByText('そらさん',{exact:false}).first();
 try{await aliasVisible().waitFor({timeout:7500})}
 catch(e){console.log('alias stored',await liveTest.db.prepare("SELECT count(*) n FROM next_alias WHERE nickname='そらさん'").first('n'),'log lengths',await Promise.all([g,mail].map(async p=>(await p.getByRole('log').first().innerText()).includes('そらさん'))));throw e}
 await alias('');
 await aliasVisible().waitFor({state:'detached',timeout:7500});
 console.log('nickname on recipient timeline and reset passed');
 }
 async function restore(){
 await click(mail,'回復コードを作成');

 const code=await mail.getByLabel('新しい回復コード',{exact:true}).inputValue({timeout:18000});
 assert.equal(code.length,49);
 await click(mail,'回復コードを保存しました');
 await see(mail,'新しい回復コードが使えます。');
 const crash=await mail.context().newPage();
 await crash.setViewportSize({width:1280,height:800});
 await crash.goto(mail.url());
 await crash.locator('.covo-app-shell').first().waitFor({timeout:12000});
 if(process.env.COVO_KEEP){
  await crash.getByLabel('ダイレクトメッセージ',{exact:true}).first().click();
  await open(crash,'dev');await crash.locator('.covo-send').waitFor();
  assert.ok(await liveTest.db.prepare('SELECT COUNT(*) n FROM dm_archive').first('n')>0);
  console.log('automatic history saved');
 }
 await crash.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await click(crash,'セキュリティセンター');await click(crash,'回復コードを作成');

 const aborted=await crash.getByLabel('新しい回復コード',{exact:true}).inputValue({timeout:18000});
 assert.ok(aborted.length===49&&aborted!==code);
 await crash.close();
 const fresh=await newBrowser(375);
 await password(fresh,email,false);
 await click(fresh,'バックアップから再開');
 let backRequests=0;
 const trackBack=req=>{if(/firestore|:8793|:8795|:9097/.test(req.url()))backRequests++};
 fresh.on('request',trackBack);
 await click(fresh,'戻る');await click(fresh,'バックアップから再開');
 fresh.off('request',trackBack);
 assert.equal(backRequests,0);console.log('recovery back extra requests',backRequests);
 const secret=fresh.getByLabel('復旧情報');
 await fresh.locator('main[data-device-view=code]').waitFor();
 for(const [width,height] of [[375,667],[320,568]]){
  await fresh.setViewportSize({width,height});
  const excess=await fresh.evaluate(()=>Math.max(document.documentElement.scrollWidth-innerWidth,document.documentElement.scrollHeight-innerHeight));
  console.log('recovery overflow',width,excess);assert.ok(excess<=0);
 }
 await secret.fill('invalid');await click(fresh,'次へ');
 await see(fresh,'回復コードを最初から最後まで貼り付けてください。');
 assert.ok(await fresh.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
 await click(fresh,'以前の合言葉を使う');await click(fresh,'回復コードを使う');
 await secret.fill(aborted);
 await click(fresh,'次へ');
 await fresh.getByText('回復コードか合言葉を確認してください。').waitFor({timeout:5000});
 await secret.fill(code);await click(fresh,'次へ');
 await fresh.getByText('バックアップから再開',{exact:true}).waitFor({state:'detached',timeout:15000});
 await fresh.reload();
 await fresh.getByText('端末をどう使いますか？',{exact:true}).waitFor({timeout:8000});
 assert.equal(await fresh.locator('.covo-app-shell').count(),0);

 return fresh;
 }
 if(process.env.COVO_RECOVERY){
  let kept;
  if(process.env.COVO_KEEP){
   kept=await newBrowser(1280);await password(kept,email,false);
   await click(kept,'手元にないのでCovo運営に頼む');await kept.locator('output').waitFor();
   await click(reviewer,'端末の申請を確認');await see(reviewer,'端末を追加しますか？');
   await click(reviewer,'許可する');
   await kept.locator('.covo-app-shell').first().waitFor({timeout:15000});
   await g.getByLabel('ダイレクトメッセージ',{exact:true}).first().click();await open(g,'sora');
   await open(kept,'dev');await kept.locator('.covo-send').waitFor();await send(g,kept,'残す端末の確認');
   if(process.env.COVO_K){
    for(let n=3;n<=6;n++){
     await click(reviewer,'戻る');
     const phone=await newBrowser(1280);
     await password(phone,email,false);await click(phone,'登録済み端末が使えないのでCovo運営に頼む');
     await phone.locator('output').waitFor();
     await click(reviewer,'端末の申請を確認');
     assert.equal(await reviewer.locator('output').innerText(),await phone.locator('output').innerText());
     await click(reviewer,'許可する');await phone.locator('.covo-app-shell').first().waitFor();
     await open(phone,'dev');await phone.getByRole('log').getByText('残す端末の確認',{exact:true}).first().waitFor();
     await phone.context().setOffline(true);console.log('pre-recovery linked',n);
    }
   }
   console.log('secondary joined');await g.context().setOffline(true);
   await click(reviewer,'戻る'); 
  }
  await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
  await click(mail,'セキュリティセンター');
  const restored=await restore();
  const primary=!!process.env.COVO_FIRST_CHECK;
  if(primary)await restored.locator('[data-replace-device-slot="primary"]').click();
  else await click(restored,'手元にないのでCovo運営に頼む');
  await restored.locator('output').waitFor();
  await click(reviewer,'端末の申請を確認');await see(reviewer,primary?'最初の端末を交換しますか？':'端末を追加しますか？');
  assert.ok(await reviewer.locator('output').innerText()===await restored.locator('output').innerText());
  let lost=false;
  if(process.env.COVO_K)await reviewer.route('**/direct',async r=>{
   if(r.request().method()!=='POST'||r.request().postDataJSON()?.op!=='finishPrimary'||lost)return r.continue();
   lost=true;await r.abort();
  });
  await click(reviewer,'許可する');
  if(process.env.COVO_K){
   await reviewer.getByText('交換の完了を確認しています').waitFor();
   await see(reviewer,'許可しました');assert.ok(lost);
   console.log('approval interrupted before D1, automatic retry passed');
  }
  await restored.setViewportSize({width:1280,height:800});
  await restored.locator('.covo-app-shell').first().waitFor({timeout:12000});
  if(primary){
   await see(reviewer,'許可しました');
   const owners=await liveTest.db.prepare("SELECT d.revoked,h.device=d.id current FROM devices d JOIN handles h ON h.uid=d.uid WHERE h.name='sora'").all();
   assert.ok(owners.results.some(r=>!r.current&&r.revoked));
   assert.equal(owners.results.filter(r=>r.current&&!r.revoked).length,1);
   await mail.reload();await mail.waitForTimeout(1500);
   assert.equal(await mail.locator('.covo-app-shell').count(),0);
   console.log('old primary denied and new primary active');
  }
  console.log('restored approved');
  if(kept){
   await kept.context().setOffline(true);
   await open(restored,'dev');
   await restored.getByRole('log').getByText(/残す端末の確認/).first().waitFor();
   assert.equal(await restored.locator('.covo-send').count(),0);
   console.log('automatic history without either device');
   await kept.context().setOffline(false);
   await kept.reload();await kept.locator('.covo-app-shell').first().waitFor({timeout:15000});
   await open(kept,'dev');
   await send(restored,kept,'相手が不在の間');await send(kept,restored,'交換完了');
   await see(restored,'残す端末の確認');
   console.log('secondary retained and primary restored without peer');
   await g.context().setOffline(false);await g.reload();
   await g.locator('.covo-app-shell').first().waitFor({timeout:15000});await open(g,'sora');
   await see(g,'相手が不在の間');await see(g,'交換完了');
   await send(g,restored,'復帰後');console.log('offline peer caught up');
   await click(g,(await liveTest.db.prepare("SELECT title FROM guilds WHERE id LIKE 'srv/%'").first()).title);await click(g,'一般');
  }
  await click(restored,(await liveTest.db.prepare("SELECT title FROM guilds WHERE id LIKE 'srv/%'").first()).title);
  await click(restored,'一般');
  await post(restored,'復旧後サーバー');await see(g,'復旧後サーバー');
  await post(g,'復旧後応答');await see(restored,'復旧後応答');
  console.log('restored server passed');
  for(const p of [g,restored])await p.getByLabel('ダイレクトメッセージ',{exact:true}).first().click();
  await open(restored,'dev');await open(g,'sora');
  await send(restored,g,'復旧後個チャ');await send(g,restored,'復旧後返信');
  await restored.getByRole('log').getByText('返信です',{exact:true}).first().waitFor({timeout:10000});
  assert.equal(await restored.getByRole('log').getByText('返信です',{exact:true}).count(),1);
  console.log('restored DM passed (pre-recovery reply present once)');return;
 }
 await post(g,'@sora 確認');await see(mail,'@sora 確認');
 const inbox=mail.getByRole('button',{name:'受信ボックス',exact:true}).first();
 await inbox.click();
 await mail.getByText('メンション',{exact:true}).first().click();
 await mail.locator('[aria-label="受信ボックス"]').getByText('@sora 確認',{exact:true}).waitFor({timeout:5500});

 await inbox.click();
 console.log('mention in original inbox passed');
 if(process.env.COVO_UPLOAD_RESUME==='1')await verifyUploadResume(g,mail,liveTest);
 await mail.getByText('サーバーテストB',{exact:true}).click({button:'right'});
 await click(mail,'❤️ でリアクション');await g.locator('.covo-reaction-chip').waitFor();
 await click(mail,'メンバー管理');
 const manage=async v=>{await mail.getByText('管理',{exact:true}).click();await click(mail,v)};
 await manage('閲覧のみに変更');
 await see(g,'このチャンネルは閲覧のみです。');
 assert.equal(await g.getByLabel('グループメッセージ',{exact:true}).count(),0);
 mail.once('dialog',d=>d.accept());await manage('BANする');
 await g.getByRole('log').waitFor({state:'detached'});
 assert.equal(await g.getByText('サーバーテストA',{exact:true}).count(),0);
 const posts=(await liveTest.db.prepare("SELECT * FROM channel_posts WHERE room LIKE 'srv/%'").all()).results;
 assert.equal(posts.length,(process.env.COVO_SETTINGS_TEST?6:4)+1+(process.env.COVO_DESKTOP_CHECK==='1'?1:0)+(process.env.COVO_EPOCH_RACE==='1'?1:0)+(process.env.COVO_ATTACHMENT_CHECK==='1'?7:0)+(process.env.COVO_UPLOAD_RESUME==='1'?3:0)+(process.env.COVO_ROLE_COLOR_TEST==='1'?1:0)+(process.env.COVO_GUILD_HISTORY_TEST==='1'?(process.env.COVO_GUILD_HISTORY_BASELINE==='1'?5:9):0)+(liveTest.mixedLoad?6:0));
 assert.doesNotMatch(JSON.stringify(posts),/常駐中のチャンネル通知|サーバーテスト|参加前の本文|@sora|の未読確認|のEnter送信|ロール色の確認|再認可の新着/);
 await click(mail,'ダイレクトメッセージ');
 await see(mail,'返信です');
 console.log('Last accepted DM restored from the server rail');
 const direct=(await liveTest.db.prepare("SELECT room FROM friends WHERE welcome IS NOT NULL").first()).room;
 const launch=async target=>mail.evaluate(target=>{
  const get=Object.getOwnPropertyDescriptor(navigator,'serviceWorker');
  const native=window.fetch;
  window.fetch=async(url,init)=>{
   if(typeof init?.body==='string'&&init.body.includes('"op":"destination"')){
    window.fetch=native;
    if(get)Object.defineProperty(navigator,'serviceWorker',get);else delete navigator.serviceWorker;
    return Response.json(target);
   }
   return native(url,init);
  };
  Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{getRegistration:async()=>({pushManager:{getSubscription:async()=>({endpoint:'mock'})}})}});
  sessionStorage.setItem('next-notice',String(Date.now()));window.dispatchEvent(new Event('next-notice'));
 },target);
 await launch({kind:'channel',server:posts[0].room,channel:posts[0].room});
 await mail.getByLabel('グループメッセージ',{exact:true}).waitFor({timeout:8000});
 await launch({kind:'dm',thread:direct});
 await see(mail,'返信です');
 console.log('click via mock destination restored server and DM');
 if(process.env.COVO_NOTICE_MEASURE==='1'){
  const targets=[
   [{kind:'channel',server:posts[0].room,channel:posts[0].room},mail.getByLabel('グループメッセージ',{exact:true})],
   [{kind:'dm',thread:direct},mail.getByRole('log').getByText('返信です',{exact:true})],
  ];
  for(let round=0;round<7;round++)for(const [target,marker] of targets){
   const requests=[];
   const collect=request=>{
    if(request.method()!=='POST'||!request.url().endsWith(':8795/direct'))return;
    const {op,cmd,kind,history}=request.postDataJSON();
    if(['list','pull','guild','channel'].includes(op)){
     requests.push({request,op:op==='guild'&&history?'guild/show+history':[op,cmd,cmd==='keys'?kind:undefined].filter(Boolean).join('/')});
    }
   };
   assert.equal(await marker.isVisible(),false);
   mail.on('request',collect);
   const started=performance.now();
   try{await launch(target);await marker.waitFor()}
   finally{mail.off('request',collect)}
   const visibleMs=Math.round(performance.now()-started);
   const bodies=await Promise.all(requests.map(async ({request})=>(await (await request.response()).body()).length));
   const requestBytes=requests.reduce((n,{request})=>n+request.postDataBuffer().length,0);
   const ops=requests.map(x=>x.op);
   console.log('notice open',JSON.stringify({kind:target.kind,ops,requestBytes,responseBytes:bodies.reduce((a,b)=>a+b,0),visibleMs}));
   if(target.kind==='channel')assert.equal(ops[0],'guild/show+history');
  }
 }
 if(process.env.COVO_NOTICE_VERIFY==='1'){
  const target={kind:'dm',thread:direct},ops=[];
  await launch({kind:'channel',server:posts[0].room,channel:posts[0].room});
  await mail.getByLabel('グループメッセージ',{exact:true}).waitFor();
  const url='http://127.0.0.1:8795/direct';
  const intercept=async route=>{
   const request=route.request();
   if(request.method()!=='POST')return route.fallback();
   const {op}=request.postDataJSON();
   if(op!=='list'&&op!=='pull')return route.fallback();
   ops.push(op);
   if(ops.length===1&&op==='pull')return route.fulfill({status:403,body:'',headers:{'Access-Control-Allow-Origin':new URL(mail.url()).origin}});
   return route.fallback();
  };
  await mail.route(url,intercept);
  try{
   await launch(target);
   await mail.getByRole('log').getByText('返信です',{exact:true}).waitFor();
   assert.deepEqual(ops,['pull','list','pull']);
  }finally{await mail.unroute(url,intercept)}
  console.log('notification DM refreshes the directory and retries on denied history');
  ops.length=0;
  const forbidden=async route=>{
   const request=route.request();
   if(request.method()!=='POST')return route.fallback();
   const {op,cmd}=request.postDataJSON();
   if(op==='guild'&&cmd==='show'){
    ops.push('guild/show');
    return route.fulfill({status:200,json:{error:'membership'},headers:{'Access-Control-Allow-Origin':new URL(mail.url()).origin}});
   }
   if(op==='list'||op==='channel'&&cmd==='history')ops.push(op);
   return route.fallback();
  };
  await mail.route(url,forbidden);
  try{
   const refreshed=mail.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.op==='list');
   await launch({kind:'channel',server:posts[0].room,channel:posts[0].room});
   await refreshed;
   assert.deepEqual(ops,['guild/show','list']);
   assert.equal(await mail.getByLabel('グループメッセージ',{exact:true}).count(),0);
  }finally{await mail.unroute(url,forbidden)}
  console.log('Denied server notification refreshes directory without opening the channel');
 }
 if(process.env.COVO_INBOX_MEASURE==='1'){
  const beforeChange=process.env.COVO_INBOX_BASELINE==='1';
  for(const scenario of beforeChange?['reopen']:['reopen','invalidate','retry']){
   const first=Promise.withResolvers(), release=Promise.withResolvers();
   const transfers=[];
   const intercept=async route=>{
    const request=route.request();
    const body=request.method()==='POST'?request.postDataJSON():null;
    if(body?.op!=='inbox'||!body.data?.details||body.data.before)return route.fallback();
    const entry={sent:request.postDataBuffer().length,received:0};
    transfers.push(entry);
    const fail=scenario==='retry'&&transfers.length===1;
    const response=await route.fetch();
    entry.received=(await response.body()).length;
    first.resolve();
    await release.promise;
    if(fail)return route.fulfill({status:502,body:'Test interruption'});
    await route.fulfill({response});
   };
   const endpoint='http://127.0.0.1:8795/direct';
   const dialog=mail.getByRole('dialog',{name:'受信ボックス'});
   await mail.route(endpoint,intercept);
   try{
    await inbox.click();
    const deadline=AbortSignal.timeout(10000);
    await Promise.race([first.promise,new Promise((_,reject)=>{
     deadline.addEventListener('abort',()=>reject(Error('Inbox response did not reach the test gate')),{once:true});
    })]);
    await inbox.click();
    await dialog.waitFor({state:'detached'});
    if(scenario==='invalidate')await mail.evaluate(()=>window.dispatchEvent(new CustomEvent('next-invalid',{detail:['guild']})));
    await inbox.click();
    await dialog.getByText('メンション',{exact:true}).click();
    await mail.waitForTimeout(220);
    assert.equal(await dialog.getByText('@sora 確認',{exact:true}).count(),0);
    const releasedAt=performance.now();
    release.resolve();
    await dialog.getByText('@sora 確認',{exact:true}).waitFor();
    console.log('inbox reopen',JSON.stringify({scenario,
     calls:transfers.length,
     requestBytes:transfers.reduce((sum,x)=>sum+x.sent,0),
     responseBytes:transfers.reduce((sum,x)=>sum+x.received,0),
     visibleMs:Math.round(performance.now()-releasedAt)
    }));
    assert.equal(transfers.length,scenario==='reopen'&&!beforeChange?1:2);
    await inbox.click();
    await dialog.waitFor({state:'detached'});
   }finally{
    release.resolve();
    await mail.unroute(endpoint,intercept);
   }
  }
 }
 await inbox.click();
 await mail.getByText('メンション',{exact:true}).first().click();
 await mail.locator('[aria-label="受信ボックス"]').getByText('@sora 確認',{exact:true}).waitFor({timeout:5500});
 await inbox.click();
 await mail.getByRole('button',{name:'受信ボックス',exact:true}).first().click();
 await mail.getByText('メンション',{exact:true}).first().click();
 await mail.getByLabel('メンションを閉じる').first().click();
 await mail.getByLabel('メンションを閉じる').waitFor({state:'detached'});
 await inbox.click();
 console.log('inactive channel inbox passed');
 await click(mail,(await liveTest.db.prepare("SELECT title FROM guilds WHERE id LIKE 'srv/%'").first()).title);
 if(process.env.COVO_READ_CHECK==='1'){
  const endpoint='http://127.0.0.1:8795/direct';
  const rejectRead=route=>route.request().method()==='POST'&&route.request().postDataJSON().op==='readServer'
   ?route.fulfill({status:503,body:'{}',contentType:'application/json'}):route.fallback();
  const mark=async()=>{await mail.locator('.covo-server-title').click();await click(mail,'すべて既読にする')};
  const success=mail.getByText('すべてのチャンネルを既読にしました',{exact:true});
  await mail.route(endpoint,rejectRead);
  try{
   await mark();
   await mail.getByText('既読にできませんでした。',{exact:true}).first().waitFor();
   assert.equal(await success.count(),0);
  }finally{await mail.unroute(endpoint,rejectRead)}
  await mark();
  await success.first().waitFor();
  console.log('read all failed without false confirmation and retry succeeded');
 }
 await mail.locator('.covo-server-title').click();await click(mail,'サーバー設定');
 await mail.getByLabel(/^親チャンネル/).selectOption({label:'#一般'},{timeout:5000});
 await mail.getByLabel('スレッド名',{exact:true}).fill('一般の話題');
 await click(mail,'スレッドを作成');
 await mail.waitForFunction(()=>document.body.textContent.includes('一般の話題'),null,{timeout:6000});
 assert.equal(await liveTest.db.prepare("SELECT count(*) n FROM next_threads WHERE parent LIKE 'srv/%'").first('n'),1);
 console.log('general thread passed');
 await mail.keyboard.press('Escape');
 if(process.env.COVO_11X_TEST==='1'){
  async function createChannel(kind,name){
   await mail.locator('.covo-server-title').click();await click(mail,'チャンネルを作成');
   const form=mail.getByRole('dialog',{name:'チャンネルを作成'});
   await form.getByText(kind,{exact:true}).click();
   await form.getByLabel('チャンネル名',{exact:true}).fill(name);
   if(kind==='フォーラム')await form.getByLabel('投稿ガイド（任意）').fill('最初にテーマを書いてください。');
   await form.getByRole('button',{name:'チャンネルを作成',exact:true}).click();
  }
  await createChannel('フォーラム','交流フォーラム');
  await mail.getByRole('heading',{name:'交流フォーラム'}).waitFor();
  await mail.getByText('最初にテーマを書いてください。',{exact:true}).waitFor();
  await mail.getByLabel('トピックを検索').fill('自己');
  await mail.getByLabel('トピック名').fill('自己紹介');
  await click(mail,'トピックを作成');
  await mail.getByRole('heading',{name:'自己紹介'}).waitFor();
  await mail.locator('.covo-server-title').click();await click(mail,'チャンネルを作成');
  const form=mail.getByRole('dialog',{name:'チャンネルを作成'});
  assert.equal(await form.getByText('ボイス',{exact:true}).count(),0);
  await form.getByRole('button',{name:'キャンセル'}).click();
  assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM guild_channel_types WHERE kind='forum'").first()).n,1);
  console.log('forum topic navigation and deferred voice verified');
 }
 await mail.locator('.covo-server-title').click();await click(mail,'サーバーを削除');
 await mail.getByRole('dialog',{name:'サーバーの削除確認'}).waitFor();
 await click(mail,'完全に削除する');
 await mail.locator('.covo-server-title').waitFor({state:'detached',timeout:6000});
 assert.equal(await liveTest.db.prepare('SELECT id FROM guilds').first(),null);
 console.log('server delete UI passed');
 if(process.env.COVO_READ_CHECK==='1'){
  await mail.locator('.covo-dm-item').first().click({button:'right'});
  await mail.getByRole('menuitem',{name:'DMを開いて確認',exact:true}).click();
  await mail.getByRole('log').locator('article.covo-message').first().waitFor();
  assert.equal(await mail.getByText('DMを既読にしました',{exact:true}).count(),0);
  console.log('DM context menu opens the conversation without a premature receipt');
 }
 await mail.locator('.covo-dm-item').first().hover();
 await click(mail,'dev のDMを閉じる');
 await mail.locator('.covo-dm-item').first().waitFor({state:'detached'});
 await mail.waitForFunction(()=>document.readyState==='complete');
 await mail.waitForTimeout(400);
 await mail.reload();
 await mail.locator('.covo-app-shell').waitFor();
 await mail.locator('.covo-dm-item').first().waitFor({state:'detached'});
 console.log('hidden DM after reload passed');
 await click(mail,'フレンド');await click(mail,'すべて');await click(mail,'dev にメッセージ');
 await see(mail,'返信です');
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  const openDesktopSettings=async()=>{
   await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await mail.getByRole('button',{name:'通知',exact:true}).last().click();
   return mail.getByRole('region',{name:'Windows 通知'});
  };
  const panel=await openDesktopSettings();
  const preview=panel.getByRole('combobox');
  await preview.selectOption('hidden');
  await panel.getByLabel('操作中も別の会話を通知',{exact:true}).click();
  assert.equal(await mail.getByRole('region',{name:'この端末の通知設定'}).count(),0);
  await mail.reload();
  await openDesktopSettings();
  assert.equal(await preview.inputValue(),'hidden');
  await mail.evaluate(()=>sessionStorage.setItem('test-web-only','1'));
  console.log('desktop privacy settings and independent Web Push settings passed');
 }
 await mail.addInitScript(()=>{
  const endpoint='mock-subscription';
  const browserPermission='mock-push-permission';
  let grant=false;
  window.allowPush=()=>{grant=true};
  const read=()=>{
   const data=JSON.parse(sessionStorage.getItem(endpoint)||'null');
   if(!data)return null;
   return {endpoint:data.url,options:{applicationServerKey:new Uint8Array(data.key)},toJSON:()=>({
    keys:{auth:'a'.repeat(22),p256dh:'B'+'a'.repeat(86)}
   }),unsubscribe:async()=>{sessionStorage.removeItem(endpoint);return true}};
  };
  const reg={active:{scriptURL:location.origin+'/next-push.js'},pushManager:{
   getSubscription:async()=>read(),subscribe:async options=>{
    sessionStorage.setItem(endpoint,JSON.stringify({url:'https://fcm.googleapis.com/fcm/send/'+crypto.randomUUID(),key:[...options.applicationServerKey]}));
    return read();
   }
  }};
  const serviceWorker=new EventTarget();
  Object.assign(serviceWorker,{getRegistration:async()=>reg,ready:Promise.resolve(reg),register:async()=>reg});
  Object.defineProperty(navigator,'serviceWorker',{value:serviceWorker,configurable:true});
  Object.defineProperty(window,'Notification',{value:{
   get permission(){return sessionStorage.getItem(browserPermission)||'default'},
   requestPermission:async()=>{if(grant)sessionStorage.setItem(browserPermission,'granted');return grant?'granted':'default'}
  },configurable:true});
  if(!window.PushManager)Object.defineProperty(window,'PushManager',{value:class{}});
 });
 const pushCalls=[];
 const collectPush=request=>{
  if(request.method()==='POST'&&request.url().endsWith(':8795/direct')){
   const body=request.postDataJSON();
   if(body.op==='push')pushCalls.push(body.data.op);
  }
 };
 mail.on('request',collectPush);
 await mail.reload();
 const pushOffer=mail.getByRole('region',{name:'この端末の通知設定'});
 const acceptPush=pushOffer.getByRole('button',{name:'この端末で有効にする'});
 await acceptPush.click();
 await pushOffer.getByRole('status').waitFor();
 assert.deepEqual(pushCalls,[]);
 await mail.evaluate(()=>window.allowPush());
 await acceptPush.click();
 await pushOffer.waitFor({state:'hidden'});
 assert.deepEqual(pushCalls,['key','save']);
 await mail.reload();
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await mail.getByRole('button',{name:'通知',exact:true}).last().click();
 const removePush=mail.getByRole('button',{name:'この端末の通知を解除'});
 await removePush.waitFor();
 assert.equal(await pushOffer.count(),0);
 assert.equal(await mail.getByRole('button',{name:'通知を有効にする',exact:true}).count(),0);
 await mail.evaluate(()=>localStorage.removeItem('next-push-v1'));
 await mail.getByRole('button',{name:'アプリ情報',exact:true}).click();
 await mail.getByRole('button',{name:'通知',exact:true}).last().click();
 await mail.waitForFunction(()=>JSON.parse(localStorage.getItem('next-push-v1')||'null')?.endpoint);
 const pushRoute='http://127.0.0.1:8795/direct';
 let expiredStatus=0;
 const expirePush=async route=>{
  const request=route.request();
  const body=request.method()==='POST'?request.postDataJSON():null;
  const headers={'Access-Control-Allow-Origin':new URL(mail.url()).origin};
  if(body?.op==='push'&&body.data.op==='test')return route.fulfill({status:403,headers});
  if(body?.op==='push'&&body.data.op==='status'&&expiredStatus++<2)
   return route.fulfill({json:{enabled:false,routing:false},headers});
  return route.fallback();
 };
 const oldEndpoint=await mail.evaluate(()=>JSON.parse(localStorage.getItem('next-push-v1')).endpoint);
 await mail.route(pushRoute,expirePush);
 await mail.getByRole('button',{name:'テスト通知を送る',exact:true}).click();
 await mail.getByText('この端末の通知登録が無効になりました。もう一度有効にしてください。').waitFor();
 const enableAgain=mail.getByRole('button',{name:'通知を有効にする',exact:true});
 await enableAgain.click();
 await removePush.waitFor();
 await mail.unroute(pushRoute,expirePush);
 assert.notEqual(await mail.evaluate(()=>JSON.parse(localStorage.getItem('next-push-v1')).endpoint),oldEndpoint);
 const pushPermission=permission=>mail.evaluate(value=>{
  sessionStorage.setItem('mock-push-permission',value);
  window.dispatchEvent(new FocusEvent('focus'));
 },permission);
 await pushPermission('denied');
 await enableAgain.waitFor();
 await pushPermission('granted');
 await removePush.waitFor();
 await removePush.click();
 await mail.getByRole('button',{name:'通知を有効にする',exact:true}).waitFor();
 assert.deepEqual(pushCalls,['key','save','status','status','test','status','key','status','save','status','remove']);
 mail.off('request',collectPush);
 await mail.evaluate(()=>{
  for(const key of Object.keys(sessionStorage))if(key.startsWith('next-push-offer/'))sessionStorage.removeItem(key);
  sessionStorage.setItem('covo.pair.channel','beta');
 });
 await mail.reload();
 await pushOffer.waitFor();
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await mail.getByRole('button',{name:'通知',exact:true}).last().click();
 await enableAgain.click();
 await removePush.waitFor();
 await mail.locator('.covo-push-offer').waitFor({state:'detached'});
 if(process.env.COVO_DESKTOP_CHECK==='1'){
  await mail.getByRole('button',{name:'端末ごとの通知を管理'}).click();
  const routes=mail.getByRole('region',{name:'端末ごとの通知'});
  const toggle=routes.getByRole('switch',{name:'通知を受け取る',exact:true}).first();
  await toggle.uncheck();
  await routes.getByText('通知設定を保存',{exact:true}).click();
  await routes.getByText('通知設定を保存しました').waitFor();
  await routes.getByText('再取得',{exact:true}).click();
  await routes.locator('input:not(:checked)').first().waitFor();
  assert.equal(await toggle.isChecked(),false);
  await toggle.check();
  await routes.getByText('通知設定を保存',{exact:true}).click();
  await routes.getByText('通知設定を保存しました').waitFor();
  console.log('Notification device route saved and restored without pairing');
 }
 await removePush.click();
 await enableAgain.waitFor();
 console.log('push offer, permission changes, expiry, recovery, settings enrollment and removal passed');
 await mail.getByRole('button',{name:'アプリ情報',exact:true}).click();
 await mail.getByRole('button',{name:'外観',exact:true}).click();
 assert.equal(await mail.getByRole('button',{name:'プレビューを拡大'}).count(),0);
 assert.equal(await mail.locator('.covo-settings-chat-preview .covo-message-body').count(),2);
 await mail.getByRole('button',{name:'アプリ情報',exact:true}).click();
 const releaseRoute='**/release.json';
 const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
 const revision='a'.repeat(64);
 const newerVersion=version.replace(/\d+$/,patch=>String(Number(patch)+1));
 await mail.route(releaseRoute,route=>route.fulfill({json:{version,revision}}));
 await click(mail,'更新を確認する');
 await mail.getByText('最新バージョンです。',{exact:true}).waitFor();
 await mail.unroute(releaseRoute);
 await mail.route(releaseRoute,route=>route.fulfill({json:{version,revision:'invalid'}}));
 await click(mail,'更新を確認する');
 await mail.getByText('更新を確認できませんでした。通信状況を確認してください。',{exact:true}).waitFor();
 await mail.unroute(releaseRoute);
 await mail.route(releaseRoute,route=>route.fulfill({json:{version:newerVersion,revision}}));
 await click(mail,'更新を確認する');
 // The protected production build mounts the separate update banner. Its behavior is exercised by checks/manual-release-check.mjs.
 await mail.getByText('利用できる更新があります。',{exact:true}).waitFor();
 await mail.unroute(releaseRoute);
 await click(mail,'素材とライセンス');
 const licenses=mail.getByRole('dialog',{name:'素材とライセンス'});
 await licenses.getByRole('link',{name:'Lucideのライセンス'}).waitFor();
 assert.equal(await licenses.getByRole('link',{name:'CC BY 4.0'}).getAttribute('href'),'/twemoji-LICENSE.txt');
 await mail.keyboard.press('Escape');
 await licenses.waitFor({state:'hidden'});
 await mail.getByRole('button',{name:'診断情報',exact:true}).click();
 await click(mail,'診断内容を確認');await click(mail,'この診断を送信');
 await mail.getByText(/診断を送信しました/).waitFor();
 await mail.keyboard.press('Escape');await click(mail,'フレンド');await click(mail,'すべて');
 await mail.getByRole('button',{name:'その他',exact:true}).first().click();
 await g.context().setOffline(true);
 await g.evaluate(async()=>{
  const db=await new Promise(resolve=>{const r=indexedDB.open('covo-next-direct');r.onsuccess=()=>resolve(r.result)});
  const tx=db.transaction('local','readwrite'),store=tx.objectStore('local');
  const keys=await new Promise(resolve=>{const r=store.getAllKeys();r.onsuccess=()=>resolve(r.result)});
  const scope=keys.find(x=>x.startsWith('key/')).slice(4);
  for(let i=0;i<300;i++)store.put({age:90},scope+'history/dm/multi/'+crypto.randomUUID());
  await new Promise(resolve=>tx.oncomplete=resolve);db.close();
 });
 await mail.getByRole('menuitem',{name:'ブロックする'}).click();
 await click(mail,'ブロック中');await click(mail,'ブロックを解除');
 await mail.getByText('ブロックを解除',{exact:true}).waitFor({state:'hidden'});
 await g.context().setOffline(false);
 await g.evaluate(()=>window.dispatchEvent(new Event('online')));
 await g.waitForFunction(async()=>{
  const db=await new Promise(resolve=>{const r=indexedDB.open('covo-next-direct');r.onsuccess=()=>resolve(r.result)});
  const keys=await new Promise(resolve=>{const r=db.transaction('local').objectStore('local').getAllKeys();r.onsuccess=()=>resolve(r.result)});
  db.close();return !keys.some(k=>String(k).includes('dm/multi/'));
 },null,{timeout:9000});
 console.log('offline block and unblock passed');
 await click(reviewer,'サービス運用');
 await reviewer.locator('#platform-operations').waitFor({timeout:6000});
 const operations=reviewer.locator('section[aria-labelledby="platform-operations"]');
 const activeLimits=operations.getByRole('region',{name:'施行中の制限'});
 const saveOperation=async(message='運用設定を反映しました。')=>{
  await operations.locator('input[name=reason]').fill('qa operations');
  await selectGoogle(reviewer,'本人確認して反映','reviewer@example.com');
  await reviewer.locator('.covo-notice-card').getByText(message,{exact:true}).first().waitFor();
 };
 const tester=operations.getByPlaceholder('@ユーザーID または アカウントID');
 await tester.fill('invalid!');
 await operations.getByText(/半角英数字と/).waitFor({timeout:3000});
 await tester.fill('@de');
 await operations.getByRole('option',{name:/@dev/}).click({timeout:8000});
 await operations.locator('button').filter({hasText:/×$/}).last().click();
 await operations.getByLabel('アプリ全体を停止').check();
 await operations.getByLabel('解除時刻を設定する').check();
 await operations.getByLabel('お知らせを掲載する').check();
 await operations.getByLabel('見出し').fill('試験メンテナンスのお知らせ');
 await operations.getByLabel('本文').fill('試験環境のため、解除までお待ちください。https://example.org/info');
 await click(reviewer,'変更内容を確認');
 await saveOperation();
 await activeLimits.getByText('アプリ全体を停止中').waitFor();
 const rejectRead=async route=>{
  if(route.request().postDataJSON()?.cmd==='operations'&&route.request().postDataJSON()?.data?.op==='read')await route.fulfill({status:503});
  else await route.continue();
 };
 const controlRoute='http://127.0.0.1:8795/direct';
 await reviewer.route(controlRoute,rejectRead);
 try {
  await activeLimits.getByRole('button',{name:'更新',exact:true}).click();
  await operations.getByRole('alert').filter({hasText:/運用設定を読み込めません/}).waitFor();
  await activeLimits.getByText('アプリ全体を停止中').waitFor();
 }finally{await reviewer.unroute(controlRoute,rejectRead);}
 await activeLimits.getByRole('button',{name:'更新',exact:true}).click();
 await operations.getByRole('alert').waitFor({state:'hidden'});
 assert.equal(await operations.getByLabel('アプリ全体を停止').count(),0);
 assert.equal(await liveTest.paused(),true);
 const until=(await liveTest.db.prepare("SELECT json_extract(config,'$.maintenanceUntil') until FROM next_ops WHERE id=1").first()).until;
 assert.ok(until>Date.now());
 await mail.bringToFront();
 await mail.reload();
 const maintenance=mail.locator('main[data-auth-view=maintenance]');
 await maintenance.getByRole('heading',{name:'ただいまメンテナンス中です'}).waitFor();
 await maintenance.getByText('アカウントを切り替える',{exact:true}).click();
 assert.equal(await maintenance.locator('details[open] button').count(),2);
 await maintenance.getByText('アカウントを切り替える',{exact:true}).click();
 await maintenance.getByRole('region',{name:'運営のお知らせ'}).getByText('試験メンテナンスのお知らせ').waitFor();
 await maintenance.getByRole('link',{name:'運営コンソールを開く'}).waitFor({state:'hidden'});
 const operator=await reviewer.context().newPage();
 await operator.goto(new URL('/?view=chat#talk',reviewer.url()).href);
 const operatorConsole=operator.getByRole('link',{name:'運営コンソールを開く'});
 await operatorConsole.waitFor();
 const [consolePage]=await Promise.all([operator.waitForEvent('popup'),operatorConsole.click()]);
 await consolePage.getByRole('heading',{name:'運営コンソール',exact:true}).waitFor();
 await consolePage.getByRole('button',{name:'サービス運用',exact:true}).waitFor();
 await consolePage.close();
 await operator.close();
 assert.equal(await mail.locator('.covo-app-shell').count(),0);
 await mail.evaluate(()=>{window.restoreClock=Date.now;Date.now=()=>window.restoreClock()+2*86400000;});
 const blockedApp=mail.waitForResponse(r=>r.request().method()==='POST'&&r.request().postData()?.includes('"op":"app"'));
 await maintenance.getByRole('button',{name:'状態を再確認'}).click();
 const skewedApp=await blockedApp;
 assert.equal(skewedApp.status(),403);
 assert.equal(await mail.locator('.covo-app-shell').count(),0);
 await mail.evaluate(()=>{Date.now=window.restoreClock;delete window.restoreClock;});
 const retry=mail.getByRole('button',{name:/状態を再確認|もう一度開く/});
 const normalApp=mail.waitForResponse(r=>r.request().method()==='POST'&&r.request().postData()?.includes('"op":"app"')&&r.status()===200);
 await retry.click();
 const deniedApp=await normalApp;
 assert.equal(deniedApp.status(),200);
 const statusOnly=await deniedApp.json();
 assert.equal(statusOnly.error,'maintenance');
 assert.equal(statusOnly.service.maintenance.all,true);
 assert.equal(statusOnly.transport,undefined);
 assert.equal(statusOnly.workspace,undefined);
 assert.equal(await mail.locator('.covo-app-shell').count(),0);
 await maintenance.getByRole('heading',{name:'ただいまメンテナンス中です'}).waitFor();
 // Simulate the saved server deadline passing, leaving the policy revision and devices unchanged.
 await liveTest.db.prepare("UPDATE next_ops SET config=json_set(config,'$.maintenanceUntil',?) WHERE id=1").bind(Date.now()-1000).run();
 await mail.evaluate(()=>document.querySelector('main[data-auth-view="maintenance"] button.primary')?.click());
 await mail.locator('.covo-app-shell').first().waitFor();
 const peerMaintenance=g.locator('main[data-auth-view=maintenance]');
 await peerMaintenance.getByRole('heading',{name:'ただいまメンテナンス中です'}).waitFor();
 await peerMaintenance.getByRole('button',{name:'状態を再確認'}).click();
 await g.locator('.covo-app-shell').first().waitFor();
 await activeLimits.getByRole('button',{name:'更新'}).click();
 await activeLimits.getByText('施行中のメンテナンス制限はありません。').waitFor();
 await operations.getByLabel('新規申請の受付を停止').check();
 await operations.getByLabel('新規サーバー作成を停止').check();
 await click(reviewer,'変更内容を確認');
 await saveOperation();
 await activeLimits.getByText('新規サーバー作成を停止中').waitFor();
 await activeLimits.getByRole('button',{name:'施行内容を変更'}).click();
 await operations.getByLabel('新規サーバー作成を停止').uncheck();
 await click(reviewer,'変更内容を確認');
 await saveOperation();
 await activeLimits.getByText('新規サーバー作成を停止中').waitFor({state:'hidden'});
 liveTest.setAdmissionOffline(true);
 await activeLimits.getByRole('button',{name:'制限を解除'}).click();
 const pendingMessage='設定は保存されました。新規申請の受付への反映を確認しています。';
 await saveOperation(pendingMessage);
 await activeLimits.getByText('施行中のメンテナンス制限はありません。').waitFor();
 await activeLimits.getByText('新規申請の受付は同期待ちです。').waitFor();
 const announcement=reviewer.locator('.covo-notice-announcement');
 assert.equal(await announcement.textContent(),pendingMessage);
 assert.ok(await announcement.evaluate(element=>element.getBoundingClientRect().width<=1&&getComputedStyle(element).clipPath!=='none'));
 assert.equal(await operations.getByText(pendingMessage,{exact:true}).count(),0);
 assert.equal(await liveTest.paused(),true);
 liveTest.setAdmissionOffline(false);
 await activeLimits.getByRole('button',{name:'更新'}).click();
 await activeLimits.getByText('新規申請の受付は同期待ちです。').waitFor({state:'hidden'});
 await activeLimits.getByText('施行中のメンテナンス制限はありません。').waitFor();
 assert.equal(await liveTest.paused(),false);
 console.log('release survives admission sync failure, one visible notification, authorized retry completed');
 console.log('maintenance notice, server deadline, local clock, notification, edit and release passed');
 const news=mail.getByRole('dialog',{name:'運営のお知らせ'});
 await news.getByRole('link').waitFor({timeout:6000});
 assert.equal(await news.getByRole('link').getAttribute('href'),'https://example.org/info');
 await news.getByRole('button',{name:'閉じる'}).click();
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await mail.getByRole('button',{name:'アプリ情報',exact:true}).click();
 await click(mail,'お知らせを確認');
 await news.getByRole('button',{name:'全体をコピー'}).waitFor();
 await mail.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async value=>window.copiedNotice=value}}));
 await news.getByRole('button',{name:'全体をコピー'}).click();
 assert.match(await mail.evaluate(()=>window.copiedNotice),/^試験メンテナンスのお知らせ\n試験環境/);
 await news.getByRole('button',{name:'URLをコピー'}).click();
 assert.equal(await mail.evaluate(()=>window.copiedNotice),'https://example.org/info');
 await mail.evaluate(()=>{delete navigator.clipboard;delete window.copiedNotice});
 await operations.getByRole('button',{name:'配信を停止する'}).click();
 await saveOperation();
 await news.waitFor({state:'detached',timeout:8000});
 await mail.keyboard.press('Escape');
 console.log('operations on and off passed');
 await click(reviewer,'復旧支援');
 const target=await liveTest.db.prepare('SELECT uid FROM handles LIMIT 1').first('uid');
 await reviewer.getByRole('combobox',{name:'対象のアカウント'}).fill(target);
 await reviewer.getByRole('option',{name:new RegExp(target)}).first().click();
 await reviewer.locator('input[name=reason]').first().fill('qa recovery');
 await selectGoogle(reviewer,'本人確認して状態を表示','reviewer@example.com');
 await reviewer.getByText('端末登録',{exact:true}).waitFor({timeout:8000});
 await click(reviewer,'サーバー');
 await reviewer.getByText('表示できるサーバーはありません。').waitFor({timeout:6000});
 console.log('operations recovery server panels passed');
 await click(reviewer,'ストレージ');
 await reviewer.locator('#platform-storage').waitFor({timeout:6000});
 await reviewer.getByText('確認したファイル',{exact:true}).waitFor();
 const storage=reviewer.locator('section[aria-labelledby="platform-storage"]');
 await storage.getByLabel('ファイルの用途').selectOption('banner');
 await storage.getByText('表示できるファイルはありません。',{exact:true}).waitFor();
 const profileUid=await liveTest.db.prepare("SELECT uid FROM handles WHERE name='sora'").first('uid');
 const updateBanner=liveTest.db.prepare("UPDATE next_profiles SET profile=json_set(profile,'$.bannerUrl',?) WHERE uid=?");
 await updateBanner.bind('data:image/webp;base64,YWJjZA==',profileUid).run();
 await storage.getByRole('button',{name:'更新'}).click();
 await storage.getByRole('heading',{name:'プロフィール背景画像 1 件'}).waitFor();
 await liveTest.db.prepare("UPDATE next_profiles SET profile=json_remove(profile,'$.bannerUrl') WHERE uid=?").bind(profileUid).run();
 await storage.getByRole('button',{name:'更新'}).click();
 await storage.getByText('表示できるファイルはありません。',{exact:true}).waitFor();
 await storage.getByLabel('ファイルの用途').selectOption('avatar');
 await storage.getByRole('heading',{name:/プロフィール画像.*件/}).waitFor();
 if(process.env.COVO_STORAGE_ACTIONS==='1'){
  let downloads=0;
  const logOpen=request=>{if(request.method()==='POST'&&request.postData()?.includes('"op":"open"')&&request.postData().includes('"cmd":"storage"'))downloads++};
  reviewer.on('request',logOpen);
  assert.equal(downloads,0);
  const row=storage.locator('li').first();
  await row.getByRole('button',{name:'プレビュー・保存'}).click();
  const viewer=reviewer.getByRole('dialog',{name:'ファイルのプレビュー'});
  await viewer.getByRole('img',{name:'保存された画像'}).waitFor();
  const [file]=await Promise.all([reviewer.waitForEvent('download'),viewer.getByRole('link',{name:'ダウンロード'}).click()]);
  assert.ok(readFileSync(await file.path()).length>0);
  await file.delete();
  await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
  assert.equal(downloads,1);
  await storage.getByLabel('表示中の画像をプレビュー').check();
  const tile=row.getByRole('button',{name:'画像を拡大'});
  await tile.locator('img').waitFor();
  const countBefore=downloads;
  await tile.click();
  await viewer.getByRole('img',{name:'保存された画像'}).waitFor();
  await viewer.getByRole('button',{name:'閉じる',exact:true}).click();
  assert.equal(downloads,countBefore);
  reviewer.off('request',logOpen);
  console.log('console preview fetched once and save reused the file');
 }
 console.log('storage filters and refresh after image addition and reset passed');
 await click(reviewer,'診断情報');
 await reviewer.locator('.control-diagnostic').first().waitFor();
 await reviewer.locator('.diag-open').first().click();
 await reviewer.getByRole('button',{name:'確認済みにする'}).first().click();
 await reviewer.locator('.diag-open').first().click();
 await reviewer.getByRole('button',{name:'未確認に戻す'}).first().waitFor();
 await reviewer.locator('.diag-modal').getByRole('button',{name:'閉じる'}).click();
 const download=reviewer.waitForEvent('download',{timeout:15000}).then(file=>({file}),error=>({error}));
 const exportResponse=reviewer.waitForResponse(r=>r.request().postData()?.includes('"cmd":"diagnostics"')&&r.request().postData()?.includes('"op":"export"'),{timeout:12000})
  .then(r=>r.status(),()=>null);
 await click(reviewer,'このページを出力');
 const {file,error}=await download;
 if(error){
  console.log('diagnostic export feedback',await exportResponse,await reviewer.locator('.control-shell [role="alert"],.control-shell [role="status"]').allTextContents());
  throw error;
 }
 assert.equal(file.suggestedFilename(),'covo-diagnostics.json');await file.delete();
 await click(reviewer,'アカウント制限');
 await reviewer.getByRole('button',{name:/@dev/}).click();
 await reviewer.locator('select[name=feature]').selectOption('attachment');
 reviewer.once('dialog',d=>d.accept());
 await click(reviewer,'機能制限を確認');
 await reviewer.getByText(/ファイル送信 · /).first().waitFor({timeout:5000});
 console.log('admin feature limit passed');
 await reviewer.locator('select[name=mode]').selectOption('suspended');
 await reviewer.locator('input[name=hours]').first().fill('3');
 reviewer.once('dialog',d=>d.accept());
 await click(reviewer,'利用状態の変更を確認');
 await reviewer.getByRole('complementary',{name:'システム通知'}).getByText('利用状態を変更しました。').last().waitFor();
 assert.equal(await reviewer.locator('select[name=mode]').inputValue(),'suspended');
 await reviewer.locator('select[name=mode]').selectOption('banned');
 reviewer.once('dialog',d=>d.accept());
 await click(reviewer,'利用状態の変更を確認');
 await reviewer.getByRole('complementary',{name:'システム通知'}).getByText('利用状態を変更しました。').last().waitFor();
 await g.getByText('端末と利用権限の確認が必要です').waitFor();
 await reviewer.locator('select[name=mode]').selectOption('active');
 reviewer.once('dialog',d=>d.accept());
 await click(reviewer,'利用状態の変更を確認');
 await reviewer.getByRole('complementary',{name:'システム通知'}).getByText('利用状態を変更しました。').last().waitFor();
 await click(reviewer,'監査ログ');
 await reviewer.getByText('利用制限・お知らせの変更',{exact:false}).first().waitFor({timeout:6000});
 await click(reviewer,'運営権限');
 const permissions=reviewer.locator('[aria-labelledby=platform-grants-heading]');
 const grantLookup=permissions.getByRole('combobox',{name:'運営者を検索'});
 await grantLookup.fill('@dev');
 await permissions.getByRole('option',{name:/@dev/}).click();
 await click(reviewer,'権限を確認');
 await permissions.getByRole('heading',{name:'@dev'}).waitFor({timeout:8000});
 for(const revoke of [false,true]){
  await permissions.locator('.ops-choice').click();
  await grantLookup.fill('qaDelegate');
  await permissions.getByRole('button',{name:/未登録の運営者として照合/}).click();
  await click(reviewer,'権限を確認');
  await permissions.getByLabel(revoke?'運営権限を失効する':'ストレージ使用状況の閲覧').check({timeout:8000});
  if(!revoke)await permissions.getByLabel('登録申請の承認・却下').check({timeout:4000});
  await permissions.locator('[name=reason]').fill('qa-test');
  await selectGoogle(reviewer,revoke?'本人確認して失効':'本人確認して保存','reviewer@example.com');
  await reviewer.getByRole('complementary',{name:'システム通知'}).getByText(revoke?'運営権限を失効させました。':'運営権限を更新しました。').waitFor({timeout:8000});
  await verifyReviewer(!revoke);
 }
 await click(reviewer,'監査ログ');
 await reviewer.getByText('qa-test',{exact:true}).first().waitFor({timeout:6000});
 console.log('admin grant and revoke via popup passed');
 console.log('admin diagnostics and restriction passed');
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 const sibling=await mail.context().newPage();
 await sibling.goto(mail.url());
 await sibling.locator('.covo-app-shell').waitFor({timeout:12000});
 await mail.bringToFront();
 await click(mail,'セキュリティセンター');
 console.log('before lock');
 const lockPanel=mail.getByRole('region',{name:'暗号化チャットのロック'});
 await click(mail,'PINを設定してロックを使う');
 await lockPanel.locator('input[name=pin]').fill('530761');
 await lockPanel.locator('input[name=confirmPin]').fill('530761');
 await click(mail,'PINを保存');
 await lockPanel.getByText('今すぐロック').waitFor();
 if(process.env.COVO_AUTO==='1'){
  await mail.getByRole('region',{name:'暗号化チャットのロック'}).locator('select').selectOption('1');
  for(const elapsed of [58000,61000]){
   const covered=await mail.evaluate(ms=>{
    const now=Date.now;
    window.dispatchEvent(new Event('pagehide'));
    const covered=document.documentElement.hasAttribute('data-covo-chat-private');
    Date.now=()=>now()+ms;
    try{window.dispatchEvent(new Event('pageshow'))}finally{Date.now=now}
    return covered;
   },elapsed);
   assert.equal(covered,true);
   if(elapsed<60000)assert.equal(await mail.locator('html[data-covo-chat-private]').count(),0);
  }
  console.log('auto-lock threshold tested');
 }else await click(mail,'今すぐロック');
 for(const p of [mail,sibling]){
  await p.getByRole('button',{name:'PINで開く'}).waitFor({timeout:7000});
  assert.equal(await p.locator('.covo-app-shell').count(),0);
 }
 {
  const pin=mail.getByLabel('チャットのPIN',{exact:true});
  await pin.fill('530762');
  await click(mail,'PINで開く');
  await mail.getByRole('alert').filter({hasText:/PIN/}).waitFor();
  assert.equal(await mail.locator('.covo-app-shell').count(),0);
  await pin.fill('530761');
  await click(mail,'PINで開く');
 }
 for(const p of [mail,sibling])await p.locator('.covo-app-shell').waitFor({timeout:12000});
 console.log('lock/unlock both tabs');
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await click(mail,'セキュリティセンター');
 const fresh=await restore();
 await fresh.close();await mail.bringToFront();
 console.log('account recovery after restart, new device still gated');
 await click(mail,'すべての端末からログアウト');
 await mail.locator('[aria-labelledby=session-revocation-heading] input').fill('Only-for-local-test-352');
 await click(mail,'本人確認してログアウト');
 await mail.locator('.covo-app-shell').waitFor({state:'hidden',timeout:8000});
 await sibling.locator('.covo-app-shell').waitFor({state:'hidden',timeout:8000});
 await sibling.close();
 await mail.waitForTimeout(1300);
 await liveTest.checkRevoked(email);
 await password(mail,email,false);
 await mail.locator('.covo-app-shell').waitFor({timeout:12000});
 console.log('logout and relogin passed');
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 await click(mail,'アカウントを削除');
 const panel=mail.locator('section[aria-label="アカウント削除"]');
 await panel.locator('input[autocomplete=off]').fill('アカウントを削除');
 await panel.locator('input[name=password]').fill('incorrect-test-password');
 await click(mail,'本人確認して削除を開始');
 await panel.getByText(/本人確認を完了できませんでした/).waitFor({timeout:8000});
 assert.equal(await liveTest.db.prepare('SELECT count(*) n FROM users WHERE disabled=3').first('n'),0);
 const context=mail.context(),url=mail.url();
 const dmRoom=await liveTest.db.prepare("SELECT id FROM rooms WHERE id LIKE 'dm/multi/%' LIMIT 1").first('id');
 assert.ok(dmRoom);
 const tag='next/'+dmRoom+'/sample';
 await liveTest.media.put(tag,'encrypted');
 await liveTest.db.prepare("INSERT INTO channel_parts VALUES(?,'sample',0,0,?,unixepoch()+600,1,9)").bind(dmRoom,tag).run();
 let cut;
 const interrupted=new Promise(resolve=>cut=resolve);
 await mail.route('**/direct',async r=>{
  if(!r.request().postData()?.includes('"op":"erase"'))return r.fallback();
  const response=await r.fetch();
  assert.equal((await response.json()).ok,true);
  await r.fulfill({status:503,body:'',headers:{'Access-Control-Allow-Origin':new URL(url).origin}});cut();
 });
 await panel.locator('input[name=password]').fill('Only-for-local-test-352');
 await click(mail,'本人確認して削除を開始');
 await Promise.race([interrupted,new Promise((_,reject)=>setTimeout(()=>reject(Error('erase timeout')),12000))]);
 await mail.close({runBeforeUnload:false});
 assert.equal(await liveTest.media.get(tag),null);
 mail=await context.newPage();
 await mail.goto(url);
 // Verify that a fresh tab resumes via the alternate host if the first
 // request fails after the account data has already been removed.
 let fellBack=false;
 await mail.route(/:8795\/direct(?:\?via=alternate)?$/,async route=>{
  if(route.request().postDataJSON()?.op!=='erase')return route.fallback();
  if(!route.request().url().includes('?'))return route.abort('connectionreset');
  fellBack=true;
  return route.continue();
 });
 for(const stage of ['batch','vault']){
  const pending=mail.locator('section[aria-label="アカウント削除"]');
  await pending.locator('input[autocomplete=off]').fill('アカウントを削除');
  await mail.evaluate(v=>localStorage.cut=v,stage);
  await pending.locator('input[name=password]').fill('Only-for-local-test-352');
  await click(mail,'本人確認して削除を開始');
  await mail.waitForFunction(()=>localStorage.cut==='stop',null,{timeout:12000});
  assert.ok(fellBack,'The resumed erasure must have reached the alternate endpoint');
  await mail.close({runBeforeUnload:false});
  mail=await context.newPage();await mail.goto(url);
  console.log('cut at '+stage);
 }
 const resume=mail.locator('section[aria-label="アカウント削除"]');
 await resume.locator('input[autocomplete=off]').fill('アカウントを削除',{timeout:9000});
 await resume.locator('input[name=password]').fill('Only-for-local-test-352');
 await click(mail,'本人確認して削除を開始');
 assert.equal(await liveTest.db.prepare('SELECT count(*) n FROM next_cases').first('n'),0);
 console.log('erase response lost, KV gone, new tab resumed');
 assert.equal(await liveTest.db.prepare('SELECT count(*) n FROM users WHERE disabled=3').first('n'),1);
 await mail.getByText('ログイン',{exact:true}).first().waitFor({timeout:8000});
 console.log('account deletion and reauthentication passed');
 console.log('channel join ACL, reaction, read-only, BAN, back to DM passed');
}

async function composerOffsets(page){
 return page.locator('form.covo-composer').evaluate(form=>{
  const controls=form.querySelectorAll('.covo-file-picker,.covo-message-input,.covo-composer-expressions,.covo-send');
  return Array.from(controls,node=>Math.round((form.getBoundingClientRect().bottom-node.getBoundingClientRect().bottom)*10));
 });
}
async function verifySticker(sender,recipient,tap,afterSend){
 const offsets=await composerOffsets(sender);
 assert.equal(offsets.length,4);
 const stickers=recipient.getByRole('log').locator('.covo-sticker-art');
 const before=await stickers.count();
 await sender.getByRole('button',{name:'絵文字とスタンプ',exact:true}).click();
 await sender.getByRole('button',{name:'スタンプ',exact:true}).click();
 await sender.locator('[data-emoji-choice]').first().click();
 const draft=sender.getByRole('button',{name:'選んだスタンプを送信',exact:true});
 await draft.waitFor();
 assert.deepEqual(await composerOffsets(sender),offsets);
 assert.equal(await stickers.count(),before);
 if(tap)await draft.click();
 else await sender.locator('.covo-send').click();
 await afterSend?.();
 await stickers.nth(before).waitFor();
 await draft.waitFor({state:'hidden'});
 console.log(tap?'DM sticker sent via preview':'Channel sticker sent via composer');
}

async function cropImage(editor){
 await editor.locator('input[type=file]').setInputFiles({
  name:'covo.png',mimeType:'image/png',
  buffer:readFileSync(new URL('../public/covo-splash-mark.png',import.meta.url)),
 });
 await editor.locator('canvas').waitFor();
 await editor.locator('canvas').press('ArrowLeft');
 await editor.getByRole('button',{name:'適用',exact:true}).click();
 await editor.locator('canvas').waitFor({state:'hidden'});
}

let videoSample;
async function verifyAttachmentRace(sender,recipient){
 const endpoint='http://127.0.0.1:8795/direct';
 const name='upload-race.png';
 const release=Promise.withResolvers();
 const intercepted=Promise.withResolvers(),continued=Promise.withResolvers();
 const isFile=(request,cmd)=>{
  if(request.method()!=='POST'||request.url()!==endpoint)return false;
  const header=request.headers()['x-file'];
  const p=header?JSON.parse(header):request.postDataJSON();
  return p?.op==='file'&&p.cmd===cmd&&p.part===0;
 };
 const intercept=async route=>{
  if(!isFile(route.request(),'put'))return route.fallback();
  intercepted.resolve();
  await release.promise;
  try{await route.continue()}finally{continued.resolve()}
 };
 await sender.route(endpoint,intercept);
 try{
  const waiting=recipient.waitForResponse(response=>isFile(response.request(),'get')&&response.status()===202,{timeout:15000});
  void waiting.catch(()=>{});
  await sender.locator('input[type=file][multiple]').last().setInputFiles({name,mimeType:'image/png',
   buffer:readFileSync(new URL('../public/covo-splash-mark.png',import.meta.url))});
  await sender.getByRole('button',{name:'添付の画質'}).click();
  await sender.getByRole('button',{name:'オリジナル',exact:true}).click();
  await sender.locator('.covo-send').click();
  await Promise.race([intercepted.promise,waiting]);
  await sender.getByRole('log').getByRole('progressbar',{name:'送信中 '+name}).locator('img').waitFor();
  assert.equal(await sender.getByRole('button',{name:'送信待ちから外す'}).count(),0);
  // A just-deleted item can leave the recipient scrolled away from the bottom.
  await recipient.getByRole('button',{name:'プレビュー '+name,exact:true}).scrollIntoViewIfNeeded({timeout:10000});
  await waiting;
  release.resolve();
  for(const page of [sender,recipient]){
   const preview=page.getByRole('button',{name:'プレビュー '+name,exact:true});
   await preview.locator('img').waitFor();
   assert.equal(await page.getByText('開けませんでした。',{exact:false}).count(),0);
  }
  console.log('DM attachment pending, retry and live preview passed on both devices');
 }finally{release.resolve();await Promise.race([continued.promise,new Promise(done=>setTimeout(done,1000))]);await sender.unroute(endpoint,intercept)}
}
async function verifyMediaTransport(sender,recipient,liveTest,operator){
 const downloads=new Map();
 const previewGets=new Map();
 const measure=request=>{
  if(request.method()!=='POST')return;
  try{
   const p=request.postDataJSON();
   if(p.op==='file'&&p.cmd==='get'){
    const target=p.part===-1?previewGets:downloads;
    target.set(p.id,(target.get(p.id)??0)+1);
   }
  }catch{}
 };
 recipient.on('request',measure);
 const image=Buffer.concat([readFileSync(new URL('../public/covo-splash-mark.png',import.meta.url)),Buffer.alloc(131072)]);
 const audio=Buffer.alloc(44+96_000);
 audio.write('RIFF');audio.writeUInt32LE(audio.length-8,4);audio.write('WAVEfmt ',8);
 audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);
 audio.writeUInt32LE(48_000,24);audio.writeUInt32LE(96_000,28);audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);
 audio.write('data',36);audio.writeUInt32LE(96_000,40);
 for(let n=0;n<48_000;n++)audio.writeInt16LE(Math.round(1000*Math.sin(n/17)),44+n*2);
 videoSample??=await makeVideoSample(sender);
 const {createHash}=await import('node:crypto');
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const samples=[
  {extension:'png',mimeType:'image/png',buffer:image,element:'img'},
  {extension:'webm',mimeType:'video/webm',buffer:videoSample,element:'video'},
  {extension:'wav',mimeType:'audio/wav',buffer:audio,element:'audio'},
 ];
 const fileInput=sender.locator('input[type=file][multiple]').last();
 const quality=sender.getByRole('button',{name:'添付の画質'});
 for(const original of [true,false]){
  const prefix=original?'qa-original-':'qa-compressed-';
  const files=samples.map(({extension,mimeType,buffer,element})=>({name:prefix+element+'.'+extension,mimeType,buffer}));
  if(!original)files.push({name:prefix+'fallback.gif',mimeType:'image/gif',buffer:Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64')});
  await fileInput.setInputFiles(files);
  assert.match(await quality.innerText(),/容量を抑える/);
  if(original){await quality.click();await sender.getByRole('button',{name:'オリジナル',exact:true}).click()}
  await sender.locator('.covo-send').click();
  await quality.waitFor({state:'hidden'});
  if(!original)await sender.getByLabel('システム通知').getByText('圧縮できなかったファイルはオリジナルで送信しました。',{exact:true}).waitFor();
  for(const [index,file] of files.entries()){
   const element=samples[index]?.element??'img';
   const preview=recipient.getByRole('log').getByRole('button',{name:new RegExp('^プレビュー '+file.name.split('.')[0]+'\\.')});
   await preview.scrollIntoViewIfNeeded();
   const id=await preview.evaluate(el=>el.closest('[data-id]').dataset.id);
   if(element!=='img'){assert.equal(downloads.get(id)??0,0);await preview.click();}
   const media=recipient.locator('[data-id="'+id+'"]').locator(element+'[src]');
   await media.waitFor({state:element==='audio'?'attached':'visible'});
   if(element==='audio')await recipient.locator('[data-id="'+id+'"] .cf-tools').waitFor();
   if(original&&index===0&&liveTest){
    assert.equal(previewGets.get(id),1);
    assert.equal(downloads.get(id)??0,0,'Showing the thumbnail must not download the original');
    const size=await media.evaluate(async el=>(await (await fetch(el.src)).blob()).size);
    assert.ok(size>0&&size<=32768);
    await preview.click();
    const viewer=recipient.getByRole('dialog',{name:file.name,exact:true});
    await viewer.locator('img').waitFor();
    const [saved]=await Promise.all([recipient.waitForEvent('download'),viewer.getByRole('link',{name:'表示中のファイルを保存'}).click()]);
    assert.equal(hash(readFileSync(await saved.path())),hash(file.buffer));await saved.delete();
    await viewer.getByRole('button',{name:'プレビューを閉じる'}).click();
    await viewer.waitFor({state:'hidden'});
    assert.equal(downloads.get(id),1);
    await preview.click();
    await viewer.locator('img').waitFor();
    await viewer.getByRole('button',{name:'プレビューを閉じる'}).click();
    assert.equal(downloads.get(id),1);
    console.log('Thumbnail only: '+size+' bytes; original and download: '+file.buffer.length+' bytes in one request');
    continue;
   }
   const bytes=Buffer.from(await media.evaluate(async el=>{
    const blob=await (await fetch(el.src)).blob();
    if(el instanceof HTMLImageElement)await el.decode();
    else {
     el.muted=true;
     try{
      await el.play();
      if(el.currentTime===0)await new Promise((resolve,reject)=>{
       const timer=setTimeout(()=>reject(Error('media playback timed out')),5000);
       const check=()=>{if(el.currentTime>0){clearTimeout(timer);el.removeEventListener('timeupdate',check);resolve()}};
       el.addEventListener('timeupdate',check);check();
      });
     }catch(error){throw Error(el.tagName+' '+blob.type+' ('+blob.size+' bytes) '+el.readyState+' '+el.error?.code+': '+error.message)}
     el.pause();
    }
    return [...new Uint8Array(await blob.arrayBuffer())];
   }).catch(error=>{throw Error(file.name+': '+error.message)}));
   if(original||index===samples.length)assert.equal(hash(bytes),hash(file.buffer),file.name);
   else assert.ok(bytes.length<file.buffer.length,file.name);
   if(original&&index===0){
    const fetched=downloads.get(id);assert.ok(fetched>0);
    await preview.click();
    const viewer=recipient.getByRole('dialog',{name:file.name,exact:true});
    await viewer.locator('img').waitFor();
    const [saved]=await Promise.all([recipient.waitForEvent('download'),viewer.getByRole('link',{name:'表示中のファイルを保存'}).click()]);
    assert.equal(hash(readFileSync(await saved.path())),hash(file.buffer));await saved.delete();
    await viewer.getByRole('button',{name:'プレビューを閉じる'}).click();
    await viewer.waitFor({state:'hidden'});
    assert.equal(downloads.get(id),fetched,'Opening the full image and saving reused downloaded parts');
    console.log('preview and save reused '+fetched+' file request(s)');
   }
  }
  await quality.waitFor({state:'hidden'});
 }
 if(liveTest){
  const file=/^プレビュー qa-compressed-fallback\./;
  const local=sender.getByRole('log').getByRole('button',{name:file});
  const remote=recipient.getByRole('log').getByRole('button',{name:file});
  const post=await remote.evaluate(el=>el.closest('[data-id]').dataset.id);
  const saved=(await liveTest.db.prepare('SELECT tag FROM channel_parts WHERE post=?').bind(post).all()).results;
  assert.ok(saved.length>0);
  if(operator){
   const room=await liveTest.db.prepare('SELECT room FROM channel_parts WHERE post=? LIMIT 1').bind(post).first('room');
   const id=hash(JSON.stringify(['attachment',room,post,0])).slice(0,24);
   await operator.getByRole('button',{name:'ストレージ',exact:true}).click();
   const storage=operator.locator('section[aria-labelledby="platform-storage"]');
   await storage.getByLabel('ファイルの用途').selectOption('attachment');
   let chosen=storage.locator('li').filter({hasText:id});
   for(let page=0;page<6;page++){
    await storage.getByText('確認したファイル',{exact:true}).waitFor();
    if(await chosen.count())break;
    await storage.getByRole('button',{name:'次のページ',exact:true}).click();
   }
   await chosen.waitFor();
   assert.equal(await chosen.getByRole('button',{name:'プレビュー・保存'}).count(),0);
   await chosen.getByRole('button',{name:'削除',exact:true}).click();
   const confirmation=operator.getByRole('dialog',{name:'保存先から削除しますか？'});
   await confirmation.getByLabel('削除理由（監査ログに記録）').fill('保存先の管理を試験環境で検証');
   await confirmation.getByRole('button',{name:'削除する',exact:true}).click();
   await confirmation.waitFor({state:'hidden'});
   await storage.getByText('ファイルを削除しました。').waitFor();
   assert.equal(await liveTest.db.prepare("SELECT COUNT(*) n FROM next_audit WHERE action='platformStorageDeleted' AND target=? AND json_extract(detail,'$.file')=?").bind(room,post).first('n'),1);
   console.log('console attachment deletion and audit entry passed');
  }else{
   await local.click({button:'right'});
   await sender.getByLabel('メッセージの操作').getByRole('button',{name:'添付ファイルを削除',exact:true}).click();
   await sender.getByRole('dialog',{name:'添付ファイルを削除しますか？'}).getByRole('button',{name:'削除する'}).click();
  }
  await local.waitFor({state:'detached'});
  await remote.waitFor({state:'detached'});
  assert.equal(await recipient.getByText('送信を取り消せませんでした。',{exact:true}).count(),0);
  let gone=false;
  for(let retry=0;retry<20;retry++){
   const parts=await liveTest.db.prepare('SELECT count(*) n FROM channel_parts WHERE post=?').bind(post).first('n');
   if(!parts&&(await Promise.all(saved.map(x=>liveTest.media.get(x.tag)))).every(x=>x===null)){gone=true;break;}
   await new Promise(resolve=>setTimeout(resolve,100));
  }
  assert.ok(gone,'attachment rows and KV objects were removed');
  console.log('attachment disappears on both peers and is removed from D1 and KV');
 }
 recipient.off('request',measure);
 console.log('media transport: original checksums, compressed sizes, playback, default quality and fallback notice passed');
}
async function verifyUploadResume(sender,recipient,liveTest){
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {createHash}=await import('node:crypto');
 const dir=mkdtempSync(join(tmpdir(),'covo-upload-resume-'));
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 const beforeChange=process.env.COVO_UPLOAD_BASELINE==='1';
 const size=32*1024**2;
 const audio=Buffer.alloc(size);
 audio.write('RIFF');audio.writeUInt32LE(size-8,4);audio.write('WAVEfmt ',8);
 audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);
 audio.writeUInt32LE(48000,24);audio.writeUInt32LE(96000,28);
 audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);audio.write('data',36);audio.writeUInt32LE(size-44,40);
 videoSample??=await makeVideoSample(sender);
 const video=Buffer.alloc(size);
 videoSample.copy(video);
 // An EBML Void element pads the test video without changing its contents.
 video[videoSample.length]=0xec;
 video.writeUInt32BE(0x10000000+size-videoSample.length-5,videoSample.length+1);
 const endpoint='http://127.0.0.1:8795/direct';
 const send=sender.locator('.covo-send');
 try{
  for(const {name,file,cut,commit} of [
   {name:'video-resume.webm',file:video,cut:0,commit:true},
   {name:'audio-resume.wav',file:audio,cut:1,commit:true},
   {name:'audio-unfinished.wav',file:audio,cut:1,commit:false}
  ]){
   const path=join(dir,name);
   writeFileSync(path,file);
   const transfers=[];
   const budget=()=>liveTest.db.prepare("SELECT used FROM media_usage WHERE op='put'").first('used');
   const used=await budget()??0;
   let interrupted=false;
   let post;
   const intercept=async route=>{
    const request=route.request();
    if(request.method()!=='POST')return route.fallback();
    const envelope=request.headers()['x-file'];
    const fields=envelope?JSON.parse(envelope):request.postDataJSON();
    if(fields?.op!=='file'||!['put','status'].includes(fields.cmd))return route.fallback();
    post=fields.id;
    transfers.push({cmd:fields.cmd,part:fields.part,bytes:request.postDataBuffer().length});
    if(!interrupted&&fields.cmd==='put'&&fields.part===cut){
     if(commit){
      const response=await route.fetch();
      assert.equal(response.status(),200);
     }
     interrupted=true;
     return route.abort('connectionreset');
    }
    return route.continue();
   };
   await sender.route(endpoint,intercept);
   try{
    await sender.locator('input[type=file][multiple]').last().setInputFiles(path);
    await sender.getByRole('button',{name:'添付の画質'}).click();
    await sender.getByRole('button',{name:'オリジナル',exact:true}).click();
    await send.click();
    await sender.getByRole('button',{name:'添付の画質'}).waitFor({state:'hidden',timeout:30000});
    await send.waitFor({state:'visible'});
    assert.ok(interrupted,'Expected a file transport interruption');
    const firstAttempt=transfers.length;
    const start=performance.now();
    const finalCommand=commit&&cut===1&&!beforeChange?'status':'put';
    const completed=sender.waitForResponse(response=>{
     const request=response.request();
     if(response.url()!==endpoint||request.method()!=='POST')return false;
     const envelope=request.headers()['x-file'];
     const fields=envelope?JSON.parse(envelope):request.postDataJSON();
     return fields?.op==='file'&&fields.id===post&&fields.part===1&&fields.cmd===finalCommand;
    },{timeout:30000});
    await send.click();
    assert.ok((await completed).ok());
    await sender.getByText(/^ファイルを送信中/).waitFor({state:'hidden'});
    // The last original response can precede a separate poster upload.
    // Wait until the sender replaces the pending row with this exact card.
    await sender.getByRole('log').locator('[data-id="'+post+'"] .cf-file').waitFor({state:'attached'});
    const retry=transfers.slice(firstAttempt).filter(x=>x.part>=0);
    const posters=transfers.filter(x=>x.part===-1);
    assert.equal(posters.length,Number(name.endsWith('.webm')));
    for(const part of posters)assert.ok(part.cmd==='put'&&part.bytes<=32768+16);
    const expected=beforeChange?['put']:['status'];
    if(cut===0||!commit&&!beforeChange)expected.push('put');
    assert.deepEqual(retry.map(x=>x.cmd),expected,name);
    assert.equal(retry.filter(x=>x.cmd==='put'&&x.part===cut).length,Number(!commit||beforeChange),name);
    const recoveredMs=Math.round(performance.now()-start);
    assert.equal((await budget())-used,2+posters.length);
    const stored=await liveTest.db.prepare("SELECT count(*) n FROM channel_parts WHERE post=? AND ready=1").bind(post).first('n');
    assert.equal(stored,2+posters.length);
    console.log('attachment resume',JSON.stringify({name,commit,requests:transfers.length,retryRequests:retry.length,
     binaryBytes:transfers.filter(x=>x.cmd==='put').reduce((n,x)=>n+x.bytes,0),
     retryBytes:retry.reduce((n,x)=>n+x.bytes,0),recoveredMs,kvPuts:2+posters.length,posterBytes:posters[0]?.bytes??0}));
    const preview=recipient.getByRole('log').getByRole('button',{name:'プレビュー '+name,exact:true});
    await preview.scrollIntoViewIfNeeded();
    await preview.click();
    const player=recipient.locator('.cf-file').filter({hasText:name}).locator(name.endsWith('.wav')?'audio[src]':'video[src]');
    await player.waitFor({state:'attached'});
    await recipient.locator('.cf-file').filter({hasText:name}).locator('.cf-tools').waitFor();
    const actual=await player.evaluate(async el=>{
     const bytes=await (await fetch(el.src)).arrayBuffer();
     return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
    });
    assert.equal(actual,hash(file));
   }finally{await sender.unroute(endpoint,intercept)}
  }
 }finally{rmSync(dir,{recursive:true,force:true})}
}
async function makeVideoSample(page){
 const encoded=await page.evaluate(async()=>{
  const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext('2d'),stream=canvas.captureStream(30);
  const audio=new AudioContext(),destination=audio.createMediaStreamDestination();
  const tone=audio.createOscillator(),volume=audio.createGain();
  volume.gain.value=.02;tone.frequency.value=440;tone.connect(volume).connect(destination);
  await audio.resume();tone.start();stream.addTrack(destination.stream.getAudioTracks()[0]);
  const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8,opus',videoBitsPerSecond:8_000_000});
  const chunks=[];
  recorder.ondataavailable=event=>chunks.push(event.data);
  const complete=new Promise(resolve=>recorder.onstop=resolve);
  let seed=1;
  const painter=setInterval(()=>{
   const frame=ctx.createImageData(640,360);
   for(let i=0;i<frame.data.length;i+=4){
    seed=(Math.imul(1664525,seed)+1013904223)|0;
    frame.data[i]=seed>>>24;frame.data[i+1]=(seed>>>16)&255;frame.data[i+2]=(seed>>>8)&255;frame.data[i+3]=255;
   }
   ctx.putImageData(frame,0,0);
  },34);
  try{
   recorder.start();await new Promise(resolve=>setTimeout(resolve,1250));recorder.stop();await complete;
   return await new Promise(resolve=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(';base64,')[1]);
    reader.readAsDataURL(new Blob(chunks,{type:recorder.mimeType}));
   });
  }finally{clearInterval(painter);stream.getTracks().forEach(track=>track.stop());tone.stop();await audio.close()}
 });
 return Buffer.from(encoded,'base64');
}
