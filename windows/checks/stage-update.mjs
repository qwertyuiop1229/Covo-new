import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
const bundle=await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
 import React from 'react';
 import {createRoot} from 'react-dom/client';
 import {BetaUpdates} from './src/components/WindowsDownload';
 window.actions=[];
 const host={stageBeta:true,betaVersion:'0.1.14',window:async op=>{actions.push(op);return true}};
 createRoot(document.querySelector('main')).render(<BetaUpdates uid="me" host={host}/>);
`},bundle:true,write:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'test',setup(b){
 b.onLoad({filter:/auth-bridge\.ts$/},()=>({contents:"export const auth={onAuthStateChanged:()=>()=>{},currentUser:{uid:'me',getIdTokenResult:async()=>({token:'fixture',claims:{covoReviewer:true},signInProvider:'google.com'})}}"}));
}}]});
const browser=await chromium.launch();
try{
 const page=await browser.newPage();
 const actions=[];
 await page.route('**/*',r=>{
  if(r.request().method()==='OPTIONS')return r.fulfill({headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization,Content-Type'}});
  if(r.request().method()==='POST'){
   const {action}=r.request().postDataJSON();actions.push(action);
   return r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:action==='stage'?{key:'A'.repeat(43)+'='}:{version:'0.1.15'}});
  }
  return r.fulfill({contentType:'text/html',body:'<main></main>'});
 });
 await page.goto('https://local.test/');
 await page.evaluate(()=>{Math.random=()=>0});
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 await page.waitForFunction(()=>window.actions?.some(x=>x.startsWith('beta-stage:auto:0.1.15:')),null,{timeout:6000});
 await page.evaluate(()=>dispatchEvent(new Event('covo-desktop-manual')));
 await page.getByText('Windows 版を更新',{exact:true}).click({timeout:5000});
 await page.waitForFunction(()=>actions.some(x=>x.startsWith('beta-stage:manual:0.1.15:')),null,{timeout:3000});
 assert.deepEqual(actions,['status','stage','status','stage']);
 console.log('Auto and manual staged beta updates passed');
}finally{await browser.close()}
