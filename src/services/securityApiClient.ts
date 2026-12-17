import {hasLoginProof} from '../sessionAdmission';
import { withRequestDeadline } from './requestDeadline';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { lifecycleConfigured, securityEndpoint } from './deviceLifecycleClient';
import { fetchWithWorkerDiagnostics } from '../security/diagnostics';

export const securityConfigured = lifecycleConfigured;

import { PlatformControlError } from '../platformError';
export { PlatformControlError };

export function requestWithTimeout<T>(user: User, path: string, signal: AbortSignal, body?: object) {
  return withRequestDeadline(signal, (child) => requestSecurity<T>(user, path, child, body), 20000);
}

export async function requestSecurity<T>(user: User, path: string, signal: AbortSignal, body?: object): Promise<T> {
  signal.throwIfAborted();
  if (!lifecycleConfigured || auth.currentUser !== user || !hasLoginProof(user)) throw new PlatformControlError(401);
  const token = await user.getIdToken();
  signal.throwIfAborted();
  if (auth.currentUser !== user) throw new PlatformControlError(401);
  const response = await fetchWithWorkerDiagnostics(securityEndpoint(path), {
    signal, cache: 'no-store', redirect: 'error', credentials: 'omit',
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new PlatformControlError(response.status, typeof result?.error === 'string' ? result.error : undefined);
  }
  const result = response.status === 204 ? undefined : await response.json();
  signal.throwIfAborted();
  if (auth.currentUser !== user) throw new PlatformControlError(401);
  return result as T;
}
