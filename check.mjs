import {paths} from './admission/assets.mjs';
import assert from 'node:assert/strict';
import {initializeTestEnvironment, assertFails} from '@firebase/rules-unit-testing';
import {doc,getDoc,setDoc} from 'firebase/firestore';
import {get,ref,set} from 'firebase/database';
import {readFileSync, readdirSync} from 'node:fs';
import {chromium} from 'playwright';
import {createServer} from 'node:http';

const load=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const envConfig=JSON.parse(load('environment.json'));
assert.equal(envConfig.projectId,'covo-talk');
assert.equal(envConfig.origin,'https://covo-talk.web.app');
assert.equal(envConfig.authDomain,'covo-talk.firebaseapp.com');
assert.equal(envConfig.databaseURL,'https://covo-talk-default-rtdb.asia-southeast1.firebasedatabase.app');
assert.equal(envConfig.phase,'direct');
assert.equal(envConfig.signups,true);
const config=JSON.parse(load('firebase.json'));
assert.equal(config.hosting.site,'covo-talk');
assert.equal(config.hosting.public,'site');
assert.equal(config.database.instance,'covo-talk-default-rtdb');
assert.equal(config.firestore.database,'(default)');
assert.equal(config.firestore.rules,'admission/firestore.rules');
assert.equal(config.database.rules,'database.rules.json');
assert.equal(config.firestore.database,envConfig.databaseId);
assert.deepEqual(Object.keys(config.hosting).sort(),['headers','ignore','public','site']);
const entries=readdirSync(new URL('site/',import.meta.url),{withFileTypes:true});
assert.ok(entries.every(entry=>entry.isFile()));
const files=entries.map(e=>e.name).sort();
const full=process.argv.includes('--full');
const chunks=full?Object.keys(await (await import('./full-app/candidate.mjs')).candidate(load('admission/reviewer.pub').trim())).filter(name=>/^app-[A-Z0-9]{8}\.js$/.test(name)):[];
assert.deepEqual(files,[...chunks,...(full?['pdf-5.4.624.js','pdf-worker-5.4.624.js','shell.css','apple-touch-icon.png','pwa-192x192.png','pwa-512x512.png','pwa-maskable-512x512.png','manifest.webmanifest','release.json']:[]),'account.css','admission.css','admission.html','covo-splash-mark.png','covo.png','firebase-messaging-sw.js','next-push.js','index.html','login.css','setup.html','setup.js','start.js','welcome.css',...paths].sort());
const live=process.argv.includes('--live');
if (!live) {
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8793');
  assert.equal(process.env.FIREBASE_DATABASE_EMULATOR_HOST,'127.0.0.1:9903');
  const env=await initializeTestEnvironment({projectId:'demo-covo-40b',
    firestore:{rules:load('admission/firestore.rules')}, database:{rules:load('database.rules.json')}});
  try{
    for(const c of [env.unauthenticatedContext(),env.authenticatedContext('old',{email_verified:true})]){
      const f=doc(c.firestore(),'users/old');
      const r=ref(c.database(),'artifacts/old');
      await assertFails(getDoc(f)); await assertFails(setDoc(f,{id:1}));
      await assertFails(get(r)); await assertFails(set(r,1));
    }
  }finally{await env.cleanup()}
}
const server=createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const name=pathname==='/'?'index.html':pathname.slice(1);
  if(!files.includes(name)){res.writeHead(404).end();return}
  for(const {key,value} of config.hosting.headers[0].headers)res.setHeader(key,value);
  res.setHeader('Content-Type',name.endsWith('.js')?'application/javascript':name.endsWith('.png')?'image/png':name.endsWith('.css')?'text/css':'text/html');
  res.end(readFileSync(new URL('site/'+name,import.meta.url)));
});
if(!live)await new Promise(done=>server.listen(0,'127.0.0.1',done));
const origin=live?envConfig.origin:'http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch();
try{
  for(const [width,height,colorScheme] of [[320,568,'light'],[390,844,'dark'],[1280,720,'dark']]){
    const page=await browser.newPage({viewport:{width,height},colorScheme});
    const external=[];
    page.on('request',r=>{if(new URL(r.url()).origin!==origin)external.push(r.resourceType())});
    if(!live)await page.route(url=>url.pathname==='/start.js',r=>r.fulfill({body:'',contentType:'application/javascript'}));
    const response=await page.goto(origin);
    if(live)await page.getByRole('button',{name:'アカウントを作成する'}).waitFor({timeout:15000});
    assert.equal(response.status(),200);
    assert.match(response.headers()['content-security-policy'],/default-src 'none'/);
    if(process.argv.includes('--full'))assert.equal(await page.locator('main > a[href*="pages.dev"]').count(),0);
    else assert.equal(await page.locator('main > a[href="https://covo-talk.pages.dev/"]').getAttribute('href'),'https://covo-talk.pages.dev/');
    if(full){
      if(!live)await page.getByRole('status',{name:'Covoを開いています'}).waitFor();
      assert.equal(await page.evaluate(async()=>{
        const icon=new Image();
        icon.src=document.querySelector('link[rel="icon"]').href;
        await icon.decode();
        return icon.naturalWidth;
      }),192);
    }else assert.ok(await page.evaluate(()=>document.images[0].naturalWidth>0));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(!live)assert.deepEqual(external,[]);
    await page.close();
  }
  if(live){
    const setup=await browser.newPage({viewport:{width:320,height:568}});
    await setup.goto(origin+'/setup.html');
    await setup.getByRole('button',{name:'Googleで本人確認'}).waitFor({timeout:12000});
    assert.ok(await setup.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.equal(await (await fetch(origin+'/setup.js')).text(),load('site/setup.js'));
    await setup.goto(origin+'/admission.html');
    await setup.getByRole('button',{name:'Googleで続ける'}).waitFor({timeout:12000});
    assert.equal(await setup.getByText('アカウントを作成する').count(),1);
    assert.equal(await (await fetch(origin+'/start.js')).text(),load('site/start.js'));
    for(const name of chunks)assert.equal(await (await fetch(origin+'/'+name)).text(),load('site/'+name),name);
    await setup.close();
  }
  if(live)for(const path of ['/runtime-config.js','/auth-desktop.html','/_worker.js','/firebase.json','/src/App.tsx','/recovery.html']){
    const response=await fetch(origin+path);
    await response.body?.cancel();
    assert.equal(response.status,404,path);
  }
  console.log('40B checks passed', origin);
}finally{await browser.close();server.close()}
