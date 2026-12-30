import {build} from 'esbuild';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {options} from '../../full-app/build.mjs';
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,'127.0.0.1:9097');
const bundle=await build({...options(true,true,true),stdin:{resolveDir:process.cwd(),contents:`
import {initializeApp} from 'firebase/app';
import {initializeAuth,connectAuthEmulator,inMemoryPersistence,signInWithPopup,
 reauthenticateWithPopup,linkWithPopup,GoogleAuthProvider,signOut,createUserWithEmailAndPassword} from 'firebase/auth';
import {bindAuth} from './admission/auth-bridge';
const auth=initializeAuth(initializeApp({projectId:'demo-covo-40b',apiKey:'demo-key'}),{persistence:inMemoryPersistence});
connectAuthEmulator(auth,'http://127.0.0.1:9097',{disableWarnings:true});
bindAuth(auth);
const google=new GoogleAuthProvider();
const email='google-test@example.test';
let selected=email;
window.__COVO_DESKTOP__={google:async()=>JSON.stringify({sub:selected,email:selected,email_verified:true})};
window.verify=async()=>{
 const {user}=await createUserWithEmailAndPassword(auth,email,'unit-fixture');
 const linked=await linkWithPopup(user,google);
 const confirmed=await reauthenticateWithPopup(user,google);
 selected='another@example.test';
 let mismatch;
 try{await reauthenticateWithPopup(user,google)}catch(e){mismatch=e.code}
 selected=email;
 await signOut(auth);
 const signed=await signInWithPopup(auth,google);
 return [linked.user.uid===user.uid,confirmed.user.uid===user.uid,mismatch,signed.user.uid===user.uid];
};
`},bundle:true,write:false});
const browser=await chromium.launch();
try{
 const page=await browser.newPage();
 await page.route('**/*',r=>{
  const url=new URL(r.request().url());
  if(url.origin!=='http://127.0.0.1:9097')return r.abort();
  return url.pathname==='/'?r.fulfill({body:'<body></body>',contentType:'text/html'}):r.continue();
 });
 await page.goto('http://127.0.0.1:9097/');
 await page.addScriptTag({content:bundle.outputFiles[0].text});
 assert.deepEqual(await page.evaluate(()=>window.verify()),[true,true,'auth/user-mismatch',true]);
 console.log('Firebase Auth emulator: Google linking, confirmation, account mismatch and returning login passed');
}finally{await browser.close()}
