import {prefersPassword} from '../sessionAdmission';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import { auth, googleProvider } from '../firebase';
import { PlatformControlError, requestSecurity, requestWithTimeout } from './securityApiClient';

export { PlatformControlError } from './securityApiClient';

export function requestPlatformWithTimeout<T>(user: User, path: string, signal: AbortSignal, body?: object): Promise<T> {
  return requestWithTimeout<T>(user, 'platform/' + path, signal, body);
}

export function requestPlatform<T>(user: User, path: string, signal: AbortSignal, body?: object): Promise<T> {
  return requestSecurity(user, 'platform/' + path, signal, body);
}

export function platformReauthentication(user: User) {
  if (prefersPassword(user)) return 'password';
  if (user.providerData.some((provider) => provider.providerId === 'google.com')) return 'google';
  if (user.email && user.providerData.some((provider) => provider.providerId === 'password')) return 'password';
  return undefined;
}

export async function confirmPlatformUser(user: User, password: string) {
  if (auth.currentUser !== user) throw new PlatformControlError(401);
  const provider = platformReauthentication(user);
  if (provider === 'google') await reauthenticateWithPopup(user, googleProvider);
  else if (provider === 'password' && user.email) {
    await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  } else throw new Error('No compatible reauthentication provider');
  if (auth.currentUser !== user) throw new PlatformControlError(401);
}
