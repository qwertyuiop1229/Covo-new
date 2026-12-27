import {releaseAsset} from '../../src/utils/appRelease';
import {createRoot,type Root} from 'react-dom/client';
import {flushSync} from 'react-dom';
import type {User} from 'firebase/auth';
import {AuthScreen} from './AuthScreen';
import {auth} from './auth-bridge';

let view:{host:HTMLElement;root:Root}|undefined;
let styleReady=Promise.resolve();
export function waitForLoginStyle(){return styleReady}
export function clearLogin(){
 view?.root.unmount();
 view?.host.remove();
 view=undefined;
}
export function showLogin(user:User|null,confirmed:()=>Promise<void>,applyManually?:(deviceName:string)=>Promise<void>){
 const shell=document.querySelector('body > main')!;
 shell.setAttribute('hidden','');
 if(!view){
  const host=document.createElement('div');
  host.style.width='100%';
  document.body.append(host);
  const shadow=host.attachShadow({mode:'open'}),css=document.createElement('link'),mount=document.createElement('div');
  css.rel='stylesheet';
  css.href=releaseAsset('/login.css');
  shadow.append(css,mount);
  view={host,root:createRoot(mount)};
  host.hidden=true;
  styleReady=new Promise(resolve=>{
   const ready=()=>{host.hidden=false;clearTimeout(timer);resolve()};
   const timer=window.setTimeout(ready,4000);
   css.addEventListener('load',ready,{once:true});
   css.addEventListener('error',ready,{once:true});
  });
 }
 flushSync(()=>view?.root.render(<AuthScreen applyManually={applyManually} pendingVerificationUser={user} onVerificationConfirmed={confirmed}
  onPrepareSignupHandle={(_,id)=>{if(auth.currentUser)localStorage.setItem('next-handle/'+auth.currentUser.uid,id)}}/>));
}
