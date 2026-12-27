import {initializeApp} from 'firebase/app';
import {connectAuthEmulator,getAuth} from 'firebase/auth';
import {bindAuth} from './auth-bridge';

declare const LOCAL:boolean;
const url=new URL(location.href);
export const consoleRequested=(route:URL)=>route.hash==='#manage'||route.searchParams.get('view')==='manage';
export const personalConsole=url.pathname==='/admission.html'&&consoleRequested(url)&&url.searchParams.get('session')==='personal';
export const personal=url.hash==='#chat'||personalConsole;
export const finishStartup=()=>document.documentElement.removeAttribute('data-covo-starting');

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
 const app=personal?initializeApp(config,'covo-personal'):initializeApp(config),auth=getAuth(app);
 if(LOCAL)connectAuthEmulator(auth,'http://127.0.0.1:9097',{disableWarnings:true});
 bindAuth(auth);
 auth.languageCode='ja';
 return {app,auth,projectId:config.projectId as string};
}
let connection:ReturnType<typeof connect>|undefined;
export function authSession(){return connection??=connect()}
