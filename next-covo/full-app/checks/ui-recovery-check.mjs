import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const entry=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'ts',contents:`
  import {loadUi} from './ui-modules';
  import {recoverUiAsset,finishUiRecovery} from '../admission/release-recovery';
  import {confirmReleaseNavigation} from '../../src/utils/appRelease';
  confirmReleaseNavigation();
  const params=new URL(location.href).searchParams;
  const attempt=params.has('covo-ui-retry');
  const chunk=!attempt||params.has('persistent')?'app-MISSING0.js':'app-PRESENT0.js';
  const bundle={entry:'test.js',revision:'current',modules:{'test.js':{
   dependencies:[],code:'import {answer} from "__COVO_UI_PUBLIC_'+chunk+'__";export {answer}'
  }}};
  loadUi(bundle,'workspace').then(({answer})=>{
   finishUiRecovery();
   document.body.textContent=answer;
  }).catch(async error=>{
   if(!await recoverUiAsset(error,()=>true))document.body.textContent='manual retry';
  });`},
 bundle:true,write:false,format:'esm',
});
const revision='a'.repeat(64);
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  for(const mode of ['mismatch','404','persistent']){
   const page=await browser.newPage();
   let missing=0, manifests=0, navigations=0;
   await page.route('https://covo.test/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/release.json'){
     manifests++;
     return route.fulfill({json:{version:'1.0.6',revision}});
    }
    if(url.pathname==='/entry.js')return route.fulfill({contentType:'text/javascript',body:entry.outputFiles[0].text});
    if(url.pathname==='/app-PRESENT0.js')return route.fulfill({contentType:'text/javascript',body:'export const answer="chat opened"'});
    if(url.pathname==='/app-MISSING0.js'){missing++;return route.fulfill({status:404});}
    navigations++;
    const expected=mode==='mismatch'&&!url.searchParams.has('covo-ui-retry')?'old':'current';
    return route.fulfill({contentType:'text/html',body:`<!doctype html>
     <meta name="covo-release" content="${revision}"><meta name="covo-workspace-release" content="${expected}">
     <body><script type="module" src="/entry.js"></script></body>`});
   });
   await page.goto('https://covo.test/?view=chat&accountSlot=2&'+mode+'=1#chat');
   const blocked=mode==='persistent';
   await page.getByText(blocked?'manual retry':'chat opened',{exact:true}).waitFor();
   const url=new URL(page.url());
   assert.equal(url.hash,'#chat');
   assert.equal(url.searchParams.get('accountSlot'),'2');
   assert.equal(url.searchParams.get('view'),'chat');
   assert.equal(url.searchParams.has('covo-ui-retry'),blocked);
   assert.equal(url.searchParams.has('covo-update'),false);
   assert.equal(navigations,2);
   assert.equal(manifests,1);
   assert.equal(missing,mode==='mismatch'?0:blocked?2:1);
   await page.close();
  }
  console.log(engine.name()+': mixed releases, missing chunks and retry limit');
 }finally{await browser.close()}
}
