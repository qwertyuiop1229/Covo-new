import {GoogleAuthProvider,sendEmailVerification,type Auth} from 'firebase/auth';
export let auth:Auth;
export const googleProvider=new GoogleAuthProvider();
googleProvider.setCustomParameters({prompt:'select_account'});
export const sendCovoVerificationEmail=sendEmailVerification;
export function bindAuth(value:Auth){auth=value}

// UI hint only. The Worker still validates the grant and Google identity on every request.
type ChatUser=import('firebase/auth').User;
const googleOnly=new WeakSet<ChatUser>();
const unlockHint=(user:ChatUser)=>'covo-google-unlock/'+user.uid;
export function setGoogleUnlock(user:ChatUser,required:boolean){
 if(required)googleOnly.add(user);else googleOnly.delete(user);
 try{
  if(required)localStorage.setItem(unlockHint(user),'1');
  else localStorage.removeItem(unlockHint(user));
 }catch{/* In-memory hint remains available for this session. */}
}
export function needsGoogleUnlock(user:ChatUser){
 if(googleOnly.has(user))return true;
 try{return localStorage.getItem(unlockHint(user))==='1'&&user.providerData.some(p=>p.providerId==='google.com')}
 catch{return false}
}
export type LockGate=(user:import('firebase/auth').User,stop:()=>void,resume:()=>void)=>boolean;
export let lockGate:LockGate|undefined;
export function registerLockGate(gate:LockGate){lockGate=gate}
