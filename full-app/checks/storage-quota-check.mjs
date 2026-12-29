import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {build} from 'esbuild';

const {outputFiles:[script]}=await build({
 entryPoints:[fileURLToPath(new URL('../../chat-lab/transfers.mjs',import.meta.url))],
 bundle:true,write:false,globalName:'transfers',format:'iife'
});
const browser=await chromium.launch();
try{
 const origin='http://127.0.0.1:8916';
 const page=await browser.newPage();
 await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><main></main>'}));
 await page.goto(origin);
 await page.addScriptTag({content:script.text});
 const client=await page.context().newCDPSession(page);
 const stage=(id,size)=>page.evaluate(async({id,size})=>{
  const data=new Uint8Array(size);
  for(let i=0;i<size;i+=65536)crypto.getRandomValues(data.subarray(i,i+65536));
  try{await transfers.stage('test',id,1,{slots:[[data.buffer]]});return 'saved'}
  catch(error){return error.name}
 },{id,size});
 const state=()=>page.evaluate(async()=>{
  const db=await transfers.ready;
  return [(await db.getAll('jobs')).map(j=>j.id),await db.count('parts')];
 });
 await client.send('Storage.overrideQuotaForOrigin',{origin,quotaSize:512*1024});
 assert.equal(await stage('before',65536),'saved');
 assert.equal(await stage('retry',16*1024*1024),'QuotaExceededError');
 assert.deepEqual(await state(),[['before'],1]);
 await client.send('Storage.overrideQuotaForOrigin',{origin});
 assert.equal(await stage('retry',16*1024*1024),'saved');
 assert.deepEqual(await state(),[['before','retry'],2]);
 console.log('quota rollback preserved the previous transfer, retry stored one job and one part');
}finally{await browser.close()}
