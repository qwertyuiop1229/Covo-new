import { auth, googleProvider } from './authClient';
import type { Database } from 'firebase/database';
import { getFirestore } from 'firebase/firestore';
declare const __COVO_DB_SCOPE__: [string, string];
const firebaseConfig = {
  projectId: auth.app.options.projectId!,
  firestoreDatabaseId: typeof __COVO_DB_SCOPE__ === 'undefined' ? '(default)' : __COVO_DB_SCOPE__[1],
};
import { recordFirestoreDiagnostic } from './security/diagnostics';

export const db = getFirestore(auth.app, firebaseConfig.firestoreDatabaseId);
export { auth, googleProvider };

// Keep legacy RTDB records offline while membership is migrated to a trusted source.
export const rtdb: Database | null = null;
export const isRtdbEnabled = Boolean(rtdb);

export { firebaseConfig };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  _path: string | null,
): never {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : 'unknown';
  recordFirestoreDiagnostic(code);
  console.error('Firestore request failed', { operationType, code });
  throw new Error(code);
}
