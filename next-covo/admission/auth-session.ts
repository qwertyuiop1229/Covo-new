import {resetSplash,releaseSplash} from './splash';
import {accountSlots,rememberAccount,rememberAccountSelection,savedAccount,selectedAccount,switchAccount,type AccountSlot} from './account-slots';
import {getApps,initializeApp,type FirebaseOptions} from 'firebase/app';
import {connectAuthEmulator,getAuth,signOut,type Auth} from 'firebase/auth';
import {bindAuth} from './auth-bridge';

declare const LOCAL:boolean;
const url=new URL(location.href);
export const consoleRequested=(route:URL)=>route.hash==='#manage'||route.searchParams.get('view')==='manage';
export const personalConsole=url.pathname==='/admission.html'&&consoleRequested(url)&&url.searchParams.get('session')==='personal';
export const personal=url.hash==='#chat'||personalConsole;
export const activeAccountSlot=selectedAccount(url,personal);
export function consoleUrl(){
 const route=new URL('/admission.html?view=manage#manage',location.origin);
 if(personal)route.searchParams.set('session','personal');
 route.searchParams.set('accountSlot',String(activeAccountSlot));
 return route;
}
export function chatReturnUrl(){
 const chat=new URL('/',location.origin);
 chat.searchParams.set('view','chat');
 chat.searchParams.set('accountSlot',String(activeAccountSlot));
 chat.hash=personal?'chat':'talk';
 return chat;
}
export function otherChatUrl(){
 const chat=chatReturnUrl();
 chat.searchParams.set('accountSlot',activeAccountSlot===1?'0':'1');
 chat.hash='chat';
 return chat;
}
export const beginStartup=()=>{
 if(!document.documentElement.hasAttribute('data-covo-starting'))resetSplash();
 document.documentElement.setAttribute('data-covo-starting','');
};
export const finishStartup=()=>releaseSplash('data-covo-starting');

export function startupError(){
 const main=document.querySelector('main')!;
 main.dataset.admissionStep='';
 main.dataset.authView='connection';
 const heading=document.createElement('h1'),hint=document.createElement('p'),retry=document.createElement('button');
 heading.textContent='接続できませんでした';
 hint.textContent='インターネット接続を確認して、もう一度お試しください。';
 retry.className='primary';
 retry.textContent='もう一度読み込む';
 retry.onclick=()=>location.reload();
 main.hidden=false;
 main.querySelector('section')!.replaceChildren(heading,hint,retry);
 finishStartup();
}

function authForSlot(config:FirebaseOptions,slot:AccountSlot){
 const name=slot===0?'[DEFAULT]':slot===1?'covo-personal':'covo-account-3';
 const existing=getApps().find(app=>app.name===name);
 const app=existing??(slot===0?initializeApp(config):initializeApp(config,name));
 const auth=getAuth(app);
 if(LOCAL&&!existing)connectAuthEmulator(auth,'http://127.0.0.1:9097',{disableWarnings:true});
 return {auth,app};
}
export async function reuseAccount(auth:Auth){
 // Console links and chat returns carry a slot to preserve the session already in use.
 if(!url.searchParams.has('accountSlot')||url.searchParams.has('view')||consoleRequested(url))return false;
 const user=auth.currentUser,slot=selectedAccount(url,personal);
 if(!user)return false;
 const other=accountSlots.find(candidate=>candidate!==slot&&savedAccount(candidate)?.uid===user.uid);
 if(other===undefined)return false;
 const existing=authForSlot(auth.app.options,other).auth;
 await existing.authStateReady();
 if(auth.currentUser!==user||existing.currentUser?.uid!==user.uid)return false;
 await signOut(auth);
 switchAccount(other);
 return true;
}

async function connect(){
 if(LOCAL?location.hostname!=='127.0.0.1':location.origin!=='https://covo-talk.web.app')throw Error('origin');
 const config=LOCAL?{projectId:'demo-covo-40b',apiKey:'demo-key',authDomain:'demo-covo-40b.firebaseapp.com'}:
  await (async()=>{
   const response=await fetch('/__/firebase/init.json',{cache:'no-store',signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error('configuration');
   const project=await response.json();
   if(project.projectId!=='covo-talk'||project.authDomain!=='covo-talk.firebaseapp.com')throw Error('configuration');
   return project;
  })();
 const slot=activeAccountSlot;
 if(url.searchParams.has('accountSlot'))rememberAccountSelection(slot);
 const {auth,app}=authForSlot(config,slot);
 bindAuth(auth);
 auth.languageCode='ja';
 auth.onAuthStateChanged(user=>rememberAccount(slot,user));
 return {app,auth,projectId:config.projectId as string};
}
let connection:ReturnType<typeof connect>|undefined;
export function authSession(){return connection??=connect()}
