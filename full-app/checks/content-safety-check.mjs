import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {adapted} from '../original-view.mjs';

const markup='<b data-draft-proof>メッセージとプロフィール</b>';
const html='<main data-file-proof>添付の原文</main>';
const svg='<svg xmlns="http://www.w3.org/2000/svg" data-file-proof><title>添付</title></svg>';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwz1sKAAIqAUvrH2RjAAAAAElFTkSuQmCC';
const {outputFiles:[fixture]}=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'tsx',contents:`
  import {renderThread} from '../admission/thread';
  import {recordDmPost} from '../src/utils/recentDm';
  import {UserSearchModal,UserProfilePopout} from '../src/components/ModalsAndPopovers';
  import {createRoot} from 'react-dom/client';
  const markup=${JSON.stringify(markup)};
  const link=location.origin+'/visited?q=1#target';
  const text=markup+' https://example.test/a?q=2 '+link+'。 <a href="https://example.test/attribute">属性</a> javascript:void(0) \`https://example.test/code\`';
  const person={id:'peer',displayName:markup,username:'peer',bio:markup+' '+link,status:'offline'};
  createRoot(document.querySelector('#profile')).render(<UserProfilePopout userId="peer" rect={new DOMRect(24,24,24,24)}
   state={{users:{peer:person},friends:[],servers:[]}} dispatch={()=>{}} onClose={()=>{document.querySelector('#profile').remove()}}/>);
  const files=[
   ['sample.html',new Blob([${JSON.stringify(html)}],{type:'text/html'})],
   ['sample.svg',new Blob([${JSON.stringify(svg)}],{type:'image/svg+xml'})],
   ['sample.png',new Blob([Uint8Array.from(atob('${png}'),char=>char.charCodeAt(0))],{type:'image/png'})],
  ];
  const createObjectURL=URL.createObjectURL.bind(URL);
  window.blobTypes=new Map();
  URL.createObjectURL=blob=>{const url=createObjectURL(blob);window.blobTypes.set(url,blob.type);return url};
  window.cardRequests=[];window.draw=direct=>renderThread(document.querySelector('#chat'),{
   linkCard:async url=>{window.cardRequests.push(url);if(window.failCard)return {};return {image:'data:image/png;base64,${png}',title:markup,description:'紹介'}},
   direct,me:'me',uid:'me',title:'会話',room:String(direct),waiting:false,locked:false,
   observer:new IntersectionObserver(()=>{}), send:async text=>{window.sent=text;return true},
   rows:[{seq:1,id:'raw',name:markup,body:text,read:[],likes:[]},
    {seq:2,id:'video',name:'peer',body:'見て！https://youtube.com/shorts/abcdefghijk?si=test。次はhttps://github.com/openai。',read:[],likes:[]},
    ...files.map(([name,file],i)=>({seq:i+3,id:name,name:'peer',body:name,read:[],likes:[],open:async()=>file}))],
  });
  window.draw(true);
  window.testSearch=()=>{
   const root=document.body.appendChild(document.createElement('div'));
   root.id='fixture-search';
   const ids=['alice','bob','cindy','david','erika','blocked'];
   const users=Object.fromEntries(ids.map(id=>[id,{...person,id,username:id,displayName:'Friend '+id.toUpperCase()}]));
   const friends=ids.map(userId=>({userId,type:userId==='blocked'?'blocked':'friend'}));
   const dmThreads=ids.slice(0,-1).map(userId=>({userId,id:'dm/'+userId}));
   ids.forEach((id,i)=>recordDmPost('me','dm/'+id,i+1));
   window.actions=[];
   createRoot(root).render(<UserSearchModal dispatch={a=>window.actions.push(a)}
    state={{currentUserId:'me',users,friends,dmThreads,dmReadOnViewOnly:true,appMode:'firebase'}}/>);
  };
 `},
 bundle:true,format:'iife',jsx:'automatic',write:false,
 define:{LOCAL:'true',__COVO_AUTH__:JSON.stringify({apiKey:'fixture',projectId:'demo-covo-content'}),
  'import.meta.env':'{}','import.meta.glob':'window.fixtureGlob'},
 plugins:[{name:'production-thread',setup(b){
  b.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},()=>({contents:adapted(),loader:'tsx',
   resolveDir:fileURLToPath(new URL('../../admission/',import.meta.url))}));
 }}],
});
const read=f=>readFileSync(new URL('../../site/'+f,import.meta.url));
const policy=JSON.parse(readFileSync(new URL('../../firebase.json',import.meta.url))).hosting.headers[0].headers
 .find(header=>header.key==='Content-Security-Policy').value;
