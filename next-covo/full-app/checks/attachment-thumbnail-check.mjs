import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const entry=`
 import {createAttachmentThumbnail} from '../../src/utils/attachmentMedia';
 window.measure=async({bytes,name})=>{
  const source=new File([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],name);
  const small=await createAttachmentThumbnail(source,new AbortController().signal);
  if(!small)return {originalBytes:source.size};
  const original=await createImageBitmap(source);
  const preview=await createImageBitmap(small);
  try{
   const canvas=document.createElement('canvas');
   canvas.width=preview.width;canvas.height=preview.height;
   const ctx=canvas.getContext('2d');
   ctx.imageSmoothingQuality='high';
   ctx.drawImage(original,0,0,preview.width,preview.height);
   const reference=ctx.getImageData(0,0,preview.width,preview.height).data;
   ctx.clearRect(0,0,preview.width,preview.height);
   ctx.drawImage(preview,0,0);
   const decoded=ctx.getImageData(0,0,preview.width,preview.height).data;
   let squared=0,samples=0;
   for(let i=0;i<decoded.length;i+=4){
    if(!reference[i+3]&&!decoded[i+3])continue;
    for(let j=0;j<4;j++){squared+=(reference[i+j]-decoded[i+j])**2;samples++}
   }
   return {originalBytes:source.size,previewBytes:small.size,width:preview.width,height:preview.height,
    psnr:squared?10*Math.log10(255**2*samples/squared):99};
  }finally{original.close();preview.close()}
 };
 window.checkAbort=async bytes=>{
  const controller=new AbortController();
  controller.abort();
  try{
   await createAttachmentThumbnail(new File([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],'sample.png'),controller.signal);
  }catch(e){return e.name}
 };
`;
const {outputFiles}=await build({
 stdin:{contents:entry,resolveDir:fileURLToPath(new URL('..',import.meta.url))},bundle:true,write:false,
});
const samples=['ios-startup/2266x1488.png','ios-startup/2064x2752.png','pwa-maskable-512x512.png','covo-splash-mark.png']
 .map(path=>new URL('../../../public/'+path,import.meta.url));
samples.push(...process.argv.slice(2));
let converted=0;
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage();
  await page.setContent('<!doctype html>');
  await page.addScriptTag({content:outputFiles[0].text});
  for(const path of samples){
   const bytes=readFileSync(path).toString('base64');
   const name=basename(path instanceof URL?fileURLToPath(path):path);
   const result=await page.evaluate(input=>globalThis.measure(input),{bytes,name});
   if(name==='covo-splash-mark.png')assert.equal(result.previewBytes,undefined,'small original stays unchanged');
   if(result.previewBytes){
    converted++;
    assert.ok(result.previewBytes<=32768 && result.previewBytes<result.originalBytes);
    assert.ok(Math.max(result.width,result.height)<=512);
    assert.ok(result.psnr>=25,JSON.stringify(result));
   }
   console.log(engine.name(),name,result);
   if(path===samples[0]){
    assert.equal(await page.evaluate(input=>globalThis.checkAbort(input),bytes),'AbortError');
    const animated=await page.evaluate(input=>globalThis.measure({bytes:input,name:'animation.apng'}),bytes);
    assert.equal(animated.previewBytes,undefined);
   }
  }
 }finally{await browser.close()}
}
assert.ok(converted>=3,'at least one browser must generate every eligible preview');
