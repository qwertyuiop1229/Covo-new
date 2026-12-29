import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const read=f=>readFileSync(new URL('../../'+f,import.meta.url));
const headers=Object.fromEntries(JSON.parse(read('firebase.json')).hosting.headers[0].headers.map(({key,value})=>[key,value]));
const scripts=headers['Content-Security-Policy'].split(';').find(value=>value.trimStart().startsWith('script-src '));
assert.ok(scripts&&!/unsafe-inline|unsafe-eval/.test(scripts),'Hosting disallows inline script and eval');
const origin='https://covo-talk.web.app';
const hosting=process.env.COVO_HOSTING_PREVIEW??origin;
assert.ok(hosting===origin||/^https:\/\/covo-talk--[a-z0-9-]+\.web\.app$/.test(hosting),'Expected a Covo Hosting URL');
const cache=new Map(),legacy=process.argv.includes('--legacy');
async function asset(path){
 if(!cache.has(path)){
  if(legacy){
   assert.ok(/^[\w.-]+$/.test(path));
   const data=readFileSync(process.env.LOCALAPPDATA+'/Covo-dev-tools/next-10a-before/'+path);
   if(path==='start.js')assert.equal((await import('node:crypto')).createHash('sha256').update(data).digest('hex'),'e29167d188a8532b44a5f14285c446b4844a76947364b24364705d812c510b10');
   cache.set(path,data);
   return data;
  }
  const response=await fetch(hosting+'/'+path,{redirect:'error'});
  assert.equal(response.status,200,path);
  assert.equal(response.headers.get('content-security-policy'),headers['Content-Security-Policy'],path);
  const expectedCache=/^(?:app-[A-Z0-9]{8}\.js|(?:admission|welcome|login|account|shell)\.css|covo-splash-mark\.png|start\.js)$/.test(path)?'private, max-age=604800, immutable':'no-store';
  assert.equal(response.headers.get('cache-control'),expectedCache,path);
  cache.set(path,Buffer.from(await response.arrayBuffer()));
 }
 return cache.get(path);
}
const labelsRevealChat=text=>/チャットとコミュニティ|ダイレクトメッセージ/.test(text);
const browser=await chromium.launch();
try{
 for(const width of [320,390,1280]){
  const context=await browser.newContext({serviceWorkers:"block",viewport:{width,height:width===320?568:800}});
  const page=await context.newPage();
  const errors=[],external=new Set(),scripts=new Set();
  page.on('request',request=>{if(request.resourceType()==='script')scripts.add(new URL(request.url()).pathname)});
  page.on('pageerror',e=>errors.push(e.message.slice(0,95)));
  const next=await page.context().newPage();
  await page.context().route('**/*',async r=>{
   const url=new URL(r.request().url());
   if(url.origin!==origin){external.add(url.hostname);return r.abort()}
   if(url.pathname==='/__/firebase/init.json')return r.fulfill({json:{projectId:'covo-talk',apiKey:'test-only',authDomain:'covo-talk.firebaseapp.com'}});
   const file=url.pathname.slice(1)||'index.html';
   if(!/^[\w.-]+$/.test(file))return r.abort();
   return r.fulfill({headers,contentType:({'js':'text/javascript','css':'text/css','html':'text/html; charset=utf-8','png':'image/png'})[file.split('.').at(-1)],body:r.request().frame().page()===page?await asset(file):read('site/'+file)});
  });
  await page.goto(origin);
  try{
   await page.getByRole('button').first().waitFor({timeout:7000});
   const labels=await page.getByRole('button').allTextContents();
   console.log('deployed',width,labels.slice(0,5));
   next.on('pageerror',e=>errors.push(e.message.slice(0,95)));
   await next.goto(origin);
   await next.getByRole('button',{name:'アカウントを作成する'}).waitFor({timeout:7000});
   await page.bringToFront();
   assert.deepEqual(await page.getByRole('button').allTextContents(),labels);
   assert.ok(await next.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  }
  finally{console.log('release login',width,errors,[...external])}
  assert.deepEqual(errors,[]);
  if(!legacy){
   assert.ok(!labelsRevealChat(await page.locator('body').innerText()));
   for(const file of scripts)if(file.endsWith('.js')){
    const bytes=await asset(file.slice(1));
    assert.ok(bytes.equals(read('site'+file)));
    const source=bytes.toString().replace(/\\u([0-9a-f]{4})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
    assert.doesNotMatch(source,/通報センター|サーバー設定|ダイレクトメッセージ|チャットに戻る|新着メッセージ/);
   }
   for(const file of ['workspace.js','operator.js','app-RSL6KESG.js','app-JDUKSFRO.js']){
    const response=await fetch(hosting+'/'+file,{redirect:'error'});
    assert.equal(response.status,404,file);
    assert.equal(response.headers.get('cache-control'),'no-store',file);
   }
  }
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.context().close();
 }
if(!legacy)assert.ok(cache.get('start.js').equals(read('site/start.js')));
else assert.match(cache.get('start.js').toString(),/\{enter:\w+\}=await import\(\w+\);\w+\(\)&&await \w+\([\w$]+(?:,[\w$]+){6}\)/);
console.log('public assets', [...cache.keys()],await import('node:crypto').then(m=>m.createHash('sha256').update(cache.get('start.js')).digest('hex')));
}finally{await browser.close()}
