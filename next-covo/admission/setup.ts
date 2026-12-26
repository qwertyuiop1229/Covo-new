import {initializeApp} from 'firebase/app';
import {initializeAuth,inMemoryPersistence,browserPopupRedirectResolver,GoogleAuthProvider,signInWithPopup,signOut,connectAuthEmulator} from 'firebase/auth';
import {reviewerKey} from './approval';

declare const LOCAL:boolean;
const go=document.querySelector<HTMLButtonElement>('#go')!;
const hint=document.querySelector('#hint')!;
const check=document.querySelector('#check')!;
async function init(){
 if(LOCAL?location.hostname!=='127.0.0.1':location.origin!=='https://covo-talk.web.app')throw Error();
 const config=LOCAL?{projectId:'demo-covo-40b',apiKey:'demo-key',authDomain:'demo-covo-40b.firebaseapp.com'}:
  await (await fetch('/__/firebase/init.json',{cache:'no-store'})).json();
 if(config.projectId!==(LOCAL?'demo-covo-40b':'covo-talk')||config.authDomain!==config.projectId+'.firebaseapp.com')throw Error();
 const scope=JSON.stringify([location.origin,config.projectId+'-(default)']);
 const auth=initializeAuth(initializeApp(config),{persistence:inMemoryPersistence,popupRedirectResolver:browserPopupRedirectResolver});
 if(LOCAL)connectAuthEmulator(auth,'http://127.0.0.1:9097',{disableWarnings:true});
 auth.languageCode='ja';
 const provider=new GoogleAuthProvider();
 provider.setCustomParameters({prompt:'select_account'});
 go.hidden=false;
 hint.textContent='いつも使うPCのChromeで、管理者のGoogleアカウントを選んでください。署名に使う秘密鍵はこのブラウザーに保存されます。';
 go.onclick=async()=>{
  go.disabled=true;
  try{
   const {user}=await signInWithPopup(auth,provider);
   const token=await user.getIdTokenResult();
   if(!user.emailVerified||token.signInProvider!=='google.com'||token.claims.covoReviewer!==true||
      Math.abs(Date.now()-Date.parse(token.authTime))>=300000){
     hint.textContent='管理者のアカウントを確認できませんでした。もう一度選んでください。';return;
   }
   const {key,pin}=await reviewerKey(scope,user.uid,true);
   const body=new TextEncoder().encode(JSON.stringify(['Covo reviewer setup v1',scope,user.uid,pin]));
   const algorithm={name:'ECDSA',hash:'SHA-256'};
   const signature=await crypto.subtle.sign(algorithm,key,body);
   const publicKey=await crypto.subtle.importKey('spki',Uint8Array.from(atob(pin.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
   if(!await crypto.subtle.verify(algorithm,publicKey,signature,body))throw Error();
   const hex=(bytes:ArrayBuffer)=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
   check.textContent=hex(await crypto.subtle.digest('SHA-256',body)).slice(0,16).toUpperCase().match(/.{4}/g)!.join('-');
   const file=new Blob([JSON.stringify({scope,uid:user.uid,pin,signature:hex(signature)})],{type:'application/json'});
   go.textContent='登録ファイルをもう一度保存';
   hint.textContent='署名テストに成功しました。登録ファイルをダウンロードに保存し、下の照合番号を管理者設定の担当者に伝えてください。まだ登録は完了していません。';
   const save=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(file);link.download='covo-reviewer.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
   };
   go.onclick=save;save();
  }catch(e:any){
   hint.textContent=e.code==='auth/popup-closed-by-user'?'キャンセルしました。もう一度選べます。':'準備できませんでした。通常のChromeでポップアップとサイトデータを許可して再度お試しください。';
  }finally{go.disabled=false;await signOut(auth)}
 };
}
init().catch(()=>{hint.textContent='設定を確認できませんでした。covo-talk.web.app で開き直してください。'});
