import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { readChatLock } from '../security/chatLock';
import { securityEndpoint } from './deviceLifecycleClient';
import { fetchWithWorkerDiagnostics } from '../security/diagnostics';

export async function submitDmHistory(user: User, device: User, thread: string, ids: string[]) {
  const token = await device.getIdToken();
  if (auth.currentUser !== user || user.uid !== device.uid || readChatLock(user.uid)) throw Error('Session changed');
  const response = await fetchWithWorkerDiagnostics(securityEndpoint('retention/' + encodeURIComponent(thread)), {
    method: 'POST', body: JSON.stringify(ids), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000), credentials: 'omit', cache: 'no-store', redirect: 'error',
  });
  if (response.status !== 204) throw Error('Retention deferred');
}
