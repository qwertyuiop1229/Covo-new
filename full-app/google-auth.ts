// Preserve Firebase's browser flow. In the desktop host only the OS browser opens Google.
import {auth as activeAuth} from '../admission/auth-bridge';
export * from 'firebase/auth';
import * as sdk from 'firebase/auth';
type NativeGoogle=(cancel?:boolean)=>Promise<string>;
function native(provider:sdk.AuthProvider){
  const host=(window as Window & {__COVO_DESKTOP__?:{google?:NativeGoogle}}).__COVO_DESKTOP__;
  return provider.providerId==='google.com'?host?.google:undefined;
}
function failure(code:string){return Object.assign(new Error(code),{code})}
async function credential(open:NativeGoogle,auth:sdk.Auth,expected:sdk.User|null){
  const dialog=document.createElement('dialog');
  dialog.className='covo-google-wait';
  dialog.setAttribute('aria-label','Google ログイン');
  const message=document.createElement('p');
  message.textContent='既定のブラウザーで Google アカウントを選んでください。';
  const button=document.createElement('button');
  button.textContent='キャンセル';
  button.type='button';
  let cancelled=false;
  const cancel=()=>{
    if(cancelled)return;
    cancelled=true;
    void open(true).catch(()=>{});
    dialog.close();
  };
  button.onclick=cancel;
  dialog.oncancel=cancel;
  dialog.append(message,button);
  document.body.append(dialog);
  window.addEventListener('pagehide',cancel,{once:true});
  let token:string;
  try{
    dialog.showModal();
    token=await open();
  }catch(error){
    if(error==='config')throw failure('auth/desktop-google-unconfigured');
    if(error==='cancel'||cancelled)throw failure('auth/cancelled-popup-request');
    throw failure('auth/desktop-google-unavailable');
  }finally{
    window.removeEventListener('pagehide',cancel);
    dialog.remove();
  }
  if(!token||cancelled||auth.currentUser!==expected)throw failure('auth/cancelled-popup-request');
  return sdk.GoogleAuthProvider.credential(token);
}
export const signInWithPopup:typeof sdk.signInWithPopup=async(auth,provider,resolver)=>{
  const open=native(provider);
  if(!open)return sdk.signInWithPopup(auth,provider,resolver);
  return sdk.signInWithCredential(auth,await credential(open,auth,auth.currentUser));
};
export const reauthenticateWithPopup:typeof sdk.reauthenticateWithPopup=async(user,provider,resolver)=>{
  const open=native(provider);
  if(!open)return sdk.reauthenticateWithPopup(user,provider,resolver);
  return sdk.reauthenticateWithCredential(user,await credential(open,activeAuth,user));
};
export const linkWithPopup:typeof sdk.linkWithPopup=async(user,provider,resolver)=>{
  const open=native(provider);
  if(!open)return sdk.linkWithPopup(user,provider,resolver);
  return sdk.linkWithCredential(user,await credential(open,activeAuth,user));
};
