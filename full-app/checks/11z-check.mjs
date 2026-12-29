import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright';
import {createGate} from '../../legacy-covo/compat/scripts/pages-gate.mjs';
import {adapted} from '../original-view.mjs';
import {importLegacyExport} from '../import-legacy-export.ts';
import {createLegacyArchiveTrial} from '../legacy-archive-trial.mjs';

export async function check11z({store,room,channel,legacyInvite,accounts,call,now,legacyServer}){
 const legacyChannel='private',source={server:legacyServer,channel:legacyChannel,uid:'old-owner'};
 const archive=await createLegacyArchiveTrial({target:'test',store,
  key:await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])});
 const browserEntry=`
  import {renderThread} from '../admission/thread';
  import {createRoot} from 'react-dom/client';
  import {LegacyChannelExport} from '../src/components/LegacyChannelExport';
  import {exportLegacyChannel} from '../src/crypto/legacyChannelExport';
  const config=JSON.parse(document.querySelector('#trial').textContent);
  const read=async(path,signal)=>{
   const response=await fetch(path,{signal,cache:'no-store'});
   if(!response.ok)throw Error('access');
   return response;
  };
  if(location.pathname==='/export'){
   const save=signal=>{
    const time=config.now,files=[
     {id:'good',name:'試験.txt',bytes:4,expiresAt:time+600000},
     {id:'expired',name:'期限切れ.txt',bytes:4,expiresAt:time-1},
     {id:'missing',name:'欠損.txt',bytes:4,expiresAt:time+600000}];
    const lines=[
     {id:'first',author:'old-owner',text:'移行済みの本文',files,confirmedAt:time-2000},
     {id:'reply',author:'old-owner',text:'移行済みの返信',files:[],replyTo:'first',confirmedAt:time-1000}];
    return exportLegacyChannel(config.source,lines,async file=>{
     if(file.id!=='good')throw Error('missing');
     return new Uint8Array([67,79,86,79]).buffer;
    },signal,time);
   };
   createRoot(document.querySelector('#export')).render(<LegacyChannelExport save={save}/>);
  } else {
   const uid=new URLSearchParams(location.search).get('uid')??'owner';
   renderThread(document.querySelector('#log'),{uid,room:config.channel,direct:false,me:uid,title:'一般',rows:[],
    locked:false,waiting:false,observer:new IntersectionObserver(()=>{}),
    archive:{
     read:async signal=>(await read('/history?uid='+uid,signal)).json(),
     download:async(post,file,signal)=>(await read('/attachment?'+new URLSearchParams({uid,post,file}),signal)).blob()
    }
   });
  }
 `;
 const browserScript=(await build({stdin:{contents:browserEntry,loader:'tsx',resolveDir:fileURLToPath(new URL('..',import.meta.url))},
  bundle:true,write:false,jsx:'automatic',define:{LOCAL:'true'},plugins:[{name:'trial-chat',setup(build){
   build.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},()=>({contents:adapted(),loader:'tsx',resolveDir:fileURLToPath(new URL('../../admission',import.meta.url))}));
  }}]})).outputFiles[0].text;
 const css=readFileSync(new URL('../../site/account.css',import.meta.url));
 const config=JSON.stringify({source,channel,now}).replaceAll('<','\\u003c');
 const server=createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://127.0.0.1');
   const uid=url.searchParams.get('uid')??'owner';
   if(!['owner','staff','timeout'].includes(uid))return res.writeHead(404).end();
   const session={uid,at:100,parent:uid,device:uid,pub:'test',parentPub:'test'};
   if(url.pathname==='/history'){
    const lines=await archive.history(session,room,channel);
    return res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(lines));
   }
   if(url.pathname==='/attachment'){
    const bytes=await archive.download(session,room,channel,url.searchParams.get('post'),url.searchParams.get('file'));
    return bytes?res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'}).end(bytes):res.writeHead(404).end();
   }
   if(url.pathname==='/entry.js')return res.writeHead(200,{'Content-Type':'text/javascript'}).end(browserScript);
   if(url.pathname==='/account.css')return res.writeHead(200,{'Content-Type':'text/css'}).end(css);
   return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end('<meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><link rel=stylesheet href=/account.css><article style="height:100dvh;display:flex;flex-direction:column"><div></div><div></div><div id=log></div></article><div id=export></div><script type=application/json id=trial>'+config+'</script><script src=/entry.js></script>');
  }catch(error){console.error(error);if(!res.headersSent)res.writeHead(500);res.end()}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 let browser;
 try{
  const origin='http://127.0.0.1:'+server.address().port;
  const oldOrigin='https://covo-talk.pages.dev';
  const gate=createGate({origin:oldOrigin,legacyInviteDestination:origin,files:{}});
  for(const path of ['/?invite=','/invite/']){
   const response=await gate.fetch(new Request(oldOrigin+path+legacyInvite),{});
   assert.equal(response.status,302);
   assert.equal(response.headers.get('referrer-policy'),'no-referrer');
   assert.equal(response.headers.get('cache-control'),'private, no-store');
   const redirected=new URL(response.headers.get('location'));
   assert.equal(redirected.origin,origin);
   assert.equal(redirected.hash,'#talk');
   assert.equal((await call('guest2','sharePreview',{code:redirected.searchParams.get('invite')})).preview.serverId,room);
  }
  assert.equal((await gate.fetch(new Request(oldOrigin+'/invite/invalid%2Fcode'),{})).status,404);
  assert.equal((await gate.fetch(new Request(oldOrigin+'/?invite='+legacyInvite,{method:'POST'}),{})).status,405);
  assert.equal(await (await gate.fetch(new Request(oldOrigin+'/'),{ASSETS:{fetch:()=>new Response('public landing')}})).text(),'public landing');
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width:390,height:844}});
  await page.goto(origin+'/export');
  await page.getByRole('button',{name:'移行用の履歴を書き出す'}).click();
  await page.getByRole('button',{name:'暗号化して書き出す'}).click();
  const code=await page.getByLabel('開くためのコード').inputValue();
  const file=page.waitForEvent('download');
  await page.getByRole('link',{name:'書き出しファイルを保存'}).click();
  const pack=new Blob([readFileSync(await (await file).path())]);
  assert.ok(!(await pack.text()).includes('移行済みの本文'));
  const options={file:pack,code,source,room,channel,accounts,archive};
  await assert.rejects(importLegacyExport({...options,source:{...source,channel:'other'}}));
  await assert.rejects(importLegacyExport({...options,code:'A'.repeat(43)}));
  assert.deepEqual(await importLegacyExport(options),{messages:2,encryptedWithoutExport:0,files:1,expired:1,missing:1});

  await page.goto(origin);
  await page.getByRole('button',{name:'移行した履歴'}).click();
  const view=page.getByRole('dialog',{name:'移行した履歴'});
  await view.getByText('移行済みの返信',{exact:true}).waitFor();
  assert.equal(await view.getByText('移行済みの本文',{exact:true}).count(),2);
  await view.getByText('期限切れ.txt（期限切れ）').waitFor();
  await view.getByText('欠損.txt（取得できませんでした）').waitFor();
  assert.ok(await view.evaluate(element=>element.scrollWidth<=element.clientWidth));
  const complete=page.waitForEvent('download');
  await view.getByRole('button',{name:'試験.txt を保存'}).click();
  assert.equal(readFileSync(await (await complete).path()).toString(),'COVO');
  await page.goto(origin+'/?uid=staff');
  await page.getByRole('button',{name:'移行した履歴'}).click();
  await page.getByText('閲覧できる移行履歴はありません。').waitFor();
  assert.equal((await page.request.get(origin+'/attachment?uid=staff&post=first&file=good')).status(),404);
  console.log('11Z: old-device export, read-only chat history, original attachment bytes and edge invite redirect passed');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve))}
}
