import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, sendEmailVerification, type User } from 'firebase/auth';
import { rememberSignup } from './signup';
declare const __COVO_AUTH__: import('firebase/app').FirebaseOptions;
export const auth = getAuth(initializeApp(__COVO_AUTH__));
auth.languageCode = 'ja';
export function sendCovoVerificationEmail(user: User) {
  return sendEmailVerification(user, { url: new URL('/auth/email-return', location.origin).href });
}
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export function prepareSignup(displayName: string, handle: string) {
  if (auth.currentUser) rememberSignup(auth.currentUser.uid, displayName, handle);
}
export { clearSignup } from './signup';
