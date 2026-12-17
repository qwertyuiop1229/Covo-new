import {hasLoginProof} from '../sessionAdmission';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { lifecycleConfigured, securityEndpoint } from './deviceLifecycleClient';
import type { DiagnosticSubmission } from '../security/diagnosticSchema';

export { withRequestDeadline as withDiagnosticDeadline } from './requestDeadline';

export class DiagnosticSendError extends Error {
  constructor(readonly status: number, readonly dailyLimit = false) { super('Diagnostic submission failed'); }
}

export async function sendDiagnostic(user: User, submission: DiagnosticSubmission, signal: AbortSignal): Promise<number> {
  if (!lifecycleConfigured || !hasLoginProof(user) || auth.currentUser !== user) throw new DiagnosticSendError(401);
  const token = await user.getIdToken();
  signal.throwIfAborted();
  if (auth.currentUser !== user) throw new DiagnosticSendError(401);
  // Diagnostic delivery failures are deliberately outside the diagnostics capture path.
  const response = await fetch(securityEndpoint('diagnostics'), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    credentials: 'omit', redirect: 'error', cache: 'no-store',
    body: JSON.stringify(submission), signal,
  });
  if (response.status === 429) {
    const result = await response.json().catch(() => null);
    throw new DiagnosticSendError(429, result?.error === 'diagnostic-daily-limit');
  }
  if (!response.ok) throw new DiagnosticSendError(response.status);
  const result = await response.json();
  signal.throwIfAborted();
  if (auth.currentUser !== user) throw new DiagnosticSendError(401);
  if (typeof result?.expiresAt !== 'number' || !Number.isFinite(result.expiresAt)) throw new DiagnosticSendError(503);
  return result.expiresAt;
}