const listen=createServer((req,res)=>{
 const {pathname}=new URL(req.url,'http://localhost');
 const send=(type,body)=>res.writeHead(200,{'Content-Type':type,'Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff'}).end(body);
 if(pathname==='/')return send('text/html; charset=utf-8','<!doctype html><meta name=viewport content="width=device-width"><link rel=stylesheet href=/shell.css><link rel=stylesheet href=/fixture.css><div id=profile></div><article id=host><div></div><div></div><div id=chat></div></article><script src=/fixture.js></script>');
 if(pathname==='/fixture.js')return send('text/javascript','window.fixtureGlob=()=>({});\n'+fixture.text);
 if(pathname==='/fixture.css')return send('text/css','#host{height:760px;display:flex;flex-direction:column}');
 if(pathname==='/next-push.js')return send('text/javascript',read('next-push.js'));
 if(pathname==='/visited')return send('text/html','<!doctype html><title>Link destination</title>');
 if(/^\/(?:account|shell)\.css$/.test(pathname))return send('text/css',read(pathname.slice(1)));
 if(pathname==='/twemoji-17.svg')return send('image/svg+xml',read('twemoji-17.svg'));
 res.writeHead(404).end();
});
await new Promise(resolve=>listen.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+listen.address().port;
try{
 for(const [engine,options] of [[chromium,{channel:'chrome'}],[webkit,{}]]){
  const browser=await engine.launch(options);
  try{
   const page=await browser.newPage({viewport:{width:1024,height:820},hasTouch:engine===webkit,acceptDownloads:true});
   await page.goto(origin);
   await page.evaluate(async()=>{await navigator.serviceWorker.register('/next-push.js');await navigator.serviceWorker.ready});
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   await page.reload();
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   const popout=page.getByRole('dialog',{name:markup+'のプロフィール'});
   assert.equal(await popout.getByText(markup,{exact:true}).count(),1);
   assert.equal(await popout.locator('[data-draft-proof]').count(),0);
   assert.equal(await popout.getByRole('link').count(),1);
   await page.evaluate(()=>document.querySelector('#profile').remove());
   await page.setViewportSize({width:320,height:740});
   await page.evaluate(()=>window.testSearch());
   const search=page.locator('#fixture-search');
   await search.getByText('@erika',{exact:true}).waitFor();
   assert.deepEqual(await search.getByText(/^@[a-z]+$/).allTextContents(),['@erika','@david','@cindy']);
   await search.getByRole('textbox').fill('a');
   assert.deepEqual(await search.getByText(/^@[a-z]+$/).allTextContents(),['@alice','@david','@erika']);
   await search.getByRole('textbox').fill('friend');
   assert.deepEqual(await search.getByText(/^@[a-z]+$/).allTextContents(),['@alice','@bob','@cindy','@david','@erika']);
   await search.getByRole('textbox').fill('@blocked');
   assert.equal(await search.getByText('@blocked',{exact:true}).count(),0);
   await search.getByRole('textbox').fill('ALI');
   await search.getByText('@alice',{exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>window.actions),[{type:'OPEN_DM_WITH_USER',userId:'alice'},{type:'SET_MODAL',modal:null}]);
   await page.evaluate(()=>document.querySelector('#fixture-search').remove());
   for(const direct of [true,false]){
    if(!direct)await page.evaluate(()=>window.draw(false));
    const log=page.getByRole('log');
    const row=log.locator('#next-raw');
    const video=log.locator('#next-video');
    const cards=video.locator('.covo-link-card');
    await cards.first().waitFor();
    assert.equal(await cards.count(),2);
    assert.equal(await page.evaluate(()=>window.cardRequests.length),direct?0:3);
    assert.equal(await cards.first().locator('a').getAttribute('target'),'_blank');
    await page.setViewportSize({width:390,height:820});
    const activate=async button=>engine===webkit?button.tap():button.click();
    await page.evaluate(()=>window.failCard=true);
    await activate(cards.last().getByRole('button'));
    await cards.last().getByText('画像を取得できませんでした').waitFor();
    await page.evaluate(()=>window.failCard=false);
    await activate(cards.last().getByRole('button',{name:'再試行'}));
    await cards.last().locator('img').waitFor();
    await activate(cards.first().getByRole('button'));
    await cards.first().locator('img').waitFor();
    assert.equal(await cards.first().locator('[data-draft-proof]').count(),0);
    assert.equal(await page.evaluate(()=>window.cardRequests.at(-1)),'https://www.youtube.com/watch?v=abcdefghijk');
    for(const width of [320,390,1024]){
     await page.setViewportSize({width,height:820});
     await video.evaluate((node,b)=>node.closest('.covo-thread-surface').toggleAttribute('data-bubbles',b),direct);
     assert.ok(await video.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
     const form=page.locator('form.covo-composer');
     const controls=()=>form.evaluate(node=>Array.from(node.querySelectorAll('.covo-file-picker,.covo-message-input,.covo-composer-expressions,.covo-send'),el=>el.getBoundingClientRect().bottom));
     const editor=form.locator('textarea.covo-message-input');
     await editor.fill('入力中');
     const before=await controls();
     assert.equal(before.length,4);
     await video.locator('[aria-label="返信を作成"]').evaluate(button=>button.click());
     const cancel=form.getByLabel('返信を取り消す');
     await cancel.waitFor();
     assert.deepEqual(await controls(),before);
     await form.locator('input[type=file]').first().setInputFiles({name:'sample.txt',mimeType:'text/plain',buffer:Buffer.from('test')});
     const remove=form.locator('.covo-draft-attachment-remove');
     await remove.waitFor();
     assert.deepEqual(await controls(),before);
     await cancel.click();
     assert.deepEqual(await controls(),before);
     await remove.click();
     assert.deepEqual(await controls(),before);
     assert.equal(await editor.inputValue(),'入力中');
     await editor.fill('');
    }
    const body=row.locator('.covo-message-body');
    assert.ok((await body.textContent()).startsWith(markup));
    assert.equal(await row.locator('[data-draft-proof]').count(),0);
    assert.deepEqual(await body.getByRole('link').allTextContents(),['https://example.test/a?q=2',origin+'/visited?q=1#target']);
    const link=body.getByRole('link',{name:origin+'/visited?q=1#target'});
    const popup=page.waitForEvent('popup');
    await link.click();
    const destination=await popup;
    await destination.waitForLoadState();
    assert.equal(destination.url(),origin+'/visited?q=1#target');
    assert.deepEqual(await destination.evaluate(()=>[window.opener===null,document.referrer]),[true,'']);
    await destination.close();
    for(const [file,expected] of [['sample.html',html],['sample.svg',svg]]){
     const card=log.locator('[data-id="'+file+'"]');
     await card.getByRole('button',{name:'プレビュー '+file}).click();
     assert.equal(await card.locator('pre').textContent(),expected);
     assert.equal(await card.locator('[data-file-proof],iframe,object,embed').count(),0);
     assert.equal(await card.getByRole('link',{name:'保存する'}).evaluate(a=>window.blobTypes.get(a.href)),'application/octet-stream');
     const download=page.waitForEvent('download');
     await card.getByRole('link',{name:'保存する'}).click();
     const saved=await download;
     assert.equal(saved.suggestedFilename(),file);
     assert.equal(readFileSync(await saved.path(),'utf8'),expected);
    }
    await log.getByRole('button',{name:'プレビュー sample.png'}).locator('img').waitFor();
    await log.getByRole('button',{name:'プレビュー sample.png'}).click();
    const photo=page.getByRole('dialog',{name:'sample.png'});
    await photo.getByRole('button',{name:'プレビューを閉じる'}).click();
    await photo.waitFor({state:'hidden'});
   }
   const plain=page.locator('.covo-composer textarea');
   const hasRichSelection=await plain.evaluate(field=>typeof field.getRootNode().getSelection==='function');
   if(hasRichSelection){
    await plain.evaluate(field=>field.dispatchEvent(new CustomEvent('covo-draft-emoji',{detail:{emoji:'😀',inserted:false}})));
    const rich=page.locator('[data-covo-rich-draft]');
    await rich.waitFor();
    await rich.evaluate((field,markup)=>{
     const paste=new DataTransfer();
     paste.setData('text/html',markup);
     paste.setData('text/plain',markup);
     field.dispatchEvent(new ClipboardEvent('paste',{clipboardData:paste,bubbles:true,cancelable:true}));
    },markup);
    assert.equal(await rich.locator('[data-draft-proof]').count(),0);
    assert.ok((await rich.textContent()).includes(markup));
    assert.equal(await rich.evaluate(field=>field.dispatchEvent(new InputEvent('beforeinput',{
     inputType:'insertFromPaste',data:'別の入力',bubbles:true,cancelable:true
    }))),false);
   }else{
    await plain.fill(markup);
    assert.equal(await plain.inputValue(),markup);
   }
   console.log(browser.version()+': literal message/profile markup, safe links, code attachments, image preview, downloads and an active Service Worker');
  }finally{await browser.close()}
 }
}finally{await new Promise(resolve=>listen.close(resolve))}
