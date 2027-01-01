import assert from 'node:assert/strict';
export async function exercise({count,liveTest,mail,g,click:press,see:waitText,host,origin,open,password,email,reviewer}){
 const click=(p,v)=>v.endsWith(' と話す')?p.locator('.covo-dm-item .covo-directory-row').filter({hasText:v.slice(1,-4)}).first().click():press(p,v==='サーバー'?'サーバーを追加':v);
 const see=(p,v)=>v==='送信'?p.locator('.covo-send').waitFor():waitText(p,v);
 const menu=async(p,v)=>p.getByRole('log').getByText(v,{exact:true}).first().click({button:'right'});
 const remove=async(p,v,kind)=>{
  await menu(p,v);await click(p,kind);
  await p.getByRole('dialog').getByRole('button',{name:kind==='送信を取り消す'?kind:'削除する',exact:true}).click();
 };
 for(const page of [mail,g])page.on('pageerror',e=>console.log('direct Error',e.message.slice(0,115)));
 let pushes=0;
 for(const p of [mail,g])p.on('websocket',ws=>ws.on('framereceived',({payload})=>{if(String(payload).includes('"box":'))pushes++}));
 const submit=async(p,label,value,button)=>{
  await p.getByLabel(label,{exact:true}).fill(value);await click(p,button);
 };
 const suffix=process.env.COVO_REMOTE==='40L'?crypto.randomUUID().slice(0,7):'';
 const reg=(p,v)=>submit(p,'ユーザーID',v,'このIDで始める');
 await reg(mail,'Sora'+suffix);await mail.locator('.covo-app-shell').waitFor();
 await reg(g,'sora'+suffix);await g.getByText(/このIDは使用中/).waitFor();
 await reg(g,'dev'+suffix);await g.locator('.covo-app-shell').waitFor();
 console.log('direct registered');
 await mail.setViewportSize({width:390,height:844});
 await mail.locator('.covo-mobile-workspace').waitFor();
 await click(mail,'フレンド');
 await click(mail,'フレンドを追加');
 assert.ok(await mail.locator('.covo-app-shell').evaluate(x=>x.scrollWidth<=390&&x.clientHeight>600));
 await mail.setViewportSize({width:1280,height:800});
 await click(g,'フレンド');
 await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
 const settings=mail.getByRole('dialog');
 await settings.getByRole('button',{name:'外観',exact:true}).click();
 await settings.getByText('ライト',{exact:true}).click();
 await mail.locator('.covo-app-shell[data-theme=light]').waitFor();
 await settings.getByText('吹き出し',{exact:true}).click();
 await settings.getByRole('button',{name:'メッセージ',exact:true}).click();
 await settings.getByRole('switch',{name:'Enterで送信'}).click();
 await settings.getByRole('button',{name:'アプリ情報',exact:true}).click();
 await settings.getByText('Twemoji',{exact:true}).waitFor();
 await settings.getByRole('button',{name:'アクセシビリティ',exact:true}).click();
 await settings.getByRole('switch',{name:'モーションを減らす'}).click();
 await click(mail,'設定を閉じる');
 await mail.locator('.covo-app-shell[data-reduce-motion=true]').waitFor();
 console.log('direct settings appearance accessibility passed');
 await g.getByRole('button',{name:/保留中/}).click();
 const ask=async()=>{
  await mail.getByPlaceholder(/ユーザーIDを入力/).fill('@Dev'+suffix);
  await click(mail,'フレンド申請を送信');
  await g.getByLabel('sora'+suffix+' を承認').waitFor();
 };
 await ask();
 assert.equal(await mail.locator('.covo-dm-item').count(),0);
 await click(g,'sora'+suffix+' を拒否');
 await g.getByLabel('sora'+suffix+' を承認').waitFor({state:'hidden'});
 await ask();await click(g,'sora'+suffix+' を承認');await see(g,'送信');
 await click(mail,'@dev'+suffix+' と話す');await see(mail,'送信');
 await mail.locator('.covo-app-shell[data-bubbles] .covo-send').waitFor();
 await mail.locator('textarea[enterkeyhint=enter]').waitFor();
 console.log('direct accepted');
 if(liveTest){
  for(const p of [mail,g]){await click(p,'フレンドに戻る');await click(p,'サーバー')}
  await mail.setViewportSize({width:1280,height:800});
  await g.setViewportSize({width:320,height:760});
  const before=count();
  await submit(mail,'サーバー名','放課後の部屋','作成する');
  const invite=async()=>{
   const picker=mail.locator('details[data-invite]');await picker.waitFor();
   if(!await picker.evaluate(el=>el.open))await mail.getByText('フレンドを招待',{exact:true}).click();await click(mail,'招待する');
   await see(g,'参加する');
  };
  const post=(p,body)=>submit(p,'一般のメッセージ',body,'送信');
  await mail.locator('.covo-wide-navigation').getByText('一般',{exact:true}).first().click();
  await post(mail,'参加前の本文');await see(mail,'参加前の本文');
  await click(mail,'メンバー管理');
  await invite();await click(g,'見送る');
  await g.getByText('参加する',{exact:true}).waitFor({state:'hidden'});
  await invite();await click(g,'参加する');await see(g,'メンバー　·　2 / 30人');
  for(const p of [mail,g]){await click(p,'# 一般');await see(p,'送信')}
  assert.equal(await g.getByText('参加前の本文',{exact:false}).count(),0);
  for(let t=0;t<50;t++){
   if((await liveTest.db.prepare('SELECT count(*) n FROM channel_packages WHERE epoch IS NULL').first()).n>=4)break;
   await mail.waitForTimeout(100);
  }
  const first=count(),started=Date.now();
  await post(mail,'サーバーテストA');await g.getByRole('log').getByText('サーバーテストA',{exact:false}).waitFor();
  await post(g,'サーバーテストB');await mail.getByRole('log').getByText('サーバーテストB',{exact:false}).waitFor();
  console.log('direct channel round trip POST',count()-first,'ms',Date.now()-started,'push',pushes);
  assert.ok(pushes>=2);
  await mail.getByRole('log').getByText('サーバーテストB',{exact:true}).scrollIntoViewIfNeeded();
  const deadline=Date.now()+8500;
  while(!(await liveTest.db.prepare('SELECT 1 FROM channel_seen WHERE seq=3').first())){
   if(Date.now()>deadline)throw Error('visible receipt timeout');
   await mail.waitForTimeout(200);
  }
  await g.getByRole('log').getByText('既読 1',{exact:true}).first().waitFor();
  assert.ok(await liveTest.db.prepare('SELECT 1 FROM channel_relay').first());
  console.log('direct normal UI MLS and quiet receipt passed');
  const encrypted=(await liveTest.db.prepare("SELECT * FROM channel_posts").all()).results;
  await mail.getByText('サーバーテストB',{exact:true}).click({button:'right'});
  await click(mail,'❤️ でリアクション');
  await g.locator('.covo-reaction-chip').waitFor();
  await mail.locator('.covo-reaction-chip').click();
  await g.locator('.covo-reaction-chip').waitFor({state:'hidden'});
  await menu(mail,'サーバーテストB');await click(mail,'ピン留め');
  await g.getByRole('log').getByLabel('ピン留め済み').waitFor();
  await click(mail,'ピン留め一覧');await mail.locator('section').getByText(/サーバーテストB/).first().waitFor();
  await click(mail,'ピン留め一覧');
  const touch=mail.getByRole('log').getByText('サーバーテストB',{exact:true});
  await touch.scrollIntoViewIfNeeded();
  await touch.evaluate(el=>{const r=el.getBoundingClientRect();el.dispatchEvent(new PointerEvent('pointerdown',{pointerId:8,isPrimary:true,pointerType:'touch',bubbles:true,composed:true,clientX:r.x+5,clientY:r.y+5}))});
  await mail.locator('.covo-secure-actions').getByText('返信',{exact:true}).waitFor({timeout:2500});
  console.log('direct long press opened');await click(mail,'返信');await post(mail,'返信テスト');
  await g.getByRole('log').getByText(/dev.*サーバーテストB/).waitFor();
  await remove(g,'サーバーテストB','メッセージを削除');
  for(const p of [mail,g])await p.getByText('サーバーテストB',{exact:true}).waitFor({state:'hidden'});
  await mail.getByRole('log').getByText(/返信元のメッセージは削除/).waitFor();
  const gone=await liveTest.db.prepare("SELECT body,boxes,sig,pinned FROM channel_posts WHERE seq=3").first();
  assert.deepEqual(gone,{body:'',boxes:'{}',sig:'',pinned:0});
  await g.reload();
  await g.locator('.covo-mobile-workspace').getByRole('button',{name:'放課後の部屋',exact:true}).click();
  await g.locator('.covo-mobile-workspace').getByText('一般',{exact:true}).first().click();
  await see(g,'サーバーテストA');
  assert.equal(await g.getByText('サーバーテストB',{exact:true}).count(),0);
  await g.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await post(mail,'切断中の投稿');await see(mail,'切断中の投稿');
  await g.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
  await see(g,'切断中の投稿');
  assert.equal(await g.getByText('切断中の投稿',{exact:true}).count(),1);
  assert.equal(await g.getByText('サーバーテストB',{exact:true}).count(),0);
  console.log('direct pin and withdrawal passed');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a5sAAAAASUVORK5CYII=','base64');
  await mail.locator('input[type=file]').setInputFiles({name:'tiny.png',mimeType:'image/png',buffer:png});
  await click(mail,'tiny.png を送信前にプレビュー');
  await mail.locator('.covo-photo-viewer[open]').waitFor();
  await click(mail,'プレビューを閉じる');
  await mail.locator('.covo-photo-viewer[open]').waitFor({state:'detached'});
  await post(mail,'添付への返信');
  await mail.getByRole('log').getByText('添付への返信',{exact:true}).waitFor();
  await g.getByRole('log').getByText('添付への返信',{exact:true}).waitFor();
  await g.locator('.covo-inline-image').scrollIntoViewIfNeeded();
  await g.locator('.covo-inline-image img').evaluate(img=>img.decode());
  await g.locator('.covo-inline-image').click();
  await g.locator('.covo-photo-viewer[open]').waitFor();
  await click(g,'プレビューを閉じる');
  assert.equal((await liveTest.media.list()).keys.length,1);
  await remove(mail,'tiny.png','添付ファイルを削除');
  await g.getByRole('log').locator('.covo-inline-image img').waitFor({state:'detached'});
  assert.equal((await liveTest.media.list()).keys.length,0);
  console.log('direct channel file preview and removal passed');
  assert.equal(encrypted.length,3);assert.doesNotMatch(JSON.stringify(encrypted),/サーバーテスト|参加前の本文/);
  await click(mail,'メンバー管理');
  const manage=async v=>{await mail.getByText('管理',{exact:true}).click();await click(mail,v)};
  await manage('閲覧のみに変更');await see(g,'閲覧のみ　·　2 / 30人');
  await see(g,'このチャンネルは閲覧のみです。');
  assert.equal(await g.getByLabel('一般のメッセージ').count(),0);
  await click(g,'メンバー管理');
  assert.equal(await g.getByText('フレンドを招待',{exact:true}).count(),0);
  await g.reload();await click(g,'サーバー');await click(g,'放課後の部屋');await see(g,'閲覧のみ　·　2 / 30人');
  assert.ok(await g.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  g.once('dialog',d=>d.accept());await click(g,'サーバーを退出');await see(g,'作成する');
  await invite();await click(g,'参加する');await see(g,'メンバー　·　2 / 30人');
  await click(g,'# 一般');await see(g,'送信');
  assert.equal(await g.getByRole('log').locator('p').count(),0);
  mail.once('dialog',d=>d.accept());await manage('BANする');await see(g,'作成する');
  assert.equal(await g.getByRole('log').count(),0);
  await click(mail,'# 一般');await post(mail,'BAN中の本文');await see(mail,'BAN中の本文');
  await click(mail,'メンバー管理');
  await click(mail,'BANを解除');await invite();await click(g,'参加する');await see(g,'メンバー　·　2 / 30人');
  assert.ok(await mail.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await g.setViewportSize({width:390,height:800});
  await mail.setViewportSize({width:320,height:800});
  await click(g,'# 一般');await see(g,'送信');
  assert.equal(await g.getByRole('log').locator('p').count(),0);
  await post(g,'再参加後');await see(g,'再参加後');
  await click(mail,'# 一般');await see(mail,'再参加後');
  for(const sticker of [false,true]){
   await click(g,'絵文字とスタンプ');
   const picker=g.locator('.covo-emoji-panel');
   if(sticker)await picker.getByText('スタンプ',{exact:true}).first().click();
   await picker.locator('[data-emoji-choice]').first().click();
   if(sticker)await g.getByRole('button',{name:'選んだスタンプを送信'}).click();
   else {await g.locator('[data-covo-draft-emoji]').first().waitFor();await g.locator('.covo-send').click()}
   await mail.getByRole('log').locator(sticker?'.covo-sticker-art':'.covo-emoji-only').first().waitFor();
  }
  console.log('direct emoji and sticker passed');
  await click(mail,'サーバーの絵文字とスタンプ');
  const editor=mail.getByRole('dialog',{name:'サーバーの絵文字とスタンプ'});
  await editor.getByText('絵文字をアップロード').click();
  await editor.getByText('両方',{exact:true}).click();
  await editor.locator('input[type=file]').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:png});
  await editor.getByRole('button',{name:'切り抜く',exact:true}).click();
  await editor.getByLabel('名前',{exact:true}).fill('wave');
  await editor.getByPlaceholder('例：🎉').fill('🎉');
  await editor.getByRole('button',{name:'追加する',exact:true}).click();
  await editor.getByLabel('waveを編集').waitFor();
  await editor.getByLabel('閉じる',{exact:true}).first().click();
  for(const sticker of [false,true]){
   await click(g,'絵文字とスタンプ');
   const panel=g.locator('.covo-emoji-panel');
   if(sticker)await panel.getByText('スタンプ',{exact:true}).first().click();
   await panel.getByRole('button',{name:'wave',exact:true}).click();
   await g.locator('.covo-send').click();
   await mail.getByRole('log').locator('.covo-expression-image img').nth(Number(sticker)).evaluate(img=>img.decode());
  }
  console.log('direct server artwork roundtrip passed');
  console.log('direct guild UI passed',count()-before);
  for(const p of [mail,g]){await click(p,'フレンドに戻る');await click(p,p===mail?'@dev と話す':'@sora と話す');await see(p,'送信')}
 }
 const send=(p,v)=>submit(p,'メッセージ',v,'送信');
 await send(mail,'そらからの一通目');await see(g,'そらからの一通目');
 await menu(g,'そらからの一通目');await click(g,'返信');
 await send(g,'届いたよ！');await see(mail,'届いたよ！');
 await mail.locator('.covo-secure-reply').getByText(/そらからの一通目/).waitFor();
 await Promise.all([send(mail,'同時送信A'),send(g,'同時送信B')]);
 for(const p of [mail,g]){
  await see(p,'同時送信A');await see(p,'同時送信B');
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 console.log('direct bidirectional');
 await g.reload();await click(g,'@sora'+suffix+' と話す');await see(g,'同時送信A');
 await g.context().setOffline(true);
 await send(mail,'復帰後に確認');await see(mail,'復帰後に確認');
 await g.context().setOffline(false);await see(g,'復帰後に確認');
 assert.equal(await g.getByRole('log').locator('article.covo-message').count(),5);
 const records=liveTest?(await liveTest.db.prepare('SELECT * FROM events').all()).results:await host.audit();
 assert.equal(records.length,5);assert.doesNotMatch(JSON.stringify(records),/届いた|同時送信|復帰後/);
 const second=await mail.context().newPage();
 await second.goto(origin+'/friends');await click(second,'@dev'+suffix+' と話す');
 await see(second,'復帰後に確認');
 await send(mail,'別タブ確認');await see(second,'別タブ確認');await see(g,'別タブ確認');
 await second.close();
 const before=host.metrics(),initial=count();await new Promise(r=>setTimeout(r,2000));
 assert.equal(host.metrics().requests,before.requests);
 if(liveTest){assert.equal(count(),initial);console.log('direct Worker HTTP',initial,'idle',count()-initial)}
 else console.log('direct HTTP',host.metrics(),'idle',host.metrics().requests-before.requests);
 if(liveTest){
  await g.locator('article.covo-message').last().click({button:'right'});await click(g,'❤️ でリアクション');
  await mail.locator('.covo-reaction-chip').waitFor();
  await g.locator('article.covo-message').last().click({button:'right'});await click(g,'👍 でリアクション');
  await mail.getByRole('button',{name:'👍 1件'}).waitFor();
  await mail.getByRole('button',{name:'❤️ 1件'}).waitFor();
  await mail.getByText('既読',{exact:false}).first().waitFor();
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a5sAAAAASUVORK5CYII=','base64');
  let sentParts=0;
  const cut=route=>route.request().headers()['x-file']&&++sentParts===2?route.abort():route.continue();
  await mail.route('**/direct',cut);
  await mail.locator('input[type=file]').setInputFiles([1,2].map(i=>({name:'dm'+i+'.png',mimeType:'image/png',buffer:png})));
  await click(mail,'送信');
  await g.getByText('dm2.png',{exact:true}).waitFor();
  await mail.getByText(/添付の送信を中断/).waitFor();
  console.log('direct parts before reload',sentParts);
  assert.equal(sentParts,2);
  await mail.getByText(/添付の送信を中断/).waitFor({timeout:3000});
  await mail.reload();await click(mail,'@dev'+suffix+' と話す');
  await mail.getByText(/送信途中の添付があります/).waitFor();
  await click(mail,'送信');

  await mail.getByText(/送信途中の添付があります/).waitFor({state:'hidden'});
  assert.equal(sentParts,3);await mail.unroute('**/direct',cut);
  assert.equal(await g.locator('.covo-attachment-album .covo-inline-image').count(),2);
  assert.equal(await g.getByText('dm2.png',{exact:true}).count(),1);
  if(!await g.locator('.covo-inline-image img').count())await g.locator('.covo-inline-image').first().click();
  await g.locator('.covo-inline-image').first().scrollIntoViewIfNeeded();
  await g.getByRole('log').locator('.covo-inline-image img').first().evaluate(img=>img.decode());
  for(const name of ['dm2.png','dm1.png']){
   await remove(mail,name,'添付ファイルを削除');
   await g.getByText(name,{exact:true}).waitFor({state:'hidden'});
  }
  await g.getByRole('log').locator('.covo-inline-image img').waitFor({state:'detached'});
  console.log('direct hearts receipts, two files and removal passed');
 }
 const denied=await mail.evaluate(()=>fetch('/direct',{method:'POST',body:'{}'}).then(r=>r.status));
 assert.equal(denied,403);
 await mail.setViewportSize({width:1280,height:800});
 await mail.getByRole('button',{name:'履歴のバックアップ',exact:true}).click();
 await click(mail,'保存して復元コードを表示');
 const recovery=await mail.getByLabel('この会話の復元コード').inputValue();
 assert.equal(recovery.length,43);
 let phone=await open(375);await password(phone,email,false);
 if(liveTest){
  await mail.goto('about:blank');await g.goto('about:blank');
  await mail.context().setOffline(true);await g.context().setOffline(true);
  await click(phone,'手元にないのでCovo運営に頼む');await see(phone,'番号を確認してください');
  await click(reviewer,'端末の申請を確認');await see(reviewer,'端末を追加しますか？');
  assert.equal(await reviewer.locator('output').innerText(),await phone.locator('output').innerText());
  await click(reviewer,'許可する');await click(reviewer,'戻る');
 }else{
 await click(phone,'普段の端末に申請する');await see(phone,'番号を確認してください');
 await click(mail,'端末の操作を開く');await click(mail,'端末の申請を確認');await see(mail,'端末を追加しますか？');
 assert.equal(await mail.locator('output').innerText(),await phone.locator('output').innerText());
 await click(mail,'許可する');await click(mail,'@dev'+suffix+' と話す');await see(mail,'別タブ確認');
 }
 if(liveTest){
  await click(phone,'サーバー');await click(phone,'放課後の部屋');await click(phone,'# 一般');await see(phone,'送信');
  assert.equal(await phone.getByRole('log').locator('p').count(),0);
  await submit(phone,'一般のメッセージ','追加した端末から','送信');await see(phone,'追加した端末から');
  await click(phone,'フレンドに戻る');
 }
 await click(phone,'@dev'+suffix+' と話す');
 if(liveTest){
  await phone.getByText('復元コードで履歴を開く',{exact:true}).click();
  await submit(phone,'復元コード','A'.repeat(43),'履歴を復元');await see(phone,'この会話の復元コードを確認してください。');
  await submit(phone,'復元コード',recovery,'履歴を復元');
  await see(phone,'@dev の履歴');
  assert.equal(await phone.getByRole('log').locator('p').count(),6);
  assert.equal(await phone.getByRole('button',{name:'送信',exact:true}).count(),0);
  const cdp=await phone.context().newCDPSession(phone);
  await Promise.race([cdp.send('Page.crash').catch(()=>{}),new Promise(r=>setTimeout(r,900))]);
  const fresh=await phone.context().newPage();await phone.close();phone=fresh;
  await phone.goto(origin+'/friends');await click(phone,'@dev'+suffix+' と話す');await see(phone,'@dev の履歴');
  assert.equal(await phone.getByRole('log').locator('p').count(),6);
  console.log('direct both primaries offline, recovery and renderer crash passed');
  await mail.context().setOffline(false);await g.context().setOffline(false);
  await g.goto(origin+'/friends');await click(g,'@sora'+suffix+' と話す');
 }
 await see(phone,'送信');
 await see(phone,'別タブ確認');
 if(liveTest){
  await mail.goto(origin+'/friends');await click(mail,'@dev'+suffix+' と話す');await see(mail,'別タブ確認');
 }
 const retract=async(p,v)=>{await remove(p,v,'送信を取り消す');await p.getByText(v,{exact:true}).waitFor({state:'hidden'})};
 await retract(phone,'別タブ確認');
 for(const p of [mail,g])await p.getByText('別タブ確認',{exact:true}).waitFor({state:'hidden'});
 console.log('direct linked and retracted');
 const started=Date.now();
 await Promise.all([send(mail,'PCから'),send(phone,'スマホから')]);
 for(const p of [mail,phone,g]){await see(p,'PCから');await see(p,'スマホから')}
 await send(g,'両方へ');await see(phone,'両方へ');await see(mail,'両方へ');
 console.log('direct simultaneous and reply ms',Date.now()-started);
 const beforeRestart=host.metrics();
 if(!liveTest)await host.restart();
 for(const p of [mail,phone,g]){await p.reload();await click(p,p===g?'@sora'+suffix+' と話す':'@dev'+suffix+' と話す');await see(p,'両方へ')}
 assert.equal(await mail.getByText('別タブ確認',{exact:true}).count(),0);
 console.log('direct restart',host.metrics().reads-beforeRestart.reads,host.metrics().writes-beforeRestart.writes);
 await mail.context().setOffline(true);await mail.goto('about:blank');
 if(liveTest){
  await click(phone,'フレンドに戻る');await click(phone,'サーバー');await click(phone,'放課後の部屋');await click(phone,'# 一般');await see(phone,'追加した端末から');
 }
 let replacement=await open(390);await password(replacement,email,false);
 await replacement.locator('[data-replace-device-slot="1"]').click();await replacement.getByRole('button',{name:'交換をCovo運営に頼む'}).click();await see(replacement,'入れ替えの確認中です');
 await click(reviewer,'端末の申請を確認');await see(reviewer,'端末を交換しますか？');
 assert.equal(await reviewer.locator('output').innerText(),await replacement.locator('output').innerText());
 await click(reviewer,'許可する');
 await see(phone,'この端末の利用は終了しました');
 assert.equal(await phone.getByRole('log').count(),0);
 if(liveTest){
  await click(replacement,'サーバー');await click(replacement,'放課後の部屋');await click(replacement,'# 一般');await see(replacement,'送信');
  assert.equal(await replacement.getByRole('log').locator('p').count(),0);
  await submit(replacement,'一般のメッセージ','交換済み端末から','送信');await see(replacement,'交換済み端末から');
  assert.equal(await phone.getByRole('log').count(),0);
  await click(replacement,'フレンドに戻る');
  console.log('direct channel mobile exchange passed');
  let committed;
  const confirmed=new Promise(resolve=>committed=resolve);
  await replacement.route('**/direct',async r=>{
   if(r.request().method()!=='POST'||r.request().postDataJSON().op!=='join')return r.fallback();
   const res=await r.fetch();
   if(res.ok()&&(await res.json()).event){committed();return}
   await r.fulfill({response:res});
  });
  await click(replacement,'@dev'+suffix+' と話す');
  await Promise.race([confirmed,new Promise((_,reject)=>{setTimeout(()=>reject(Error('grant missing')),10000).unref()})]);
  const cdp=await replacement.context().newCDPSession(replacement);
  await Promise.race([cdp.send('Page.crash').catch(()=>{}),new Promise(r=>setTimeout(r,900))]);
  const fresh=await replacement.context().newPage();await replacement.close();replacement=fresh;
  await replacement.goto(origin+'/friends');
  console.log('direct lost grant after commit, renderer restarted');
 }
 await click(replacement,'@dev'+suffix+' と話す');await see(replacement,'送信');
 assert.equal(await replacement.getByRole('log').locator('article.covo-message').count(),8);
 if(!liveTest)await host.checkRevoked();
 await see(replacement,'そらからの一通目');await see(replacement,'両方へ');
 assert.equal(await replacement.getByText('別タブ確認',{exact:true}).count(),0);
 await send(replacement,'交換後');
 await see(g,'交換後');
 await send(g,'新端末へ');await see(replacement,'新端末へ');
 await mail.context().setOffline(false);await mail.goto(origin+'/friends');await click(mail,'@dev'+suffix+' と話す');await see(mail,'新端末へ');await see(mail,'交換後');
 await retract(g,'届いたよ！');await replacement.getByText('届いたよ！',{exact:true}).waitFor({state:'hidden'});
 await replacement.reload();await click(replacement,'@dev'+suffix+' と話す');await see(replacement,'新端末へ');
 assert.equal(await replacement.getByText('届いたよ！',{exact:true}).count(),0);
 console.log('direct offline primary, encrypted history, retraction after restore passed');
assert.equal(await phone.getByRole('log').count(),0);
 await phone.reload();await see(phone,'端末を交換しますか？');
 console.log('direct replacement and revoked passed',liveTest?count():JSON.stringify(host.metrics()));
 if(liveTest){
  const backup=(await liveTest.db.prepare('SELECT * FROM dm_archive').all()).results;
  assert.doesNotMatch(JSON.stringify(backup),/そらから|別タブ確認/);
  assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM dm_archive b JOIN events e ON b.room=e.room AND b.seq=e.seq WHERE e.wire=''").first()).n,0);
  console.log('direct archive',backup.length,backup.reduce((n,b)=>n+b.data.length,0));
  assert.equal((await liveTest.db.prepare('SELECT count(*) n FROM dm_transfer').first()).n,0);
  assert.equal((await liveTest.db.prepare("SELECT count(*) n FROM events WHERE kind='post' AND wire<>''").first()).n,9);
 }
 if(liveTest)await liveTest.db.prepare('INSERT INTO blocks SELECT recipient,sender FROM friends').run();
 else await host.block();
 await send(mail,'ブロック後');
 await see(mail,'再接続');
 assert.equal(await mail.getByRole('log').count(),0);
 assert.equal(liveTest?(await liveTest.db.prepare('SELECT count(*) n FROM events').first()).n:(await host.audit()).length,liveTest?17:13);
 await click(mail,'端末の操作を開く');await click(mail,'ログアウト');await see(mail,'ログイン');
 assert.equal(await mail.getByRole('log').count(),0);
 console.log('direct passed');
}
