import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {options} from '../../full-app/build.mjs';
import {readFile} from 'node:fs/promises';

const opts=options(true,true,true);
const bundle=await build({...opts,stdin:{resolveDir:process.cwd(),contents:`
 import {signInWithPopup,reauthenticateWithPopup,linkWithPopup} from 'firebase/auth';
 import {bindAuth} from './admission/auth-bridge';
 const user={uid:'one'},auth={currentUser:user};
 bindAuth(auth);
 const provider={providerId:'google.com'};
 window.run=i=>[signInWithPopup,reauthenticateWithPopup,linkWithPopup][i](i?user:auth,provider).catch(e=>e.code);
 window.change=()=>auth.currentUser={uid:'two'};
`},bundle:true,write:false,plugins:[...opts.plugins,{name:'fake-sdk',setup(b){
 b.onResolve({filter:/^firebase\/auth$/},()=>({namespace:'fake',path:'google'}));
 b.onLoad({filter:/.*/,namespace:'fake'},()=>({contents:`
 export class GoogleAuthProvider{setCustomParameters(){} static credential(t){return {token:t}}}
 export function sendEmailVerification(){}
 export const signInWithPopup=()=>'web',reauthenticateWithPopup=()=>'web-confirm',linkWithPopup=()=>'web-link';
 export const signInWithCredential=(_,c)=>'signin:'+c.token,reauthenticateWithCredential=(_,c)=>'confirm:'+c.token,linkWithCredential=(_,c)=>'link:'+c.token;
 `}));
}}]});
const browser=await chromium.launch();
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(4000);
 await page.route('https://covo-talk.web.app/',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}));
 await page.goto('https://covo-talk.web.app/');
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 const run=i=>page.evaluate(i=>window.run(i),i);
 for(const [i,result] of ['web','web-confirm','web-link'].entries())assert.equal(await run(i),result);
 await page.evaluate(()=>{window.__TAURI_INTERNALS__={invoke:async(cmd,{cancel})=>{
  if(cmd!=='desktop_google')throw Error(cmd);
  if(cancel){window.finish('late');return}
  if(window.fail)throw 'config';
  return window.slow?new Promise(resolve=>window.finish=resolve):'fixture';
 }}});
 await page.addScriptTag({content:await readFile('windows/app/src/bridge.js','utf8')});
 for(const [i,result] of ['signin','confirm','link'].entries())assert.equal(await run(i),result+':fixture');
 await page.evaluate(()=>window.fail=true);
 assert.equal(await run(0),'auth/desktop-google-unconfigured');
 await page.evaluate(()=>{window.fail=false;window.slow=true});
 const pending=run(0);
 await page.getByRole('button',{name:'キャンセル'}).click();
 assert.equal(await pending,'auth/cancelled-popup-request');
 const switched=run(2);
 await page.getByRole('dialog').waitFor();
 await page.evaluate(()=>{window.change();window.finish('late')});
 assert.equal(await switched,'auth/cancelled-popup-request');
 assert.equal(await page.locator('dialog').count(),0);
 console.log('Default Web popup, desktop login, confirmation, linking, configuration, cancellation and account change passed with simulated SDK');
}finally{await browser.close()}
