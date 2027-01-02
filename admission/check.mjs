import {paths,prepare} from './assets.mjs';
prepare(false);
import {style} from './auth-style.mjs';
await style();
import {friendsHost} from '../chat-lab/friends-host.mjs';
const interactive=process.env.COVO_TRY==='1';
const direct=interactive||process.env.COVO_DIRECT==='1';
let friends,liveTest,liveRequests=0;
const liveRoute=process.env.COVO_LIVE_CHECK==='yes'&&direct;
import {labHost} from '../chat-lab/admitted-test.mjs';
import {verifySetup} from './verify-setup.mjs';
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {chromium,devices,webkit} from 'playwright';
import assert from 'node:assert/strict';
import {initializeTestEnvironment,assertFails} from '@firebase/rules-unit-testing';
import {deleteDoc,getDoc,getDocs,doc,setDoc,updateDoc,collection,query,limit} from 'firebase/firestore';
const projectId='demo-covo-40b';
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9097');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8793');
const base='http://127.0.0.1:9097';
async function api(path,body){
 const r=await fetch(base+path,{headers:{...(path.includes('?key=')?{}:{Authorization:'Bearer owner'}),'Content-Type':'application/json'},
 ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
 const data=await r.json();assert.ok(r.ok,data.error?.message);return data;
}
const admin='/identitytoolkit.googleapis.com/v1/projects/'+projectId+'/accounts:';
async function account(email){
 return (await api(admin+'lookup',{email:[email]})).users[0].localId;
}
const env=await initializeTestEnvironment({projectId});
const full=process.env.COVO_FULL==='1';
if(full)assert.ok(direct&&(!interactive||liveRoute)&&!process.env.COVO_REMOTE);
const shell=full?await import('../full-app/build.mjs'):null;
const opts=shell?.options(true,true);
const css=full?shell.shadowStyles(await shell.styles())+
 ':host{display:block;text-align:left;color:var(--dc-text-primary)} ::slotted(p:empty){display:none}':'';
const bundle=async pin=>(await build({jsx:'automatic',stdin:{contents:`import './start';import {getAuth,GoogleAuthProvider,signInWithCredential,signInWithEmailAndPassword} from 'firebase/auth';globalThis.mockPassword=(email,password)=>signInWithEmailAndPassword(getAuth(),email,password);globalThis.mockGoogle=async email=>{await signInWithCredential(getAuth(),GoogleAuthProvider.credential(JSON.stringify({sub:email,email,email_verified:true})))}`,resolveDir:process.cwd()},write:false,format:'esm',bundle:true,minify:true,
 plugins:[...(opts?.plugins??[]),...(liveRoute?[(await import('../chat-lab/checks/live-check.mjs')).plugin]:direct?[]:[{
  name:'admission-local-worker',setup(b){
   b.onLoad({filter:/start\.ts$/},({path})=>({contents:readFileSync(path,'utf8').replaceAll('https://covo-next-chat.astro-fray-server.workers.dev/direct','http://127.0.0.1:8795/direct'),loader:'ts',resolveDir:process.cwd()}));
  }
 }])],
 define:{...opts?.define,LOCAL:'true',TRUSTED_PIN:JSON.stringify(pin)}})).outputFiles[0].contents;
let js=await bundle('');
let splitAssets;
const protectedTest=process.env.COVO_PROTECTED_TEST==='1';
if(protectedTest)assert.ok(full&&liveRoute);
const setup=(await build({jsx:'automatic',entryPoints:['setup.ts'],format:'esm',bundle:true,write:false,define:{LOCAL:'true'}})).outputFiles[0].contents;
const files={'/covo-splash-mark.png':['image/png','../site/covo-splash-mark.png'],'/account.css':['text/css','../site/account.css'],'/setup.html':['text/html; charset=utf-8','../site/setup.html'],'/':['text/html; charset=utf-8','index.html'],'/welcome.css':['text/css','../site/welcome.css'],'/covo.png':['image/png','../site/covo.png']};
for(const name of ['pdf-5.4.624.js','pdf-worker-5.4.624.js'])files['/'+name]=['text/javascript','../node_modules/pdfjs-dist/build/'+(name.includes('worker')?'pdf.worker':'pdf')+'.min.mjs'];
files['/login.css']=['text/css','../site/login.css'];
for(const p of paths)files['/'+p]=[p.endsWith('.svg')?'image/svg+xml':p.endsWith('.png')?'image/png':'application/json','../site/'+p];
const server=createServer((req,res)=>{
 if(direct&&/^\/\?setupBeta=\d+\.\d+\.\d+&approveBeta=[0-9a-f]{64}$/.test(req.url))req.url='/friends';
 if(direct&&/^\/\?accountSlot=[012](?:&notice=\d+)?$/.test(req.url))req.url='/';
 if(direct&&/^\/\?invite=[a-zA-Z0-9_-]{4,32}(?:&accountSlot=[012])?$/.test(req.url))req.url='/';
 if(direct&&/^\/(?:admission\.html)?\?view=(?:chat|manage)(?:&session=personal)?(?:&accountSlot=[012])?$/.test(req.url))req.url='/friends';
 if(direct&&/^\/(?:friends)?\?pairWindows=1&pairChannel=(?:stable|beta)(?:&accountSlot=[012])?$/.test(req.url))req.url='/friends';
 if(full&&req.url==='/shell.css')return res.writeHead(200,{'Content-Type':'text/css'}).end(css);
 if(req.url==='/direct'&&liveRoute)return res.writeHead(403).end();
 if(req.url==='/direct'&&friends)return void friends.handle(req,res);
 if(direct&&(req.url==='/friends'||req.url==='/')){
  const html=readFileSync('index.html','utf8').replace(/<a href="https:\/\/covo-talk.pages.dev[^]*?<\/a>/,'<small>新環境のテスト用です。架空のアカウントを使ってください。</small>');
  return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}).end(html);
 }
 if(req.url==='/friends')req.url='/';
 if(req.url==='/setup.js')return res.writeHead(200,{'Content-Type':'application/javascript'}).end(setup);
 if(req.url==='/start.js')return res.writeHead(200,{'Content-Type':'application/javascript'}).end(js);
 if(splitAssets&&/^\/app-[A-Z0-9]{8}\.js$/.test(req.url)&&Object.hasOwn(splitAssets,req.url.slice(1)))
  return res.writeHead(200,{'Content-Type':'application/javascript'}).end(splitAssets[req.url.slice(1)]);
 const file=files[req.url];if(!file)return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':file[0]}).end(readFileSync(file[1]));
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const origin='http://127.0.0.1:'+server.address().port;
const host=direct?friends=await friendsHost(origin,()=>activePin):await labHost(env,origin);
let activePin;
const smoke=interactive&&full&&process.env.COVO_DEV_SMOKE==='1';
const browser=await chromium.launch({headless:!interactive||smoke});
const ipadStartup=process.env.COVO_IPAD_APPROVAL==='1';
const ipad=ipadStartup||process.env.COVO_PAIR_WEBKIT==='1'?await webkit.launch():null;
const bad=[],pages=[];
let firestoreRequests=0;
async function open(width=390,tablet=false){
 const page=await (await (tablet?ipad:browser).newContext(tablet?devices['iPad (gen 7)']:{viewport:{width,height:800}})).newPage();
 pages.push(page);if(!direct)await host.attach(page,()=>activePin);
 page.setDefaultTimeout(16000);
 await page.context().route('**/*',r=>{
  const url=new URL(r.request().url());
  if(url.protocol==='blob:'&&url.origin===origin)return r.continue();
  if(liveRoute&&url.port==='8795'&&r.request().method()==='POST')liveRequests++;
  if(liveTest?.previous&&width===390&&url.hostname==='127.0.0.1'&&url.port==='8795'&&r.request().method()==='POST'&&r.request().postData()==='{"op":"app"}'){
   void (async()=>{
    const response=await r.fetch({maxRedirects:0});
    if(response.status()!==200)return r.fulfill({response});
    console.log('authenticated earlier chat module served');
    return r.fulfill({response,body:liveTest.previous});
   })().catch(()=>r.abort());
   return;
  }
  if(url.port==='8793')firestoreRequests++;
  if(url.hostname==='127.0.0.1'||(url.origin==='https://apis.google.com'&&r.request().resourceType()==='script'))return r.continue();
  console.log("browser blocked",url.hostname);bad.push(url.hostname);return r.abort();
 });
 page.on('pageerror',e=>console.log('browser',e.name,e.message.slice(0,90)));
 page.on('console',m=>{if(m.text().match(/^(verification|direct)/))console.log(m.text())});
 await page.goto(origin+(direct?"/friends":""));return page;
}
const click=async(p,name)=>{
 if(name==='手元にないのでCovo運営に頼む' || name==='バックアップから再開'){
  const alternative=p.getByRole('button',{name:'元の端末が使えない',exact:true});
  await alternative.or(p.getByRole('button',{name,exact:true})).first().waitFor();
  if(await alternative.isVisible()){
   await alternative.click();
   if(name==='手元にないのでCovo運営に頼む')name='Covo運営に申請する';
  }
 }
 if(['端末の申請を確認','管理者用コードを作成','管理者用コードを再発行'].includes(name)){
  const tools=p.locator('details.admission-tools');
  if(name!=='端末の申請を確認')await tools.waitFor();
  if(await tools.count()&&(await tools.getAttribute('open'))===null)await tools.locator('summary').click();
 }
 return p.getByRole('button',{name,exact:true}).first().click();
};
const see=(p,text)=>p.getByText(text,{exact:true}).first().waitFor();
async function google(p,email){
 await see(p,'ログイン');
 await p.evaluate(email=>window.mockGoogle(email),email);
 await p.reload();
 await see(p,'利用を申請しますか？');
}
async function password(p,email,create=true){
 if(create){await click(p,'アカウントを作成する');await p.fill('#covo-auth-name','Sora');await p.fill('#covo-auth-handle','sora')}
 await p.fill('input[type=email]',email);await p.fill('input[type=password]','Only-for-local-test-352');
 await click(p,create?'登録を進める':'ログイン');
}
walkthrough: try{
 const reviewer=await open(1280);
 await google(reviewer,'reviewer@example.com');
 const localId=await account('reviewer@example.com');
 await api(admin+'update',{localId,customAttributes:JSON.stringify({covoReviewer:true})});
 await env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),'reviewers/'+localId),{active:true,registrationSigner:true,deleteMessages:true,readReports:true,manageReports:true,manageOperations:true,inspectRecovery:true,listServers:true,manageServers:true,manageRoles:true,manageChannels:true,manageMembers:true,suspendServers:true,deleteServers:true,manageGrants:true,readAudit:true,manageAccounts:true,readStorage:true,openStorage:true,deleteStorage:true,readDiagnostics:true,manageDiagnostics:true,exportDiagnostics:true}));
 await click(reviewer,'ログアウト');
 await reviewer.evaluate(()=>window.mockGoogle('reviewer@example.com'));
 await reviewer.reload();
 await click(reviewer,'このブラウザーで署名鍵を準備');
 const pin=await reviewer.locator('code').innerText();
 assert.equal(pin.length,122);activePin=pin;
 const liveRouteTools=(liveRoute||!direct)?await import('../chat-lab/checks/live-check.mjs'):null;
 let protectedUi;
 if(protectedTest){
  const {releaseCandidate}=await import('../full-app/candidate.mjs');
  const {files,workspace,operator}=await releaseCandidate(pin,liveRouteTools.plugin);
  splitAssets=files;
  js=files['start.js'];
  protectedUi={workspace,operator};
 }else js=await bundle(pin);
 if(liveRouteTools)liveTest=await liveRouteTools.testLive(origin,pin,protectedUi);
 await reviewer.goto(origin+'/setup.html');
 const signingPopup=reviewer.waitForEvent('popup');
 const download=reviewer.waitForEvent('download');
 await click(reviewer,'Googleで本人確認');
 const dialog=await signingPopup;
 dialog.setDefaultTimeout(7000);
 await dialog.getByText('reviewer@example.com').first().click();
 const proof=JSON.parse(readFileSync(await (await download).path(),'utf8'));
 const code=await reviewer.locator('#check').innerText();
 const scope=JSON.stringify([origin,projectId+'-(default)']);
 assert.equal(await verifySetup(proof,scope,localId,code),pin);
 await assert.rejects(verifySetup(proof,scope,'wrong',code));
 await assert.rejects(verifySetup(proof,scope,localId,'bad'));
 await reviewer.goto(origin+(direct?'/friends':''));
 console.log('40C signer ready');
 if(process.env.COVO_ACCOUNT_SLOTS==='1'){
  const tab=await open(1100);
  const names=['first_account','second_account','third_account'];
  for(const [slot,name] of names.entries()){
   const email=name+'@example.com';
   await password(tab,email);await see(tab,'メールアドレスの確認待ち');
   await click(tab,'確認メールを送る');await see(tab,'確認メールを送信しました。');
   const code=(await api('/emulator/v1/projects/'+projectId+'/oobCodes')).oobCodes.find(x=>x.email===email);
   await api('/identitytoolkit.googleapis.com/v1/accounts:update?key=demo-key',{oobCode:code.oobCode});
   await tab.evaluate(()=>window.dispatchEvent(new Event('focus')));
   await see(tab,'利用を申請しますか？');
   await click(tab,'Covo運営に申請する');await see(tab,'承認を待っています');
   await reviewer.reload();await click(reviewer,'承認');
   await tab.bringToFront();await see(tab,'あなたのIDを決めましょう');
   await tab.getByLabel('ユーザーID',{exact:true}).fill(name);await click(tab,'このIDで始める');
   await tab.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await click(tab,'アカウントを切り替える');
   const chooser=tab.getByRole('dialog',{name:'アカウントを切り替える'});
   await chooser.getByText((slot+1)+' / 3 アカウント').waitFor();
   if(slot<2){
    await chooser.getByRole('button',{name:'アカウントを追加'}).click();
    if(slot===0){
     await password(tab,email,false);
     await tab.waitForURL('**/?accountSlot=0#talk');
     await tab.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
     await click(tab,'アカウントを切り替える');
     await chooser.getByText('1 / 3 アカウント').waitFor();
     await chooser.getByRole('button',{name:'アカウントを追加'}).click();
    }
   }
   else assert.equal(await chooser.getByRole('button',{name:'アカウントを追加'}).count(),0);
  }
  const settings=tab.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true});
  let releaseStartup;
  const holdStartup=new Promise(resolve=>{releaseStartup=resolve});
  let opening;
  const started=new Promise(resolve=>{opening=resolve});
  const intercept=async route=>{
   if(route.request().method()!=='POST'||route.request().postDataJSON()?.op!=='app')return route.fallback();
   opening();await holdStartup;return route.continue();
  };
  await tab.route('http://127.0.0.1:8795/direct',intercept);
  for(const [round,slot] of [0,1,2,0].entries()){
   await tab.getByRole('dialog',{name:'アカウントを切り替える'}).locator('button[data-account-slot="'+slot+'"]').click({noWaitAfter:true});
   if(round===0){
    try{
     await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('No authenticated startup request')),8000))]);
     await tab.getByRole('status',{name:'Covoを開いています'}).waitFor();
     assert.equal(await tab.locator('body > main').isVisible(),false);
    }finally{releaseStartup()}
   }
   await settings.click();
   if(round===0)await tab.unroute('http://127.0.0.1:8795/direct',intercept);
   await click(tab,'アカウントを切り替える');
   const active=tab.getByRole('dialog',{name:'アカウントを切り替える'}).locator('button[data-account-slot="'+slot+'"]');
   assert.ok(await active.isDisabled());assert.match(await active.innerText(),new RegExp(names[slot]+'@example.com'));
   await tab.locator('[data-handle="'+names[slot]+'"] .covo-app-shell').first().waitFor();
   assert.equal(await tab.getByRole('button',{name:'ログイン',exact:true}).count(),0);
  }
  await tab.reload();
  await settings.click();
  await click(tab,'アカウントを切り替える');
  const afterReload=tab.getByRole('dialog',{name:'アカウントを切り替える'});
  await afterReload.getByText('3 / 3 アカウント').waitFor();
  assert.ok(await afterReload.locator('button[data-account-slot="0"]').isDisabled());
  await afterReload.getByRole('button',{name:'切り替えを閉じる'}).click();
  await tab.getByLabel('設定を閉じる',{exact:true}).click();
  const localAccounts=await tab.evaluate(async()=>{
   const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open('covo-device-vault-demo-covo-40b-(default)');
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
   });
   try{
    const vaults=await new Promise((resolve,reject)=>{
     const request=db.transaction('vaults').objectStore('vaults').getAll();
     request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    return vaults.map(v=>({uid:v.uid,device:v.publicKeys.deviceId}));
   }finally{db.close()}
  });
  const accounts=(await Promise.all(names.map(name=>api(admin+'lookup',{email:[name+'@example.com']})))).map(result=>result.users[0].localId);
  const ownVaults=localAccounts.filter(value=>accounts.includes(value.uid));
  assert.equal(new Set(ownVaults.map(value=>value.uid)).size,3);
  assert.equal(new Set(ownVaults.map(value=>value.device)).size,3);
  await tab.getByRole('button',{name:'プロフィールとアカウント',exact:true}).click();
  const dock=tab.locator('.covo-dock-switch');
  await dock.getByRole('button',{name:'アカウントを切り替える'}).click();
  assert.equal(await dock.getByRole('group',{name:'保存済みのアカウント'}).getByRole('button').count(),4);
  await dock.getByRole('button',{name:'アカウントの管理'}).click();
  await dock.getByRole('dialog').getByRole('button',{name:'切り替えを閉じる'}).click();
  await tab.getByRole('button',{name:'プロフィールとアカウント',exact:true}).click();
  await click(tab,'サーバーを追加');
  await tab.locator('input[name=serverName]').fill('チャンネル管理試験');
  await click(tab,'新規作成');
  const title=tab.locator('.covo-server-title');
  await title.filter({hasText:'チャンネル管理試験'}).waitFor();
  for(const name of ['配置前','配置後']){
   await title.click();await click(tab,'チャンネルを作成');
   const dialog=tab.getByRole('dialog',{name:'チャンネルを作成'});
   await dialog.getByPlaceholder('新しいチャンネル').fill(name);
   await dialog.getByRole('button',{name:'チャンネルを作成',exact:true}).click();
   await dialog.waitFor({state:'hidden'});
  }
  await title.click();await click(tab,'サーバー設定');
  const manage=tab.getByRole('region',{name:'チャンネル管理試験 のサーバー設定'});
  await manage.getByRole('button',{name:'チャンネル管理',exact:true}).click();
  await manage.getByRole('button',{name:'配置後を上へ'}).click();
  await tab.getByRole('complementary',{name:'システム通知'}).getByText('チャンネルの配置を保存しました。',{exact:true}).waitFor();
  assert.deepEqual(await manage.locator('[draggable]').evaluateAll(rows=>rows.map(row=>row.querySelector('.font-semibold')?.textContent?.trim())),['# 配置後','# 配置前']);
  await manage.getByRole('button',{name:'配置後のカテゴリを変更'}).click();
  await manage.getByRole('combobox',{name:'カテゴリ名'}).fill('移動先');
  await manage.getByRole('button',{name:'移動',exact:true}).click();
  await manage.getByRole('heading',{name:'移動先'}).waitFor();
  await manage.getByRole('button',{name:'配置後を削除'}).click();
  await manage.getByRole('region',{name:'チャンネル削除の確認'}).getByRole('button',{name:'削除する'}).click();
  await manage.getByRole('button',{name:'配置後を削除'}).waitFor({state:'hidden'});
  await manage.getByRole('button',{name:'チャンネルに戻る'}).click();
  console.log('channel management through the protected workspace passed');
  await title.click();await click(tab,'友達を招待');
  await click(tab,'共有招待リンクを作成');
  const linkBox=tab.getByRole('textbox',{name:'リンクを共有'});
  await linkBox.waitFor();
  const inviteUrl=new URL(await linkBox.inputValue());
  inviteUrl.searchParams.set('accountSlot','1');
  await tab.goto(inviteUrl.href);
  const invite=tab.getByRole('dialog',{name:'サーバー招待'});
  await invite.getByRole('button',{name:'招待を受ける'}).click();
  await invite.waitFor({state:'hidden'});
  await tab.getByRole('complementary',{name:'システム通知'}).getByText('サーバーに参加しました。',{exact:true}).waitFor();
  await title.filter({hasText:'チャンネル管理試験'}).waitFor();
  await settings.click();
  await click(tab,'アカウントを切り替える');
  await afterReload.locator('button[data-account-slot="0"]').click();
  await settings.click();
  await click(tab,'ログアウト');
  await see(tab,'ログアウトしてログイン画面に戻ります。この端末の登録は残ります。');
  await tab.getByRole('button',{name:'ログアウト',exact:true}).last().click();
  await see(tab,'ログイン');
  await click(tab,'アカウントを切り替える');
  await afterReload.getByText('2 / 3 アカウント').waitFor();
  assert.equal(await afterReload.locator('button[data-account-slot="0"]').count(),0);
  await afterReload.locator('button[data-account-slot="1"]').click();
  await settings.click();
  await click(tab,'アカウントを切り替える');
  await afterReload.getByText('2 / 3 アカウント').waitFor();
  assert.ok(await afterReload.locator('button[data-account-slot="1"]').isDisabled());
  console.log('three isolated Firebase sessions, duplicate sign-in reuse, loading cover, reload and selective sign-out passed');
  break walkthrough;
 }
 if(full&&process.env.COVO_ADMIN_TEST){
  await reviewer.getByRole('navigation',{name:'運営メニュー'}).waitFor();
  const oldLogin={email_verified:true,covoReviewer:true,auth_time:Math.floor(Date.now()/1000)-600,
   firebase:{sign_in_provider:'google.com',identities:{}}};
  const oldReviewer=env.authenticatedContext(localId,oldLogin).firestore();
  assert.ok((await getDoc(doc(oldReviewer,'reviewers/'+localId))).exists());
  await getDocs(query(collection(oldReviewer,'applications'),limit(30)));
  await env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),'applications/qa-old-grant'),{status:'pending'}));
  await assertFails(deleteDoc(doc(oldReviewer,'applications/qa-old-grant')));
  await env.withSecurityRulesDisabled(async c=>deleteDoc(doc(c.firestore(),'applications/qa-old-grant')));
  const ordinary=env.authenticatedContext('qa-ordinary',{...oldLogin,covoReviewer:false}).firestore();
  await assertFails(getDoc(doc(ordinary,'reviewers/'+localId)));
  await assertFails(getDocs(query(collection(ordinary,'applications'),limit(30))));
  console.log('stale reviewer can read, cannot approve/reject, ordinary denied');
  const menu=reviewer.getByRole('navigation',{name:'運営メニュー'});
  const queue=reviewer.locator('.admission-queue');
  await queue.getByText('承認待ちの申請はありません。',{exact:true}).waitFor();
  assert.equal(await reviewer.locator('details.admission-tools').getAttribute('open'),null);
  const allTabs=['アカウント制限','診断情報','ストレージ','通報センター','復旧支援','サービス運用','サーバー','運営権限','監査ログ','登録申請'];
  let popups=0;
  const countPopup=()=>{popups++};
  reviewer.on('popup',countPopup);
  for(const width of [320,1280]){
   await reviewer.setViewportSize({width,height:800});
   for(const tab of allTabs){
    await menu.getByRole('button',{name:tab,exact:true}).click();
    await reviewer.locator('.next-control-panel').getByRole('heading',{name:tab,exact:true}).first().waitFor();
    assert.ok(await reviewer.locator('.control-shell').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   }
  }
  reviewer.off('popup',countPopup);
  assert.equal(popups,0);
  await reviewer.reload();
  await menu.waitFor();
  console.log('all ten operations tabs, width 320 and 1280, no popup passed');
 }
 const mail=await open(interactive?720:320,ipadStartup),g=await open(interactive?720:390);
 if(interactive){
  console.log('ローカル体験版。テスト用アカウントだけでお試しください。管理者画面で一覧を更新し、申請を承認してください。管理者画面を閉じると終了します。');
  if(smoke){
   await Promise.all([see(mail,'ログイン'),see(g,'ログイン')]);
   assert.ok(!reviewer.isClosed());
   console.log('Local preview ready');
  }else await reviewer.waitForEvent('close',{timeout:0});
 }else{
 const email='member@example.com';
 await password(mail,email);await see(mail,'メールアドレスの確認待ち');
 const uid=await account(email);
 await env.withSecurityRulesDisabled(async c=>assert.equal((await getDoc(doc(c.firestore(),'applications/'+uid))).exists(),false));
 await click(mail,'確認メールを送る');await see(mail,'確認メールを送信しました。');
 const codes=await api('/emulator/v1/projects/'+projectId+'/oobCodes');
 await click(mail,'確認して続ける');await see(mail,'まだメール認証が完了していません。受信トレイや迷惑メールフォルダをご確認ください。');
 await api('/identitytoolkit.googleapis.com/v1/accounts:update?key=demo-key',{oobCode:codes.oobCodes[0].oobCode});
 await mail.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await see(mail,'利用を申請しますか？');
 console.log('unverified email remains gated, verified email resumes on focus');
 if(process.env.COVO_DEVICE_SYNC_CHECK==='1'){
  const reset=await open(320),address='reset@example.com';
  await password(reset,address);
  await see(reset,'メールアドレスの確認待ち');
  await click(reset,'別のアカウントでログイン');
  await click(reset,'ログインできない場合');
  const resetAddress=reset.getByLabel('登録したメールアドレス',{exact:true});
  await resetAddress.fill(address);
  await click(reset,'パスワード再設定メールを送る');
  const feedback=reset.getByRole('status').filter({hasText:'再設定できるアカウント'});
  const expected=await feedback.innerText();
  const code=(await api('/emulator/v1/projects/'+projectId+'/oobCodes')).oobCodes.find(code=>code.email===address);
  assert.ok(code?.oobCode);
  await resetAddress.fill('unknown-reset@example.com');
  await click(reset,'パスワード再設定メールを送る');
  assert.equal(await feedback.innerText(),expected);
  await api('/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=demo-key',{oobCode:code.oobCode,newPassword:'Only-for-reset-test-452'});
  await click(reset,'ログインできない場合');
  await password(reset,address,false);
  await reset.getByRole('alert').filter({hasText:'メールアドレスまたはパスワードを確認してください。'}).waitFor();
  await reset.fill('input[type=password]','Only-for-reset-test-452');
  await click(reset,'ログイン');await see(reset,'利用を申請しますか？');
  assert.equal(await reset.locator('.covo-app-shell').count(),0);
  await reset.context().close();
  console.log('password reset, generic response, old password rejected, new password still requires admission');
 }
 const pendingPopup=g.waitForEvent('popup');
 await click(g,'Googleで続ける');
 const w=await pendingPopup;
 w.setDefaultTimeout(8500);
 await w.getByText('Add new account').click();
 await w.fill('#email-input','another@example.com');
 await w.fill('#display-name-input','Test');
 await w.click('#sign-in');
 await see(g,'利用を申請しますか？');
 if(liveRoute){
  const googleUser=(await api(admin+'lookup',{email:['another@example.com']})).users[0];
  if(!googleUser.validSince){
   console.log('emulator Google validSince missing; set emulator cutoff');
   await api(admin+'update',{localId:googleUser.localId,validSince:Math.floor(Number(googleUser.createdAt)/1000)-1});
  }
 }
 if(!ipadStartup){
 await env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),'serviceState/admission'),{revision:0,paused:true}));
 await click(mail,'Covo運営に申請する');await see(mail,'現在、新規申請の受付を停止しています');
 const setDeadline=until=>env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),'serviceState/admission'),{revision:1,paused:true,until}));
 await setDeadline(new Date(Date.now()+3600000));
 await mail.reload();await see(mail,'利用を申請しますか？');
 await click(mail,'Covo運営に申請する');await see(mail,'現在、新規申請の受付を停止しています');
 await setDeadline(new Date(Date.now()-5000));
 await mail.reload();await see(mail,'利用を申請しますか？');
 const memberId=(await api(admin+'lookup',{email:['member@example.com']})).users[0].localId;
 const setScope=(revision,audience)=>env.withSecurityRulesDisabled(async c=>{
  await setDoc(doc(c.firestore(),'serviceState/admissionScope'),{revision,audience,accounts:[memberId]});
  await setDoc(doc(c.firestore(),'serviceState/admission'),{revision,paused:true,scoped:true});
 });
 await setScope(2,'only');
 await click(mail,'Covo運営に申請する');await see(mail,'現在、新規申請の受付を停止しています');
 await setScope(3,'except');
 await click(g,'Covo運営に申請する');await see(g,'現在、新規申請の受付を停止しています');
 await setScope(4,'only');
 await g.reload();await see(g,'利用を申請しますか？');
 await click(g,'Covo運営に申請する');await see(g,'承認を待っています');
 await setScope(5,'except');
 await mail.reload();await see(mail,'利用を申請しますか？');
 }else await click(g,'Covo運営に申請する');
 for(const p of [mail,g]){
   if(p===mail)await click(p,'Covo運営に申請する');
   await see(p,'承認を待っています');
  assert.ok(await p.locator('main[data-auth-view=waiting] .admission-status').isVisible());
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 }
 await env.withSecurityRulesDisabled(async c=>{
  await deleteDoc(doc(c.firestore(),'serviceState/admission'));
  await deleteDoc(doc(c.firestore(),'serviceState/admissionScope'));
 });
 if(!ipadStartup)console.log('Firestore registration denied before the deadline and allowed after it');
 await new Promise(r=>setTimeout(r,850));
 const before=firestoreRequests;
 await new Promise(r=>setTimeout(r,3000));
 console.log('40C waiting extra requests (3s)',firestoreRequests-before);
 if(!ipadStartup)assert.equal(firestoreRequests,before);
 await g.context().setOffline(true);await g.context().setOffline(false);
 console.log('40C both pending');
 const target='applications/'+uid;
 const user=env.authenticatedContext(uid,{email,email_verified:true,firebase:{sign_in_provider:'password',identities:{}}}).firestore();
 const own=doc(user,target);
 assert.equal((await getDoc(own)).data().status,'pending');
 await assertFails(deleteDoc(own));
 await assertFails(updateDoc(own,{status:'approved'}));
 await assertFails(updateDoc(own,{'keys.uid':'other'}));
 await assertFails(setDoc(doc(user,'streamControl/generation'),{changed:new Date()}));
 await assertFails(setDoc(doc(user,'keyRecovery/'+uid),{backup:'forged'}));
 await assertFails(setDoc(doc(user,'messages/m'),{x:1}));
 for(const ctx of [env.unauthenticatedContext(),env.authenticatedContext('other',{email_verified:true}),env.authenticatedContext(uid,{email_verified:false}),
  env.authenticatedContext('reviewer',{email_verified:true,covoReviewer:true,auth_time:1,firebase:{sign_in_provider:'google.com',identities:{}}})]){
  await assertFails(getDoc(doc(ctx.firestore(),target)));
 }
 await reviewer.reload();
 await reviewer.locator('.control-shell').waitFor();
 if(full){
  await reviewer.setViewportSize({width:375,height:800});
  await reviewer.getByText('申請一覧を更新',{exact:true}).click();
  await reviewer.locator('.control-shell li').nth(1).waitFor();
  if(await reviewer.locator('.control-content').evaluate(e=>e.scrollWidth>e.clientWidth+2))throw Error('review overflow');
 }
 if(full&&process.env.COVO_ADMISSION_LAYOUT){
  for(const width of [320,1280,2560]){
   await reviewer.setViewportSize({width,height:800});
   const queue=reviewer.locator('.admission-queue');
   assert.equal(await queue.getByRole('list',{name:'承認待ちの申請'}).getByRole('listitem').count(),2);
   const fits=await queue.getByRole('listitem').evaluateAll(rows=>rows.every(row=>{
    const bounds=row.getBoundingClientRect();
    return [...row.querySelectorAll('slot')].flatMap(slot=>slot.assignedElements()).flatMap(node=>[...node.querySelectorAll('button')]).every(button=>{
     const rect=button.getBoundingClientRect();
     return rect.width>0&&rect.left>=bounds.left-1&&rect.right<=bounds.right+1;
    });
   }));
   assert.ok(fits);
  }
  await reviewer.setViewportSize({width:320,height:800});
 }
 if(ipadStartup){
  await mail.context().setOffline(true);
  await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),target),{created:new Date(Date.now()-30*60000)}));
  await mail.clock.setFixedTime(new Date(Date.now()+30*60000));
  await mail.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  await reviewer.reload();
  await reviewer.locator('.control-shell').waitFor();
 }
 for(let i=0;i<2;i++)await click(reviewer,'承認');
 if(full&&process.env.COVO_ADMISSION_LAYOUT){
  await reviewer.getByText('承認待ちの申請はありません。',{exact:true}).waitFor();
  console.log('pending request rows and actions at 320, 1280 and 2560; mobile approval passed');
  await reviewer.setViewportSize({width:1280,height:800});
 }
 if(full){await reviewer.locator('.control-shell li').first().waitFor({state:'detached'});await reviewer.getByText('承認待ちの申請はありません。',{exact:true}).waitFor()}
 if(ipadStartup){
  await mail.clock.setFixedTime(new Date());
  await mail.evaluate(key=>localStorage.setItem(key,'0'),'covo:auto-diagnostic:'+uid);
  let attempts=0;
  const endpoint='http://127.0.0.1:8795/direct';
  const startup=route=>{
   const request=route.request();
   if(request.method()==='POST'&&request.postDataJSON()?.op==='app'&&++attempts<=2){
    return route.fulfill({status:403,headers:{'Access-Control-Allow-Origin':origin}});
   }
   return route.fallback();
  };
  await mail.route(endpoint,startup);
  await mail.context().setOffline(false);
  const check=mail.getByRole('button',{name:'承認状況を確認',exact:true});
  if(await check.isVisible()&&await check.isEnabled())await check.evaluate(button=>button.click());
  await see(mail,'Covoを開けませんでした');
  assert.equal(attempts,2);
  await mail.getByText('起動ログを表示',{exact:true}).click();
  const localLog=mail.getByRole('textbox',{name:'Covo 起動ログ'});
  const trace=await localLog.inputValue();
  assert.equal(trace.match(/HTTP 403/g)?.length,2);
  assert.match(trace,/ログイン情報を確認 · 再試行/);
  assert.doesNotMatch(trace,/member@example\.com|https?:\/\/|Bearer|X-Device/);
  assert.ok(await mail.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await mail.getByRole('button',{name:'起動ログをコピー',exact:true}).click();
  await mail.getByText(/起動ログをコピーしました|選択したログを長押し/).waitFor();
  await mail.unroute(endpoint,startup);
  let standardRequests=0,alternateRequests=0;
  const loseStartup=route=>{
   if(route.request().method()==='POST'&&route.request().postDataJSON()?.op==='app'){
    standardRequests++;
    return route.abort('failed');
   }
   return route.fallback();
  };
  const alternateEndpoint=new URL('/startup',endpoint).href;
  const verifyAlternate=async route=>{
   if(route.request().method()==='POST'){
    alternateRequests++;
    const headers=await route.request().allHeaders();
    assert.match(headers['content-type'],/^text\/plain/);
    assert.equal(headers.authorization,undefined);
    assert.equal(headers['x-device'],undefined);
   }
   return route.fallback();
  };
  await mail.route(endpoint,loseStartup);
  const loseAlternate=route=>route.abort('failed');
  await mail.route(alternateEndpoint,loseAlternate);
  await click(mail,'もう一度開く');
  await see(mail,'Covoを開けませんでした');
  await mail.getByText('起動ログを表示',{exact:true}).click();
  let probes=0;
  const releaseEndpoint=url=>url.origin===new URL(endpoint).origin&&url.pathname==='/release';
  await mail.route(releaseEndpoint,async route=>{
   const request=route.request();
   assert.equal(request.method(),'GET');
   assert.equal(request.postData(),null);
   const headers=await request.allHeaders();
   assert.equal(headers.authorization,undefined);
   assert.equal(headers['x-device'],undefined);
   probes++;
   return route.abort('failed');
  });
  assert.equal(probes,0);
  await click(mail,'接続先を確認');
  await see(mail,'確認結果を起動ログに追加しました。');
  await mail.evaluate(()=>{
   console.info('Covo startup context · probe completed');
   console.error(new TypeError('Failed to start sync for fixture@example.com'));
  });
  assert.equal(probes,1);
  assert.match(await localLog.inputValue(),/接続先の確認 · 応答なし/);
  await mail.unroute(releaseEndpoint);
  await mail.unroute(alternateEndpoint,loseAlternate);
  await mail.route(alternateEndpoint,verifyAlternate);
  await click(mail,'もう一度開く');
  await see(mail,'あなたのIDを決めましょう');
  const setupCard=mail.locator('main[data-admission-step][data-auth-view="profile-setup"]');
  assert.equal(await setupCard.getByRole('heading',{level:1}).innerText(),'あなたのIDを決めましょう');
  const setupId=setupCard.getByRole('textbox',{name:'ユーザーID'});
  assert.equal(await setupId.getAttribute('aria-describedby'),'covo-profile-id-help');
  assert.ok(await mail.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.equal(standardRequests,2);
  assert.equal(alternateRequests,1);
  await mail.unroute(endpoint,loseStartup);
  await mail.unroute(alternateEndpoint,verifyAlternate);
  let entry;
  for(let i=0;i<40&&!entry;i++){
   const {results}=await liveTest.db.prepare('SELECT report FROM next_reports WHERE uid=?').bind(uid).all();
   entry=results.map(row=>JSON.parse(row.report)).find(report=>report.errors.some(e=>e.code==='startup-request'&&e.detail?.status===403));
   if(!entry)await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.equal(entry?.environment.os,'ios-ipados');
  let detailed;
  for(let i=0;i<40&&!detailed;i++){
   const {results}=await liveTest.db.prepare('SELECT report FROM next_reports WHERE uid=?').bind(uid).all();
   detailed=results.map(row=>JSON.parse(row.report)).find(report=>report.errors.some(e=>e.detail?.message==='Failed to start sync for [メール]'));
   if(!detailed)await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.ok(detailed?.logs?.some(log=>log.text.includes('startup context')));
  assert.doesNotMatch(JSON.stringify(detailed),/fixture@example\.com/);
  await click(reviewer,'診断情報');
  const diagnostic=reviewer.locator('.control-diagnostic').filter({hasText:'HTTP 403'}).filter({hasText:uid}).first();
  await diagnostic.getByText(/^エラーの内訳/).click();
  await diagnostic.getByText('HTTP 403',{exact:true}).waitFor();
  await reviewer.context().grantPermissions(['clipboard-read','clipboard-write']);
  await diagnostic.getByRole('button',{name:'この診断を文章コピー'}).click();
  await see(reviewer,'診断情報をコピーしました。');
  assert.match(await reviewer.evaluate(()=>navigator.clipboard.readText()),/HTTP 403/);
  await click(reviewer,'このページのJSONをコピー');
  await see(reviewer,'診断情報をコピーしました。');
  assert.ok(JSON.parse(await reviewer.evaluate(()=>navigator.clipboard.readText())).entries.some(e=>e.report.errors.some(d=>d.detail?.status===403)));
  const download=reviewer.waitForEvent('download');
  await diagnostic.getByRole('button',{name:'この診断を出力'}).click();
  const file=await download;
  assert.ok(JSON.parse(readFileSync(await file.path(),'utf8')).entries[0].report.errors.some(e=>e.detail?.status===403));
  await file.delete();
  await diagnostic.getByRole('button',{name:'確認済みにして削除'}).click();
  await diagnostic.getByRole('button',{name:'削除する',exact:true}).click();
  await diagnostic.waitFor({state:'hidden'});
  await mail.getByLabel('ユーザーID',{exact:true}).fill('ipad_user');
  await click(mail,'このIDで始める');
  await mail.locator('.covo-app-shell').first().waitFor();
  assert.equal(await setupCard.count(),0);
  await mail.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
  await click(mail,'ログアウト');
  await see(mail,'ログアウトしてログイン画面に戻ります。この端末の登録は残ります。');
  await mail.getByRole('button',{name:'ログアウト',exact:true}).last().click();
  await see(mail,'ログイン');
  const newDevice=await open(375);
  await password(newDevice,email,false);
  await see(newDevice,'この端末でも使いますか？');
  await click(newDevice,'元の端末で承認する');
  await newDevice.getByText(/ログアウトしている場合は、同じアカウントでログインし直してください/).waitFor();
  await newDevice.locator('input[name=deviceName]').fill('確認用タブレット');
  await click(newDevice,'戻る');
  await click(newDevice,'元の端末が使えない');
  assert.equal(await newDevice.locator('input[name=deviceName]').inputValue(),'確認用タブレット');
  await newDevice.getByRole('button',{name:'Covo運営に申請する',exact:true}).waitFor();
  await newDevice.getByRole('button',{name:'バックアップから再開',exact:true}).waitFor();
  assert.equal(await newDevice.locator('output').count(),0);
  await newDevice.context().close();
  await password(mail,email,false);
  await mail.locator('.covo-app-shell').first().waitFor();
  console.log('Signed-out browser stayed registered, and a new browser showed the device approval choices');
  console.log('iPad WebKit resumed approval, retried startup and sent the HTTP diagnostic before chat opened');
  console.log('console diagnostic detail, per-report text and export, page JSON and deletion passed');
 }else{
 for(const p of [mail,g]){
  await see(p,direct?'あなたのIDを決めましょう':'承認と端末の確認が完了しました');
  await p.reload();await see(p,direct?'あなたのIDを決めましょう':'承認と端末の確認が完了しました');
 }
 const selectGoogle=async(p,name,address)=>{
   const opened=p.waitForEvent('popup');await click(p,name);
   const popup=await opened;
   await popup.getByText('Add new account').waitFor();
   const existing=popup.getByText(address,{exact:false}).first();
   if(await existing.count())await existing.click();
   else{
    await popup.getByText('Add new account').click();await popup.fill('#email-input',address);
    await popup.fill('#display-name-input','Test');await popup.click('#sign-in');
   }
  };

 if(full&&liveRoute){
  const reviewerRecord=(await api(admin+'lookup',{email:['reviewer@example.com']})).users[0];
  if(!reviewerRecord.validSince)await api(admin+'update',{localId,validSince:Math.floor(Number(reviewerRecord.createdAt)/1000)-1});
  const link=reviewer.getByRole('link',{name:'チャットに戻る',exact:true});
  assert.equal(await link.getAttribute('target'),null);
  const setup=await reviewer.context().newPage();
  setup.setDefaultTimeout(12000);
  const approvals=[];
  await setup.route('**/direct',route=>{
   if(route.request().method()!=='POST'||route.request().postDataJSON().cmd!=='windowsBeta')return route.fallback();
   approvals.push(route.request().postDataJSON());
   return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':origin}});
  });
  const approval=new URL('/#talk',reviewer.url());
  approval.searchParams.set('setupBeta','0.1.14');
  approval.searchParams.set('approveBeta','0123abcd'.repeat(8));
  await setup.goto(approval.href);
  await setup.getByRole('button',{name:'インストールを許可'}).waitFor();
  assert.equal((await setup.locator('output').innerText()).replace(/\s/g,''),'0123ABCD');
  assert.equal(await setup.locator('.covo-app-shell').count(),0);
  assert.deepEqual(approvals,[]);
  await setup.getByRole('button',{name:'インストールを許可'}).click();
  await setup.getByText('確認できました',{exact:true}).waitFor().catch(async err=>{
   console.log('Approval result',approvals.length,await setup.locator('[role=alert]').textContent());throw err;
  });
  assert(!setup.url().includes('approveBeta'));
  assert.deepEqual(approvals,[{op:'control',cmd:'windowsBeta',action:'approve',version:'0.1.14',challenge:'0123abcd'.repeat(8)}]);
  await setup.close();
  console.log('Lightweight installer approval without chat passed');
  let mine=await reviewer.context().newPage();
  await mine.goto(new URL(await link.getAttribute('href'),reviewer.url()).href);
  mine.setDefaultTimeout(10000);
  await click(mine,'チャットを始める');
  await see(mine,'あなたのIDを決めましょう');
  await mine.reload();await see(mine,'あなたのIDを決めましょう');
  await mine.setViewportSize({width:1280,height:800});
  await mine.getByLabel('ユーザーID',{exact:true}).fill('operator');
  await click(mine,'このIDで始める');
  await mine.locator('.covo-app-shell').first().waitFor();
  await mine.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
  const consoleLink=mine.getByRole('link',{name:'運営コンソールを開く'});
  await consoleLink.waitFor();
  const source=mine;
  [mine]=await Promise.all([source.waitForEvent('popup'),consoleLink.click()]);
  await source.close();
  await mine.getByRole('heading',{name:'運営コンソール'}).waitFor();
  assert.equal(await mine.getByRole('link',{name:'別アカウントのチャット'}).count(),0);
  await mine.getByRole('link',{name:'チャットに戻る'}).click();
  await mine.locator('.covo-app-shell').first().waitFor();
  assert.equal(new URL(mine.url()).searchParams.get('accountSlot'),'0');

  if(process.env.COVO_DESKTOP_CHECK==='1'){
   await mine.addInitScript(()=>{
    if(sessionStorage.getItem('test-host')==='on')window.__COVO_DESKTOP__={version:1,window:async()=>true};
   });
   await mine.evaluate(()=>sessionStorage.setItem('test-host','on'));
   await mine.reload();
   await mine.locator('.covo-desktop-bar').first().waitFor();
   await mine.getByRole('dialog',{name:'通知の受け取り方'}).getByRole('button',{name:'スキップ'}).click();
   await mine.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   const original=mine.url();
   await mine.getByRole('link',{name:'運営コンソールを開く'}).click();
   const management=mine.getByRole('tab',{name:'運営コンソール'});
   await management.waitFor();
   const heading=mine.getByRole('heading',{name:'運営コンソール',exact:true});
   await heading.waitFor();
   await mine.getByRole('tab').first().click();
   await heading.waitFor({state:'hidden'});
   await management.click();
   await heading.waitFor();
   await mine.getByRole('button',{name:'運営コンソールを閉じる'}).click();
   await heading.waitFor({state:'detached'});
   await mine.getByRole('button',{name:'新しいタブ',exact:true}).click();
   const picker=mine.getByLabel('移動先',{exact:true});
   await picker.fill('運営コンソール');
   await picker.press('Enter');
   await heading.waitFor();
   await mine.getByText('チャットに戻る',{exact:true}).first().click();
   await heading.waitFor({state:'hidden'});
   await management.click();
   await heading.waitFor();
   await mine.getByRole('button',{name:'運営コンソールを閉じる'}).click();
   await heading.waitFor({state:'detached'});
   assert.equal(mine.url(),original);
   await mine.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await mine.evaluate(()=>{
    const desktop=window.__COVO_DESKTOP__, native=desktop.window;
    desktop.desktopShortcut=true;
    let attempts=0;
    desktop.window=async command=>command==='desktop-shortcut'?++attempts===2:native(command);
   });
   await click(mine,'アプリ情報');
   const shortcutNotice=mine.getByRole('complementary',{name:'システム通知'}).getByText('デスクトップにショートカットを作成しました。',{exact:true});
   await click(mine,'デスクトップにショートカットを作成');
   await mine.getByText(/作成できませんでした。同名/).waitFor();
   assert.equal(await shortcutNotice.count(),0);
   await click(mine,'デスクトップにショートカットを作成');
   await shortcutNotice.waitFor();
   assert.equal(await shortcutNotice.count(),1);
   assert.ok((await shortcutNotice.boundingBox()).y<110);
   await mine.getByRole('button',{name:'デスクトップにショートカットを作成'}).waitFor();
   console.log('App settings desktop shortcut top notice after success passed');
   await click(mine,'セキュリティセンター');
   await see(mine,'チャットのロックと暗証番号');
   const panel=mine.getByRole('region',{name:'暗号化チャットのロック'});
   assert.equal(await panel.locator('summary').count(),0);
   assert.equal(await panel.getByText('今すぐロック').count(),0);
   const calls=[];
   const track=req=>{if(req.method()==='POST')calls.push(new URL(req.url()).pathname)};
   mine.on('request',track);
   await click(mine,'PINを設定してロックを使う');
   const setPin=async (pin,confirm=pin)=>{
    await panel.locator('[name=pin]').fill(pin);
    await panel.locator('[name=confirmPin]').fill(confirm);
    await click(mine,'PINを保存');
   };
   await setPin('0012','0013');
   await panel.getByRole('alert').waitFor();
   for(const invalid of ['123','1a34']){
    await panel.locator('[name=pin]').fill(invalid);
    assert.equal(await panel.locator('[name=pin]').evaluate(el=>el.validity.valid),false);
   }
   await setPin('0012');
   await click(mine,'PINを変更');
   await panel.locator('[name=currentPin]').fill('0012');
   await setPin('01234567');
   const sibling=await mine.context().newPage();
   await sibling.goto(mine.url());
   await sibling.locator('.covo-app-shell').first().waitFor();
   await mine.bringToFront();
   await panel.locator('select').selectOption('1');
   await mine.evaluate(()=>{
    window.dispatchEvent(new Event('pagehide'));
    const now=Date.now;
    Date.now=()=>now()+61000;
    try {window.dispatchEvent(new Event('pageshow'))} finally {Date.now=now}
   });
   await sibling.getByText('PINで開く').waitFor({timeout:6000});
   assert.equal(await sibling.locator('.covo-app-shell').count(),0);
   const unlockPin=mine.getByLabel('チャットのPIN',{exact:true});
   await unlockPin.fill('0012');
   assert.equal(await panel.getByText(/本人確認/).count(),0);
   await click(mine,'PINで開く');
   await panel.getByRole('alert').waitFor();
   console.log('PIN setup/change/lock/wrong POSTs',calls);
   assert.ok(calls.every(path=>path.includes('Firestore/Listen/channel')));
   mine.off('request',track);
   const lockKey=await mine.evaluate(()=>Object.keys(localStorage).find(k=>k.includes('covo-chat-lock')&&localStorage.getItem(k).startsWith('pin:')));
   assert.ok(lockKey);
   for(let attempt=2;attempt<=5;attempt++){
    await unlockPin.fill('0012');
    await click(mine,'PINで開く');
    await panel.getByRole('alert').filter({hasText:attempt===5?/秒後/:/一致/}).waitFor();
    await panel.getByRole('button',{name:'PINで開く'}).evaluate(el=>{if(el.disabled)throw Error('busy')});
   }
   await mine.reload();
   await unlockPin.fill('01234567');
   await click(mine,'PINで開く');
   await panel.getByRole('alert').filter({hasText:/秒後/}).waitFor();
   assert.equal(await mine.locator('.covo-app-shell').count(),0);
   await mine.evaluate(()=>{window.realNow=Date.now;Date.now=()=>window.realNow()+31000});
   await unlockPin.fill('01234567');
   await click(mine,'PINで開く');
   await mine.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await click(mine,'セキュリティセンター');
   await sibling.locator('.covo-app-shell').first().waitFor({timeout:10000});
   await sibling.close();
   await mine.evaluate(()=>{Date.now=window.realNow});
   await click(mine,'ロックをオフにする');
   for(const value of ['0012','01234567']){
    await panel.locator('[name=currentPin]').fill(value);
    await click(mine,'PINを削除してオフにする');
    if(value==='0012')await panel.getByRole('alert').waitFor();
   }
   await panel.getByText('PINを設定してロックを使う').waitFor();
   // Simulate a pre-upgrade marker without a PIN.
   await mine.evaluate(key=>{localStorage.setItem(key,crypto.randomUUID());window.dispatchEvent(new Event('storage'))},lockKey);
   const unlock=mine.getByRole('button',{name:'Googleで本人確認して開く',exact:true});
   await unlock.waitFor();
   const lockCard=mine.locator('.covo-lock-card');
   const viewport=mine.viewportSize();
   for(const [width,height] of [[2560,1392],[320,568],[568,320]]){
    await mine.setViewportSize({width,height});
    await lockCard.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
    const rect=await lockCard.boundingBox();
    assert.ok(Math.abs(rect.x+rect.width/2-width/2)<2);
    if(rect.height+32<=height)assert.ok(Math.abs(rect.y+rect.height/2-height/2)<2);
    assert.ok(await lockCard.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.parentElement.clientHeight===innerHeight));
    assert.ok((await unlock.boundingBox()).width>=240);
   }
   await mine.setViewportSize(viewport);
   await mine.evaluate(()=>{
    window.__COVO_DESKTOP__.google=async cancel=>{
     if(cancel){window.cancelGoogle('late');return ''}
     const email=window.testIdentity;
     if(!email)return new Promise(resolve=>window.cancelGoogle=resolve);
     return JSON.stringify({sub:email,email,email_verified:true});
    };
   });
   for(const identity of [null,'other@example.com','reviewer@example.com']){
    await mine.evaluate(value=>window.testIdentity=value,identity);
    await unlock.click();
    if(!identity)await mine.locator('dialog[open]').getByRole('button',{name:'キャンセル'}).click();
    if(identity==='reviewer@example.com')break;
    await see(mine,'本人確認を完了できませんでした。もう一度お試しください。');
    await unlock.waitFor();
    assert.equal(await mine.locator('.covo-app-shell').count(),0);
    assert.equal(await mine.locator('dialog[open]').count(),0);
   }
   await mine.locator('.covo-app-shell').first().waitFor({timeout:15000});
   assert.equal(await unlock.count(),0);
   assert.equal(mine.url(),original);
   console.log('Desktop Google lock retained on cancellation and mismatch, same account restored the chat');
   await mine.evaluate(()=>{delete window.__COVO_DESKTOP__.google;sessionStorage.removeItem('test-host')});
   console.log('Windows operator tab opened, parked and closed without navigating');
  }
  if(process.env.COVO_DEVICE_SYNC_CHECK==='1'){
   await api(admin+'update',{localId,password:'Only-for-local-test-352'});
   await mine.evaluate(()=>window.mockPassword('reviewer@example.com','Only-for-local-test-352'));
   await mine.goto(origin+'/admission.html?view=manage#manage');
   await see(mine,'Googleで本人確認してください');
   assert.equal(await mine.locator('.covo-app-shell').count(),0);
   await selectGoogle(mine,'Googleで確認して開く','reviewer@example.com');
   await mine.getByRole('heading',{name:'運営コンソール'}).waitFor();
   await mine.getByRole('link',{name:'チャットに戻る'}).click();
   await mine.locator('.covo-app-shell').first().waitFor();
   console.log('password session opens explicit console confirmation, Google resumes console, and returns to chat');
   await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:false}));
   try{
    await mine.goto(origin+'/admission.html?view=manage#manage');
    await see(mine,'このアカウントの運営権限を確認できませんでした。');
    await mine.getByRole('button',{name:'チャットに戻る'}).waitFor();
    assert.equal(await mine.locator('.covo-app-shell').count(),0);
   }finally{
    await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:true}));
   }
   await click(mine,'チャットに戻る');
   await mine.locator('.covo-app-shell').first().waitFor();
   await mine.goto(origin+'/admission.html?view=manage&session=personal');
   await see(mine,'Googleで続ける');
   assert.equal(await mine.getByRole('heading',{name:'運営コンソール'}).count(),0);
   await mine.goto(origin+'/?view=chat#talk');
   await mine.locator('.covo-app-shell').first().waitFor();
   console.log('revoked console returns to chat after access is restored; personal console without hash uses its own login');
  }
  if(process.env.COVO_STANDBY_CHECK){
   await click(reviewer,'管理者用コードを作成');
   const obsolete=await reviewer.getByLabel('管理者用コード').inputValue();
   await click(reviewer,'保存したので有効にする');
   await see(reviewer,'復旧の準備ができました');
   await click(reviewer,'戻る');await click(reviewer,'管理者用コードを再発行');
   const code=await reviewer.getByLabel('管理者用コード').inputValue();
   assert.notEqual(code,obsolete);await click(reviewer,'保存したので有効にする');await see(reviewer,'復旧の準備ができました');
   const added=await open(1280);
   await added.goto(origin+'/friends#manage');await see(added,'ログイン');
   await added.evaluate(()=>window.mockGoogle('reviewer@example.com'));await added.reload();
   await click(added,'管理者用コードで端末を追加');
   await added.getByLabel('管理者用コード').fill(code);
   await click(added,'承認端末に追加する');
   await click(added,'申請一覧を更新');
   await see(added,'承認待ちの申請はありません。');
   await reviewer.goto(origin+'/admission.html?view=manage#manage');await click(reviewer,'申請一覧を更新');
   await see(reviewer,'承認待ちの申請はありません。');
   const third=await open(390);
   await third.goto(origin+'/friends#manage');await see(third,'ログイン');
   await third.evaluate(()=>window.mockGoogle('reviewer@example.com'));await third.reload();
   await click(third,'管理者用コードで端末を追加');
   assert.equal(await third.getByRole('button',{name:/全端末からログアウト/}).count(),0);
   await third.getByLabel('管理者用コード').fill(obsolete);
   await click(third,'承認端末に追加する');await see(third,'管理者用コードを確認してください。');
   await third.getByLabel('管理者用コード').fill(code);
   await click(third,'承認端末に追加する');
   await third.getByRole('button',{name:'申請一覧を更新',exact:true}).waitFor();
   for(const device of [third,added,reviewer]){
    await device.reload();
    await click(device,'申請一覧を更新');
    await see(device,'承認待ちの申請はありません。');
   }
   for(const [index,device] of [added,third,reviewer].entries()){
    const applicant=await open(390);
    const email='multi'+index+'@example.com';
    await google(applicant,email);
    const account=(await api(admin+'lookup',{email:[email]})).users[0];
    if(!account.validSince)await api(admin+'update',{localId:account.localId,validSince:Math.floor(Number(account.createdAt)/1000)-1});
    await click(applicant,'Covo運営に申請する');await see(applicant,'承認を待っています');
    await click(device,'申請一覧を更新');await see(device,email);await click(device,'承認');
    await applicant.bringToFront();await see(applicant,'あなたのIDを決めましょう');
    await applicant.close();
   }
   await mine.reload();
   await mine.locator('.covo-app-shell').first().waitFor();
   console.log('original Google chat reopened without signing in again');
   await third.close();await added.close();
   console.log('three reviewer sessions retained after reload');
   const newPc=await open(1280);
   await newPc.goto(origin+'/friends');await see(newPc,'ログイン');
   await newPc.evaluate(()=>window.mockGoogle('reviewer@example.com'));
   await newPc.reload();await click(newPc,'承認に使っていた端末が手元にない場合');await click(newPc,'管理者用コードで端末を追加');
   await newPc.locator('main[data-device-view=code]').waitFor();
   await click(newPc,'端末を紛失した場合');
   await click(newPc,'端末の追加に戻る');
   await click(newPc,'端末を紛失した場合');
   for(const width of [320,390,1280,2560]){
    await newPc.setViewportSize({width,height:width===320?568:800});
    assert.ok(await newPc.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await newPc.getByRole('button',{name:'承認権限を移して全端末からログアウト',exact:true}).isVisible());
   }
   await newPc.setViewportSize({width:320,height:568});
   await newPc.getByLabel('管理者用コード').fill(obsolete);
   await click(newPc,'承認権限を移して全端末からログアウト');await see(newPc,'管理者用コードを確認してください。');
   await newPc.getByLabel('管理者用コード').fill(code);
   await click(newPc,'承認権限を移して全端末からログアウト');await see(newPc,'ログイン');
   await newPc.waitForTimeout(1600);
   await newPc.evaluate(()=>window.mockGoogle('reviewer@example.com'));
   await newPc.reload();await newPc.waitForTimeout(1700);
   await click(newPc,'申請一覧を更新');await see(newPc,'承認待ちの申請はありません。');
   await click(newPc,'管理者用コードを再発行');
   const again=await newPc.getByLabel('管理者用コード').inputValue();
   await click(newPc,'保存したので有効にする');await see(newPc,'復旧の準備ができました');
   const latest=await open(1280);await latest.goto(origin+'/friends#manage');await see(latest,'ログイン');
   await latest.evaluate(()=>window.mockGoogle('reviewer@example.com'));await latest.reload();
   await click(latest,'管理者用コードで端末を追加');
   await click(latest,'端末を紛失した場合');
   await latest.getByLabel('管理者用コード').fill(code);await click(latest,'承認権限を移して全端末からログアウト');
   await see(latest,'管理者用コードを確認してください。');
   await latest.getByLabel('管理者用コード').fill(again);await click(latest,'承認権限を移して全端末からログアウト');
   await see(latest,'ログイン');await latest.waitForTimeout(1600);
   await latest.evaluate(()=>window.mockGoogle('reviewer@example.com'));await latest.reload();
   const extra=await open(375);await extra.goto(origin+'/friends');
   await google(extra,'after@example.com');
   const after=(await api(admin+'lookup',{email:['after@example.com']})).users[0];
   if(!after.validSince)await api(admin+'update',{localId:after.localId,validSince:Math.floor(Number(after.createdAt)/1000)-1});
   await click(extra,'Covo運営に申請する');await see(extra,'承認を待っています');
   await click(latest,'申請一覧を更新');await see(latest,'after@example.com');await click(latest,'承認');
   await extra.bringToFront();await see(extra,'あなたのIDを決めましょう');
   await reviewer.reload();
   await reviewer.waitForTimeout(1500);assert.equal(await reviewer.getByText('申請一覧を更新',{exact:true}).count(),0);
   console.log('standby wrong code, activation, new console and old cutoff passed');
   break walkthrough;
  }
  const adminPhone=async swap=>{
   const phone=await open(swap?1280:375);
   await reviewer.setViewportSize({width:swap?375:1280,height:800});
   await see(phone,'ログイン');
   await phone.evaluate(()=>window.mockGoogle('reviewer@example.com'));
   await phone.reload();
   if(swap)await phone.getByText('登録済みの端末を交換する').click();
   if(swap){await phone.locator('[data-replace-device-slot="1"]').click();await click(phone,'交換をCovo運営に頼む')}
   else await click(phone,'運営コンソールに申請する');
   const code=await phone.locator('output').innerText();
   async function pending(){
    let state;
    await env.withSecurityRulesDisabled(async context=>{
     const record=(await getDoc(doc(context.firestore(),'secondDevice',localId))).data();
     const item=swap?record.swap:record;
     state=[item.status,item.created.toMillis(),item.keys.deviceId];
    });
    return state;
   }
   await phone.getByText(/ユーザー設定.*端末の操作を開く.*端末の申請を確認/).waitFor();
   const clock=phone.getByRole('timer');
   const remaining=await clock.innerText();
   assert.match(remaining,/有効期限まで (10:00|9:\d\d)/);
   await phone.waitForFunction(first=>document.querySelector('[role=timer]')?.textContent!==first,remaining);
   await mine.bringToFront();
   if(swap)await mine.reload();
   const prompt=mine.locator('dialog[data-device-approval][open]');
   await prompt.waitFor();
   assert.equal(await prompt.locator('output').innerText(),code);
   await prompt.getByRole('timer').waitFor();
   if(swap){
    await mine.evaluate(()=>{
     const real=Date.now;
     Date.now=()=>real()+601000;
     try{document.dispatchEvent(new Event('visibilitychange'))}finally{Date.now=real}
    });
    assert.equal(await prompt.locator('output').count(),0);
    assert.equal(await prompt.getByRole('button',{name:'許可する'}).count(),0);
    await prompt.getByText(/申請の有効期限が切れました/).waitFor();
   }
   await prompt.getByRole('button',{name:'戻る',exact:true}).click();
   await phone.bringToFront();
   console.log('auto device approval and countdown passed',swap?'replacement':'addition');
   const original=await pending();
   assert.equal(original[0],'pending');
   await click(phone,'戻る');await see(phone,'端末の承認を待っています');
   assert.equal(await phone.locator('output').count(),0);
   await click(phone,'確認番号を表示');assert.equal(await phone.locator('output').innerText(),code);
   await click(phone,'戻る');
   await click(reviewer,'端末の申請を確認');
   assert.equal(await reviewer.locator('output').innerText(),code);
   await click(reviewer,'戻る');await see(reviewer,'運営コンソール');
   assert.equal(await reviewer.locator('output').count(),0);
   assert.deepEqual(await pending(),original);
   await click(reviewer,'端末の申請を確認');
   assert.equal(await reviewer.locator('output').innerText(),code);
   assert.ok(await reviewer.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await click(reviewer,'許可する');
   if(swap)await click(reviewer,'戻る');
   else{
    await reviewer.locator('.covo-app-shell').first().waitFor();
    await reviewer.goto(origin+'/friends#manage');
    await reviewer.reload();
   }
   await phone.locator('.covo-app-shell').first().waitFor();
   await phone.reload();await phone.locator('.covo-app-shell').first().waitFor();
   return phone;
  };
  if(process.env.COVO_HANDOFF_CHECK==='1'){
   await mine.bringToFront();
   await click(mine,'サーバーを追加');
   await mine.locator('input[name=serverName]').fill('端末同期');
   await click(mine,'新規作成');
   const text='承認前に投稿したメッセージ';
   await mine.getByLabel('グループメッセージ',{exact:true}).fill(text);
   await click(mine,'グループメッセージを送信');
   await mine.getByRole('log').getByText(text,{exact:true}).first().waitFor();
   const transfer=[];
   mine.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/direct')){
    const data=r.postDataJSON();if(data.cmd==='handoff')transfer.push(data.items?'put':data.room?'get':'list');
   }});
   const second=await adminPhone(false);
   await second.setViewportSize({width:1280,height:800});
   await second.bringToFront();
   await second.locator('button[aria-label="端末同期"]').first().click();
   try{await second.getByRole('log').getByText(text,{exact:true}).first().waitFor({timeout:12000})}
   finally{console.log('Automatic channel transfer operations',transfer)}
   assert.deepEqual(transfer,['list','get','put']);
   await mine.reload();await mine.locator('.covo-app-shell').first().waitFor();
   await second.reload();await second.getByRole('log').getByText(text,{exact:true}).first().waitFor();
   assert.equal(transfer.length,3);
   console.log('Newly approved device opened previous posts, no repeated transfer after reload');
   break walkthrough;
  }
  const oldPhone=await adminPhone(false);
  if(process.env.COVO_REVIEWER_UNLOCK==='1'){
   await api(admin+'update',{localId,password:'Only-for-local-test-352'});
   await oldPhone.evaluate(()=>window.mockPassword('reviewer@example.com','Only-for-local-test-352'));
   const responses=[];
   oldPhone.on('response',res=>{
    const req=res.request();
    if(req.method()==='POST'&&req.url().endsWith('/direct')&&req.postDataJSON()?.op==='app')responses.push(res.status());
   });
   await oldPhone.reload();
   await see(oldPhone,'Googleでチャットを再開');
   assert.deepEqual(responses,[]);
   await oldPhone.reload();
   await see(oldPhone,'Googleでチャットを再開');
   assert.deepEqual(responses,[]);
   await selectGoogle(oldPhone,'Googleで本人確認して開く','reviewer@example.com');
   await oldPhone.locator('.covo-app-shell').first().waitFor();
   assert.deepEqual(responses,[200]);
   await oldPhone.setViewportSize({width:1280,height:800});
   await oldPhone.locator('.covo-app-shell').getByLabel('ユーザー設定',{exact:true}).click();
   await click(oldPhone,'セキュリティセンター');
   await click(oldPhone,'PINを設定してロックを使う');
   const settings=oldPhone.getByRole('region',{name:'暗号化チャットのロック'});
   await settings.locator('input[name=pin]').fill('01234');
   await settings.locator('input[name=confirmPin]').fill('01234');
   await click(oldPhone,'PINを保存');
   await click(oldPhone,'今すぐロック');
   await oldPhone.getByText('PINで開く').waitFor();
   await oldPhone.reload();
   await oldPhone.getByText('PINで開く').waitFor();
   for(const [width,height] of [[320,568],[568,320],[2560,1392]]){
    await oldPhone.setViewportSize({width,height});
    assert.ok(await oldPhone.locator('.covo-lock-card').evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.ok(await settings.locator('input').evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
   }
   assert.equal(await settings.getByText(/本人確認/).count(),0);
   console.log('self-approved secondary recovered without logout, startup responses',responses);
   break walkthrough;
  }
  const replacement=await adminPhone(true);
  await reviewer.setViewportSize({width:1280,height:800});
  await oldPhone.locator('.covo-app-shell').first().waitFor({state:'detached'});
  await mine.reload();await mine.locator('.covo-app-shell').first().waitFor();
  if(process.env.COVO_FOLDER_CHECK){
  await replacement.setViewportSize({width:1280,height:800});
  for(const label of ['北','南']){
   await click(mine,'サーバーを追加');
   await mine.locator('input[name=serverName]').fill('試験'+label);
   await click(mine,'新規作成');
   const rail=mine.locator('button[aria-label="試験'+label+'"]').first();
   await rail.click({button:'right'});
   mine.once('dialog',d=>d.accept(label));
   await mine.getByRole('menuitem',{name:'フォルダーを作成'}).click();
   await mine.getByRole('button',{name:'フォルダー '+label,exact:true}).first().waitFor();
  }
  await replacement.reload();
  const groups=p=>p.locator('button[aria-label^="フォルダー "]');
  const first=async p=>groups(p).first().getAttribute('aria-label');
  const top=await first(mine);
  assert.equal(await first(replacement),top);
  await groups(mine).first().press('Alt+ArrowDown');
  const other=top==='フォルダー 北'?'フォルダー 南':'フォルダー 北';
  await replacement.locator('button[aria-label^="フォルダー "]:visible').first().waitFor();
  for(let i=0;i<40&&await first(replacement)!==other;i++)await replacement.waitForTimeout(125);
  assert.equal(await first(replacement),other);
  await replacement.reload();assert.equal(await first(replacement),other);
  console.log('folder order on PC and second device, reload passed');
  break walkthrough; // other scenarios assume an empty guild database
  }
  await replacement.close();await oldPhone.close();
  console.log('admin phone, swap, reload, revocation and retained PC passed');
  await mine.close();
  console.log('signer chat and reload passed');
  const chat=await reviewer.context().newPage();
  await chat.goto(new URL('/?view=chat&accountSlot=1#chat',reviewer.url()).href);
  chat.setDefaultTimeout(9500);
  await see(chat,'ログイン');
  await selectGoogle(chat,'Googleで続ける','reviewer@example.com');
  await chat.locator(".covo-app-shell").first().waitFor();
  const activeHandle=async name=>chat.locator("[data-handle="+name+"] .covo-app-shell").first().waitFor();
  await activeHandle("operator");
  const logoutChat=async()=>{
   await chat.setViewportSize({width:1280,height:800});
   await chat.locator(".covo-app-shell").getByLabel("ユーザー設定",{exact:true}).click();
   await chat.getByRole("navigation",{name:"設定項目"}).getByRole("button",{name:"ログアウト",exact:true}).click();
   await chat.locator(".covo-dialog-backdrop").getByRole("button",{name:"ログアウト",exact:true}).click();
   await see(chat,"ログイン");
   await chat.locator(".covo-app-shell").first().waitFor({state:"detached"});
   assert.equal(await chat.getByRole("log").count(),0);
  };
  await logoutChat();
  await selectGoogle(chat,'Googleで続ける','personal@example.com');
  await see(chat,'利用を申請しますか？');
  const personalUser=(await api(admin+'lookup',{email:['personal@example.com']})).users[0];
  if(!personalUser.validSince)await api(admin+'update',{localId:personalUser.localId,validSince:Math.floor(Number(personalUser.createdAt)/1000)-1});
  await click(chat,'Covo運営に申請する');await see(chat,'承認を待っています');
  await click(reviewer,'申請一覧を更新');
  await see(reviewer,'personal@example.com');
  await click(reviewer,'承認');
  await chat.bringToFront();
  await see(chat,'あなたのIDを決めましょう').catch(async e=>{console.log('personal test state', (await chat.locator('body').innerText()).slice(0,120));throw e});
  await chat.reload();await see(chat,"あなたのIDを決めましょう");
  await chat.getByLabel("ユーザーID",{exact:true}).fill("linkedtester");
  await click(chat,"このIDで始める");
  await activeHandle("linkedtester");
  await logoutChat();
  await selectGoogle(chat,"Googleで続ける","reviewer@example.com");
  await activeHandle("operator");
  await chat.reload();await activeHandle("operator");
  console.log("admin → other account → admin in the same chat tab passed");
  await chat.close();
  await reviewer.bringToFront();
  await see(reviewer,'運営コンソール');
  console.log('personal and reviewer isolated, approval, reload passed');
 }
 if(liveRoute&&!full){
  const manual=await open(375),address='unconfirmed@example.com';
  await password(manual,address);
  await click(manual,'確認メールなしで管理者に申請');
  await see(manual,'承認を待っています');
  assert.equal(await manual.getByText('このIDで始める').count(),0);
  await reviewer.reload();await reviewer.getByText('メール未確認・本人を確認してから承認してください',{exact:true}).waitFor();
  await click(reviewer,'承認');await see(manual,'あなたのIDを決めましょう');
  await manual.reload();await see(manual,'あなたのIDを決めましょう');
  assert.ok(!(await api('/emulator/v1/projects/'+projectId+'/oobCodes')).oobCodes.some(c=>c.email===address));
  await manual.close();console.log('account signed manual admission passed');
  const duplicate=await open(375);
  const googleMail='another@example.com',googleId=await account(googleMail);
  for(const width of [375,1280]){
   await duplicate.setViewportSize({width,height:800});await see(duplicate,'Covoへようこそ');
   const layout=await duplicate.locator('.covo-auth-shell').evaluate(el=>[el.scrollWidth<=el.clientWidth,getComputedStyle(el).display,getComputedStyle(el.querySelector('main')).maxWidth]);
   console.log('account layout',width,layout);assert.ok(layout[0]&&layout[1]==='flex'&&layout[2]!=='none');
  }
  await password(duplicate,googleMail);
  await duplicate.getByText(/すでに登録されています/).waitFor();
  assert.equal(await account(googleMail),googleId);
  await password(duplicate,googleMail,false);
  await duplicate.getByText(/Googleで登録した方/).waitFor();
  await duplicate.close();
  console.log('account Google duplicate and password guidance passed');
  await g.getByText('ユーザー設定',{exact:true}).click();
  await click(g,'パスワードを追加');
  await g.locator('input[name=password]').fill('Only-for-local-test-352');
  await g.locator('input[name=confirm]').fill('wrong');
  await click(g,'Googleで確認して保存');await g.getByText(/一致していません/).waitFor();
  await g.locator('input[name=confirm]').fill('Only-for-local-test-352');
  await selectGoogle(g,'Googleで確認して保存',googleMail);
  await g.getByText(/連携しました/).waitFor();await click(g,'設定を閉じる');
  await g.locator('summary').filter({hasText:'端末の確認・ログアウト'}).click();await click(g,'ログアウト');
  await password(g,googleMail,false);await see(g,'あなたのIDを決めましょう');
  assert.equal(await account(googleMail),googleId);
  console.log('account Google plus password login passed');
  await mail.getByText('ユーザー設定',{exact:true}).click();
  await click(mail,'Googleを連携');
  await mail.locator('input[name=password]').fill('Only-for-local-test-352');
  await click(mail,'本人確認して次へ');
  await selectGoogle(mail,'Googleアカウントを選択',email);
  await mail.getByText(/連携しました/).waitFor();await click(mail,'設定を閉じる');
  await mail.locator('summary').filter({hasText:'端末の確認・ログアウト'}).click();await click(mail,'ログアウト');
  await selectGoogle(mail,'Googleで続ける',email);await see(mail,'あなたのIDを決めましょう');
  assert.equal(await account(email),uid);
  console.log('account password plus Google login passed');
 }
 if(direct){
  const {exercise}=full?await import('../full-app/flow.mjs'):await import('../chat-lab/checks/friends-check.mjs');
  await env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),'reviewers/qaDelegate'),{active:true,registrationSigner:true}));
  const verifyReviewer=async enabled=>{
   const delegated=env.authenticatedContext('qaDelegate',{email_verified:true,covoReviewer:true,auth_time:Math.floor(Date.now()/1000),firebase:{sign_in_provider:'google.com',identities:{}}}).firestore();
   const read=getDoc(doc(delegated,target));
   if(enabled)assert.equal((await read).data().status,'approved');
   else await assertFails(read);
   await assertFails(getDoc(doc(delegated,'keyRecovery/'+uid)));
  };
  if(full)await verifyReviewer(false);
  const expireDeviceRequest=()=>env.withSecurityRulesDisabled(async context=>
   updateDoc(doc(context.firestore(),'secondDevice',uid),{created:new Date(Date.now()-599000)}));
  await exercise({verifyReviewer,selectGoogle,count:()=>liveRequests,liveTest,mail,g,click,see,host,origin,open,password,email,reviewer,expireDeviceRequest});
  if(liveRoute&&full&&process.env.COVO_DEVICE_SYNC_CHECK==='1'){console.log('device sync flow finished')}
  else if(liveRoute&&full&&process.env.COVO_SIX_TEST){console.log('six flow finished')}
  else if(liveRoute&&full&&process.env.COVO_RECOVERY){
   await liveTest.checkRotation(uid);
  }else if(liveRoute&&full){
   await env.withSecurityRulesDisabled(async c=>{
    for(const col of ['applications','secondDevice','keyRecovery'])assert.equal((await getDoc(doc(c.firestore(),col,uid))).exists(),false);
   });
   assert.equal((await api(admin+'lookup',{email:[email]})).users?.length??0,0);
   console.log('Auth and admission records absent');
  }
  if(liveRoute&&!full)await env.withSecurityRulesDisabled(async c=>assert.ok((await getDoc(doc(c.firestore(),'streamControl/generation'))).data().changed.toMillis()>0));
 }else{
 async function roundtrip(p){
  for(const name of ['個チャ','サーバー']){
   console.log('round',pages.indexOf(p),name);await click(p,name);
   const text=name+crypto.randomUUID().slice(0,6);
   await p.fill('input[aria-label=メッセージ]',text);await click(p,'送信');
   await see(p,'受信 '+text);
  }
 }
 await roundtrip(mail);await roundtrip(g);
 const reviewerDb=env.authenticatedContext(localId,{email_verified:true,covoReviewer:true,auth_time:Math.floor(Date.now()/1000),firebase:{sign_in_provider:'google.com',identities:{}}}).firestore();
 await assertFails(updateDoc(doc(reviewerDb,target),{status:'approved',signature:'B'.repeat(86),reviewed:new Date()}));
 await getDoc(doc(reviewerDb,target));
 const pendingReview='applications/reject-fixture';
 await env.withSecurityRulesDisabled(async c=>setDoc(doc(c.firestore(),pendingReview),{status:'pending'}));
 await deleteDoc(doc(reviewerDb,pendingReview));
 assert.equal((await getDoc(doc(reviewerDb,pendingReview))).exists(),false);
 await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:false}));
 await assertFails(getDoc(doc(reviewerDb,target)));
 await assertFails(getDoc(own));
 await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:true}));
 const tab=await mail.context().newPage();
 await tab.goto(origin);await see(tab,'承認と端末の確認が完了しました');
 await assertFails(deleteDoc(doc(reviewerDb,target)));
 console.log('40C approved');
 const second=await open(390,!!ipad);
 await password(second,email,false);await see(second,'この端末でも使いますか？');
 await click(second,'元の端末で承認する');await click(second,'普段の端末に申請する');await see(second,'番号を確認してください');
 await mail.bringToFront();await see(mail,'端末を追加しますか？');
 assert.equal(await mail.locator('output').innerText(),await second.locator('output').innerText());
 await click(mail,'心当たりがない・断る');await see(second,'この端末でも使いますか？');
 await mail.getByRole('dialog',{name:'端末の申請'}).waitFor({state:'hidden'});
 await click(second,'元の端末で承認する');await click(second,'普段の端末に申請する');await see(second,'番号を確認してください');
 await mail.bringToFront();await see(mail,'端末を追加しますか？');
 const approvedAt=performance.now();
 await click(mail,'許可する');
 await second.bringToFront();
 await see(second,'端末の確認が完了しました');
 console.log('automatic same-account device approval',Math.round(performance.now()-approvedAt),'ms');
 await second.reload();await see(second,'端末の確認が完了しました');await roundtrip(second);
 await click(mail,'個チャ');await mail.locator('[data-room^="dm/"]').waitFor();
 const room=await mail.locator('[data-room]').getAttribute('data-room');
 await mail.evaluate(async room=>{
  const db=await new Promise(resolve=>{const r=indexedDB.open('covo-40g');r.onsuccess=()=>resolve(r.result)});
  const scope=await new Promise(resolve=>{const r=db.transaction('vault').objectStore('vault').getAllKeys();r.onsuccess=()=>resolve(r.result.find(k=>k.includes(room)))});
  await window.lab.prepare(scope,'交換前の保留');db.close();
 },room);
 await click(mail,'サーバー');
 await mail.locator('[data-room^="expiry/"]').waitFor();
 const originals=await mail.evaluate(async()=>Promise.all(['red','blue','green','yellow','purple'].map(async color=>{
  const c=document.createElement('canvas'),ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,300,150);
  const blob=await new Promise(resolve=>c.toBlob(resolve));
  return [...new Uint8Array(await blob.arrayBuffer())];
 })));
 await mail.getByLabel('画像を選択').setInputFiles(originals.map((v,i)=>({name:'photo'+i+'.png',mimeType:'image/png',buffer:Buffer.from(v)})));
 await see(mail,'画像を送信（5枚）');
 await mail.context().setOffline(true);
 await click(second,'個チャ');await second.fill('input[aria-label=メッセージ]','切断中');await click(second,'送信');await see(second,'受信 切断中');
 const alternative=await open(360);await password(alternative,email,false);
 await alternative.getByText('登録済みの端末を交換する').click();await alternative.locator('[data-replace-device-slot="1"]').click();await alternative.getByRole('button',{name:'交換をCovo運営に頼む'}).click();await see(alternative,'入れ替えの確認中です');
 await alternative.setViewportSize({width:320,height:568});
 assert.ok(await alternative.evaluate(()=>document.documentElement.scrollWidth<=innerWidth&&document.documentElement.scrollHeight<=innerHeight));
 await click(reviewer,'端末の申請を確認');await see(reviewer,'端末を交換しますか？');
 assert.equal(await reviewer.locator('output').innerText(),await alternative.locator('output').innerText());
 const visibility=state=>alternative.evaluate(value=>{
  Object.defineProperty(document,'visibilityState',{value,configurable:true});
  document.dispatchEvent(new Event('visibilitychange'));
 },state);
 await visibility('hidden');
 await click(reviewer,'許可する');await see(reviewer,'許可しました');
 await visibility('visible');
 await see(alternative,'端末の確認が完了しました');
 await alternative.reload();await see(alternative,'端末の確認が完了しました');
 await roundtrip(alternative);
 await mail.context().setOffline(false);await mail.reload();await see(mail,'確認して再送');await see(mail,'受信 切断中');
 assert.equal(await mail.getByText('受信 切断中',{exact:true}).count(),1);
 assert.equal(await mail.locator('[data-room]').getAttribute('data-room'),room);
 assert.equal(await mail.getByText('受信 交換前の保留',{exact:true}).count(),0);
 await click(mail,'確認して再送');await see(mail,'受信 交換前の保留');
 await mail.reload();await see(mail,'受信 交換前の保留');
 assert.equal(await mail.getByText('受信 交換前の保留',{exact:true}).count(),1);
 await click(mail,'サーバー');host.interrupt();await click(mail,'添付を確認して再送（5枚）');
 await mail.getByText(/画像の送信が中断/).waitFor();
 await mail.reload();await see(mail,'受信 交換前の保留');await click(mail,'サーバー');await click(mail,'添付を確認して再送（5枚）');
 await mail.waitForFunction(()=>!document.body.textContent.includes('添付を確認して再送')&&!document.querySelector('form button').disabled);
 assert.equal(await mail.getByText(/会話を開けません/).count(),0);
 await host.verifyAlbum(originals);
 console.log('same room, offline gap, album and confirmed retry OK');
 await roundtrip(mail);
 await click(second,'個チャ');await second.getByText(/会話を開けません/).waitFor();
 await second.reload();await see(second,'この端末の利用は終了しました');
 assert.equal(await second.locator('[data-room]').count(),0);
 await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:false}));
 await assertFails(getDoc(doc(user,'secondDevice/'+uid)));
 await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),'reviewers/'+localId),{active:true}));
 console.log('trusted device and administrator pairing, reload and obsolete approval rejected');
 await env.withSecurityRulesDisabled(async c=>updateDoc(doc(c.firestore(),target),{signature:'A'.repeat(86)}));
 await mail.reload();await see(mail,'承認を確認できません');
 await click(mail,'ログアウト');await see(tab,'ログイン');
 await api(admin+'update',{localId:uid,disableUser:true});
 const collision=await open();
 await password(collision,email);await collision.getByText(/旧版で使われていました|すでに登録されています/).waitFor();
 if(await collision.getByText('すでにアカウントをお持ちの方').count())await click(collision,'すでにアカウントをお持ちの方');await password(collision,email,false);
 await collision.getByText(/旧版で使われていました|すでに登録されています/).waitFor();
 const oldGoogleId=await account('another@example.com');
 await api(admin+'update',{localId:oldGoogleId,disableUser:true});
 const reused=await open();
 await see(reused,'ログイン');
 assert.equal(await reused.evaluate(()=>window.mockGoogle('another@example.com').then(()=>false,e=>e.code)),'auth/user-disabled');
 await password(reused,'another@example.com');
 await reused.getByText(/旧版で使われていました|すでに登録されています/).waitFor();
 assert.equal(await account('another@example.com'),oldGoogleId);
 console.log('40C disabled Google collision rejected');
 }
 }
 }
 const candidate=await build({jsx:'automatic',entryPoints:['start.ts'],write:false,format:'esm',bundle:true,minify:true,define:{LOCAL:'false',TRUSTED_PIN:JSON.stringify(pin)}});
 assert.doesNotMatch(candidate.outputFiles[0].text,/mockGoogle|demo-covo-40b|ai-studio-applet|covo-security-api|127\.0\.0\.1:9097/);
 console.log('40C dry build',candidate.outputFiles[0].contents.length);
 console.log('40C checks passed',js.length,'bytes, blocked outside hosts',Array.from(new Set(bad)));
} catch(e){
 for(const p of pages)if(!p.isClosed())console.log('state',await p.locator('h1,[role=alert]').allTextContents().catch(()=>[]),full?await p.locator('.covo-app-shell').first().textContent({timeout:500}).then(s=>s.slice(0,300)).catch(()=>''):'');
 throw e;
} finally{await liveTest?.close();await host.close();await ipad?.close();await browser.close();server.close();await env.cleanup()}
