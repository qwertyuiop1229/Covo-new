import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../package.json',import.meta.url))('miniflare');
const script=(await build({stdin:{resolveDir:process.cwd(),contents:`
 import {linkCard} from './link-card.mjs';
 export default {async fetch(req){
  const {input,mode}=await req.json(),calls=[];
  const result=await linkCard(input,async(url,init)=>{
   calls.push([url,init.redirect,init.credentials,init.referrerPolicy]);
   if(url.includes('/oembed?'))return Response.json({title:'Test',author_name:'Author'});
   if(url.includes('github.com/')){
    if(mode==='redirect')return Response.redirect('https://example.invalid/',302);
    const image=mode==='blocked'?'https://example.invalid/a.png':'https://opengraph.githubassets.com/a.png';
    return new Response('<meta property="og:title" content="Sample"><meta name="description" content="description"><meta property="og:image" content="'+image+'">',{headers:{'content-type':'text/html'}});
   }
   return new Response(new Uint8Array(mode==='large'?180000:3),{headers:{'content-type':mode==='svg'?'image/svg+xml':'image/png'}});
  });
  return Response.json({result,calls});
 }};
`},bundle:true,format:'esm',write:false})).outputFiles[0].text;
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,modules:true,script,compatibilityDate:'2026-01-01'}));
try{
 const read=async(input,mode)=>await(await mf.dispatchFetch('https://test.invalid/',{method:'POST',body:JSON.stringify({input,mode})})).json();
 for(const input of ['http://github.com/','https://user:pass@github.com/','https://github.com.invalid/','https://example.invalid/','https://github.com/a?private=123','https://github.com/a#private','https://github.com:9999/']){
  assert.equal((await read(input)).calls.length,0);
 }
 const page='https://github.com/example/sample';
 for(const mode of ['svg','large','blocked','redirect']){
  const {result,calls}=await read(page,mode);
  assert.ok(!result.image);
  if(mode==='blocked'||mode==='redirect')assert.equal(calls.length,1);
 }
 for(const input of [page,'https://www.youtube.com/watch?v=abcdefghijk']){
  const {result,calls}=await read(input);
  assert.equal(calls.length,2);
  assert.equal(result.title,input===page?'Sample':'Test');
  assert.equal(result.image,'data:image/png;base64,AAAA');
  for(const call of calls)assert.deepEqual(call.slice(1),['manual','omit','no-referrer']);
 }
 console.log('YouTube and page cards, untrusted URLs, redirects, unsupported formats and size limits passed');
}finally{await mf.dispose()}
