// Run after npm run build. All data is synthetic and stays on this PC.
import {chromium,webkit} from 'playwright';
import {build} from 'esbuild';
import {adapted} from '../full-app/original-view.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const temp=mkdtempSync(join(tmpdir(),'covo-attachment-'));
const bundle=await build({plugins:[{name:'thread',setup(b){b.onLoad({filter:/thread\.tsx$/},()=>({contents:adapted(),resolveDir:import.meta.dirname,loader:'tsx'}))}}],stdin:{resolveDir:import.meta.dirname,loader:'tsx',contents:`
 import {renderThread} from './thread';
 window.renderThread=renderThread;
 import {load} from './display';
 window.bubbles=()=>{const prefs=load("qa");localStorage.setItem("next-display/qa",JSON.stringify({...prefs,appSettings:{...prefs.appSettings,bubbleMessageMode:true}}))};
 import {createRoot} from 'react-dom/client';
 import {AttachmentFile,Outgoing} from './AttachmentFile';
 import {createAttachmentThumbnail} from '../src/utils/attachmentMedia';
 import {attachmentPreviewType} from '../src/utils/attachmentPreview';
 const root=createRoot(document.querySelector('main'));
 window.draw=async(name,base64,bubbles)=>{
   const file=new File([Uint8Array.from(atob(base64),x=>x.charCodeAt(0))],name,{type:attachmentPreviewType(name)?.mime});
   const cover=await createAttachmentThumbnail(file,new AbortController().signal);
   window.opens=0;
   root.render(<div key={name+bubbles}>
    <AttachmentFile poster={cover?async()=>cover:undefined} bubbles={bubbles} row={{body:name,bytes:file.size,open:async()=>{window.opens++;return file},thumbnail:cover?async()=>cover:undefined}}/>
    <Outgoing file={file} percent={53}/>
   </div>);
   return cover?.size;
 };
`},jsx:'automatic',bundle:true,write:false});
const browser=await chromium.launch();
try{
 const documentPage=await browser.newPage();
 await documentPage.setContent('<div style="break-after:page">First</div>Second');
 const pdf=await documentPage.pdf();
 await documentPage.close();
 const safari=process.argv.includes('--webkit')?await webkit.launch():undefined;
 try{
 const page=await (safari??browser).newPage({hasTouch:true});
 const errors=[],requests=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.setDefaultTimeout(4500);
 await page.route('**/*',route=>{
  if(route.request().url().startsWith('blob:'))return route.continue();
  const file=new URL(route.request().url()).pathname.slice(1);
  requests.push(file);
  if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/account.css"><main style="padding:12px"></main>'});
  assert.ok(['account.css','pdf-5.4.624.js','pdf-worker-5.4.624.js'].includes(file),file);
  return route.fulfill({path:'site/'+file});
 });

 await page.goto('https://test.invalid/');
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 async function draw(name,data,bubble=true){
  const result=await page.evaluate(args=>window.draw(...args),[name,data.toString('base64'),bubble]);
  await page.getByRole('progressbar',{name:'送信中 '+name}).waitFor();
  assert.equal(await page.evaluate(()=>window.opens),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  return result;
 }
 const click=()=>page.locator('.cf-file button[aria-label^="プレビュー"]').first().tap();
 for(const width of [375,1280]){
  await page.setViewportSize({width,height:680});
  await draw('資料'.repeat(45)+'.zip',Buffer.from('file'),width===375);
  assert.equal(await page.locator('[aria-label^="プレビュー"]').count(),0);
  const download=page.waitForEvent('download',{timeout:10000}).catch(()=>null);
  await page.locator('.cf-card button').first().click();await download;
  await draw('メモ.txt',Buffer.from('<script>test</script>'),width===375);
  await click();await page.getByText('<script>test</script>').waitFor();
  await page.getByRole('button',{name:'閉じる'}).click();
  assert.equal(requests.some(x=>x.includes('pdf')),width!==375);
  await draw('資料.pdf',pdf,width===375);
  for(let attempt=0;attempt<2;attempt++){
   await click();await page.locator('canvas').waitFor();
   await page.getByRole('button',{name:'次のページ'}).tap();
   await page.getByText('2 / 2').waitFor();
   await page.getByRole('button',{name:'拡大'}).tap();
   await page.getByText('125%').waitFor();
   await page.locator('canvas').waitFor();
   assert.ok(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
   await page.getByRole('button',{name:'閉じる'}).click();
  }
  assert.equal(await page.evaluate(()=>window.opens),1);
  console.log('Document zoom / touch / downloads',width);
 }
 if(safari){
  await page.setViewportSize({width:390,height:780});
  await page.evaluate(()=>{
   document.body.innerHTML='<article style="height:100dvh"><h2></h2><div></div><div id="log"></div></article>';
   Object.defineProperty(navigator,'userAgent',{value:'iPhone OS 17_0 like Mac OS X'});
   window.received=0;
   window.renderThread(document.querySelector('#log'),{direct:true,title:'添付',uid:'qa',me:'qa',room:'files',waiting:false,locked:false,
    observer:new IntersectionObserver(()=>{}),rows:[{id:'z',body:'sample.mp4',name:'qa',mine:true,seq:1,read:[],likes:[],bytes:5,
     open:async(signal,report)=>{
      window.received++;
      await new Promise(res=>window.gotData=()=>{report(.6);res()});
      return new Blob(['video']);
     }}]});
  });
  const target=page.locator('.cf-film video[controls]');
  await target.waitFor();
  await page.waitForFunction(()=>window.received===1);
  const rect=await target.boundingBox();
  await target.dispatchEvent('pointerdown',{pointerId:3,pointerType:'touch',isPrimary:true,clientX:rect.x+20,clientY:rect.y+20,composed:true});
  const save=page.getByText('添付ファイルをダウンロード',{exact:true});
  await save.waitFor();
  await target.dispatchEvent('pointerup',{pointerId:3,pointerType:'touch',isPrimary:true,composed:true});
  await save.tap();
  await page.locator('.cf-film .cf-transfer').waitFor();
  const download=page.waitForEvent('download');
  await page.evaluate(()=>window.gotData());
  assert.equal((await download).suggestedFilename(),'sample.mp4');
  assert.equal(await page.evaluate(()=>window.received),1);
  console.log('WebKit long press during pending video reuses one download');
 }
 if(!safari){
 for(const ext of ['webm','mp4','mov','mp3','wav','m4a','aac','ogg','opus']){
  const video=['webm','mp4','mov'].includes(ext),name='sample.'+ext;
  const path=join(temp,name);
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i',video?'testsrc2=size=320x180:rate=12':'sine=frequency=250','-t','1',...(video?['-c:v',ext==='webm'?'libvpx':'libx264']:[]),path],{windowsHide:true});
  const cover=await draw(name,readFileSync(path));
  await click();
  const player=page.locator(video?'.cf-film video':'audio');
  await page.waitForFunction(video=>document.querySelector(video?'.cf-film video':'audio')?.currentTime>0,video).catch(async()=>{throw Error(name+' '+JSON.stringify(await player.evaluate(e=>[e.readyState,e.paused,e.currentTime,e.error?.message,e.controls]))+errors.join(' '))});
  assert.equal(await player.evaluate(el=>el.controls),true);
  if(video){
   assert.ok(cover>0);
   await player.evaluate(e=>e.pause());
   await player.evaluate(el=>el.requestFullscreen());
   await page.locator('.cf-layer:popover-open').waitFor();
   assert.ok(await player.evaluate(el=>{
    const rect=el.getBoundingClientRect(),bar=el.parentElement.querySelector('.cf-film-title').getBoundingClientRect();
    return document.fullscreenElement===el&&rect.width===innerWidth&&rect.height===innerHeight&&bar.bottom<innerHeight/2&&bar.left>=0&&bar.right<=innerWidth;
   }));
   await page.evaluate(()=>document.exitFullscreen());
  }
  assert.equal(await page.evaluate(()=>window.opens),1);
  console.log(name,'playback OK',cover??'');
 }
 const gif=join(temp,'animation.gif');
 execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc=size=130x60:rate=8','-t','1',gif],{windowsHide:true});
 await page.setViewportSize({width:375,height:780});
 await page.evaluate(([animation,video])=>{
  window.bubbles();
  document.body.innerHTML='<article style="height:100dvh"><h2></h2><div></div><div id="log"></div></article>';
  const decode=raw=>new Blob([Uint8Array.from(atob(raw),x=>x.charCodeAt(0))]);
  const names=['archive.zip','資料.pdf','sample.mp4','animation.gif'];
  window.calls=0;
  const host=document.querySelector('#log');
  const model={direct:true,title:'添付',uid:'qa',me:'qa',room:'files',waiting:false,locked:false,
   observer:new IntersectionObserver(()=>{}),rows:names.map((body,i)=>({id:'f'+i,body,name:'qa',mine:i%2===0,seq:i+1,read:[],likes:[],bytes:28005,
    duration:1,open:async(signal,report)=>{
     if(i===2)window.calls++;
     if(i===0){report(.48);await new Promise(resolve=>window.resumeFile=resolve)}
     return decode(i===3?animation:video);
    }}))};
  window.switchRoom=()=>host.renderThread({...model,room:'empty',rows:[]});
  window.restore=()=>host.renderThread(model);
  window.covers=0;
  window.withCover=()=>host.renderThread({...model,room:'cover',rows:[{...model.rows[2],
   thumbnail:async()=>++window.covers===1?undefined:decode(animation)}]});
  window.renderThread(host,model);
 },[readFileSync(gif).toString('base64'),readFileSync(join(temp,'sample.mp4')).toString('base64')]);
 await page.getByRole('button',{name:'GIFを一時停止'}).tap();
 await page.locator('.cf-still').waitFor();
 await page.getByRole('button',{name:'GIFを再生'}).tap();
 await page.locator('.cf-still').waitFor({state:'hidden'});
 await page.locator('.cf-film video[src]').waitFor();
 await page.locator('.cf-film video').evaluate(e=>e.play());
 await page.locator('.cf-film video').evaluate(e=>{e.pause();e.currentTime=.4});
 await page.locator('.cf-film video').evaluate(e=>e.requestFullscreen());
 await page.locator('.cf-layer:popover-open').waitFor();
 if(process.env.COVO_CAPTURE)await page.screenshot({path:'full-app/results/film-full.png'});
 await page.mouse.move(150,180);
 await page.locator('.cf-film-title').waitFor({state:'hidden'});
 await page.mouse.move(180,200);
 await page.locator('.cf-film-title').waitFor();
 const savedVideo=page.waitForEvent('download',{timeout:10000}).catch(()=>null);
 const rect=await page.locator('.cf-film .cf-save').boundingBox();
 await page.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
 assert.ok(await page.locator('.cf-film video').evaluate(e=>e.paused));
 assert.equal((await savedVideo).suggestedFilename(),'sample.mp4');
 await page.evaluate(()=>document.exitFullscreen());
 assert.ok(await page.locator('.cf-file .cf-save').evaluateAll(els=>els.every(el=>{
  const a=el.getBoundingClientRect(),b=el.querySelector('svg').getBoundingClientRect();
  return Math.abs(a.left+a.width/2-b.left-b.width/2)<1&&Math.abs(a.top+a.height/2-b.top-b.height/2)<1;
 })));
 assert.ok(await page.getByRole('log').evaluate(el=>el.scrollWidth<=el.clientWidth));
 if(process.env.COVO_CAPTURE)await page.screenshot({path:'full-app/results/attachments.png'});
 await page.evaluate(()=>window.switchRoom());
 await page.locator('.cf-film').waitFor({state:'detached'});
 await page.evaluate(()=>window.restore());
 await page.locator('.cf-film video[src]').waitFor();
 assert.equal(await page.evaluate(()=>window.calls),1);
 await page.locator('.cf-film video').evaluate(async e=>{
  if(!e.readyState)await new Promise(resolve=>e.addEventListener('loadedmetadata',resolve,{once:true}));
 });
 assert.ok(await page.locator('.cf-film video').evaluate(e=>e.paused&&Math.abs(e.currentTime-.4)<.1));
 await page.evaluate(()=>window.withCover());
 await page.locator('.cf-film video[poster]:not([src])').waitFor();
 await page.evaluate(()=>window.switchRoom());
 await page.locator('.cf-film').waitFor({state:'detached'});
 await page.evaluate(()=>window.withCover());
 await page.locator('.cf-film video[poster]:not([src])').waitFor();
 assert.deepEqual(await page.evaluate(()=>[window.calls,window.covers]),[1,2]);
 console.log('Thread GIF, inline video, fullscreen, position, delayed thumbnail, cache and alignment OK');
 await page.evaluate(()=>{window.switchRoom();Object.defineProperty(navigator,'userAgent',{value:'iPhone OS 17_0 like Mac OS X'})});
 await page.locator('.cf-film').waitFor({state:'detached'});
 await page.evaluate(()=>window.restore());
 await page.locator('.cf-film video[controls][src]').waitFor();
 assert.equal(await page.locator('.cf-film button,.cf-film .cf-film-title').count(),0);
 assert.equal(await page.locator('.cf-save:visible').count(),0);
 const hold=async locator=>{
  await page.locator('.covo-secure-actions').waitFor({state:'detached'});
  const box=await locator.boundingBox();
  await locator.dispatchEvent('pointerdown',{pointerId:42,pointerType:'touch',isPrimary:true,clientX:box.x+24,clientY:box.y+24,composed:true});
  await page.getByText('添付ファイルをダウンロード',{exact:true}).waitFor();
  await locator.dispatchEvent('pointerup',{pointerId:42,pointerType:'touch',isPrimary:true});
  await page.getByText('添付ファイルをダウンロード',{exact:true}).tap();
 };
 const movie=page.waitForEvent('download',{timeout:10000}).catch(()=>null);
 await hold(page.locator('.cf-film video'));
 assert.equal((await movie).suggestedFilename(),'sample.mp4');
 const zip=page.waitForEvent('download',{timeout:10000}).catch(()=>null);
 await hold(page.locator('.cf-card').first());
 await page.locator('.cf-card [role=progressbar][aria-valuenow="48"]').waitFor();
 await page.locator('.covo-secure-actions').waitFor({state:'detached'});
 if(process.env.COVO_CAPTURE)await page.screenshot({path:'full-app/results/download-progress.png'});
 await page.evaluate(()=>window.resumeFile());
 assert.equal((await zip).suggestedFilename(),'archive.zip');
 await page.locator('.cf-transfer').first().waitFor({state:'detached'});
 console.log('Apple user agent native only, long press, progress and downloads OK');
 }
 assert.deepEqual(errors,[]);
 }finally{await safari?.close()}
}finally{await browser.close();rmSync(temp,{force:true,recursive:true})}
