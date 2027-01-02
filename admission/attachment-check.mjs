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
    <AttachmentFile bubbles={bubbles} row={{body:name,bytes:file.size,open:async()=>{window.opens++;return file},thumbnail:cover?async()=>cover:undefined}}/>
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
  const download=page.waitForEvent('download');
  await page.locator('.cf-save').click();await download;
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
 if(!safari){
 for(const ext of ['webm','mp4','mov','mp3','wav','m4a','aac','ogg','opus']){
  const video=['webm','mp4','mov'].includes(ext),name='sample.'+ext;
  const path=join(temp,name);
  execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i',video?'testsrc2=size=320x180:rate=12':'sine=frequency=250','-t','1',...(video?['-c:v',ext==='webm'?'libvpx':'libx264']:[]),path],{windowsHide:true});
  const cover=await draw(name,readFileSync(path));
  await click();
  const player=page.locator(video?'.cf-film video':'audio');
  await page.waitForFunction(video=>document.querySelector(video?'.cf-film video':'audio')?.currentTime>0,video).catch(async()=>{throw Error(name+' '+await page.locator('.cf-file').innerText())});
  if(video){assert.ok(cover>0);await player.evaluate(e=>e.pause());await click()}
  assert.equal(await page.evaluate(()=>window.opens),1);
  console.log(name,'playback OK',cover??'');
 }
 const gif=join(temp,'animation.gif');
 execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc=size=130x60:rate=8','-t','1',gif],{windowsHide:true});
 await page.setViewportSize({width:375,height:780});
 await page.evaluate(([animation,video])=>{
  document.body.innerHTML='<article style="height:100dvh"><h2></h2><div></div><div id="log"></div></article>';
  const decode=raw=>new Blob([Uint8Array.from(atob(raw),x=>x.charCodeAt(0))]);
  const names=['archive.zip','資料.pdf','sample.mp4','animation.gif'];
  window.renderThread(document.querySelector('#log'),{direct:true,title:'添付',uid:'qa',me:'qa',room:'files',waiting:false,locked:false,
   observer:new IntersectionObserver(()=>{}),rows:names.map((body,i)=>({id:'f'+i,body,name:'qa',mine:i%2===0,seq:i+1,read:[],likes:[],bytes:28005,
    duration:1,open:async()=>decode(i===3?animation:video)}))});
 },[readFileSync(gif).toString('base64'),readFileSync(join(temp,'sample.mp4')).toString('base64')]);
 await page.getByRole('button',{name:'GIFを一時停止'}).tap();
 await page.locator('.cf-still').waitFor();
 await page.getByRole('button',{name:'GIFを再生'}).tap();
 await page.locator('.cf-still').waitFor({state:'hidden'});
 await page.getByRole('button',{name:'プレビュー sample.mp4'}).click();
 await page.locator('.cf-film video').waitFor();
 assert.ok(await page.getByRole('log').evaluate(el=>el.scrollWidth<=el.clientWidth));
 if(process.env.COVO_CAPTURE)await page.screenshot({path:'full-app/results/attachments.png'});
 console.log('Thread GIF pause / resume, inline video and mobile width OK');
 }
 assert.deepEqual(errors,[]);
 }finally{await safari?.close()}
}finally{await browser.close();rmSync(temp,{force:true,recursive:true})}
