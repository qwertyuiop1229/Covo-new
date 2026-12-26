import {GoogleAuthProvider,sendEmailVerification,type Auth} from 'firebase/auth';
export let auth:Auth;
export const googleProvider=new GoogleAuthProvider();
googleProvider.setCustomParameters({prompt:'select_account'});
export const sendCovoVerificationEmail=sendEmailVerification;
export function bindAuth(value:Auth){auth=value}

export type LockGate=(user:import('firebase/auth').User,stop:()=>void,resume:()=>void)=>boolean;
export let lockGate:LockGate|undefined;
export function registerLockGate(gate:LockGate){lockGate=gate}
