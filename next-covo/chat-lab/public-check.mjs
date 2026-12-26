import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const origin='https://covo-talk.web.app',worker='https://covo-next-chat.astro-fray-server.workers.dev';
const config=await (await fetch(origin+'/__/firebase/init.json')).json();
assert.equal(config.projectId,'covo-talk');
const account=async(action,data)=>{
 const r=await fetch('https://identitytoolkit.googleapis.com/v1/accounts:'+action+'?key='+encodeURIComponent(config.apiKey),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 const result=await r.json();
 if(!r.ok)throw Error(result.error.message.split(' ')[0]);
 return result;
};
const browser=await chromium.launch();
try{
 const page=await browser.newPage({viewport:{width:375,height:740}});
 page.on('pageerror',e=>console.log('page error',e.name));
 await page.goto(origin);
 await page.getByText('メールで新規登録',{exact:true}).click();
 await page.getByText('確認メールを送る',{exact:true}).waitFor({timeout:9000});
 const email='covo-40m-'+crypto.randomUUID()+'@example.com',password=crypto.randomUUID()+'A1!';
 const {idToken,localId}=await account('signUp',{email,password,returnSecureToken:true});
 try{
  const u=(await account('lookup',{idToken})).users[0];
  assert.equal(u.localId,localId);assert.equal(u.email,email);
  console.log('new account created, session cutoff present',!!u.validSince);
  await page.getByText('ログインに戻る',{exact:true}).click();
  await page.locator('[type=email]').fill(email);await page.locator('[type=password]').fill(password);
  await page.getByText('メールでログイン',{exact:true}).click();
  await page.getByText('メールを確認してください',{exact:true}).waitFor({timeout:15000});
  const statuses=await page.evaluate(async({worker,idToken})=>{
   const codes=[];
   for(const op of ['app','list','pull','send','join','rotate','restored','archive','restore','guild','channel']){
    const r=await fetch(worker+'/direct',{method:'POST',headers:{Authorization:'Bearer '+idToken,'X-Device':'missing'},body:JSON.stringify({op})});
    codes.push(r.status);
   }
   const ws=await new Promise(resolve=>{
    const s=new WebSocket(worker.replace('https:','wss:')+'/watch');
    s.onopen=()=>s.send('{}');s.onclose=e=>resolve(e.code);setTimeout(()=>{s.close();resolve(-1)},9000);
   });
   return {codes,ws};
  },{worker,idToken});
  console.log('unapproved',statuses);assert.deepEqual(statuses.codes,Array(11).fill(403));assert.equal(statuses.ws,4003);
 }finally{
  await account('delete',{idToken});
  await assert.rejects(account('lookup',{idToken}),/USER_NOT_FOUND|INVALID_ID_TOKEN|TOKEN_EXPIRED/);
  console.log('QA account deletion confirmed');
 }
}finally{await browser.close()}
