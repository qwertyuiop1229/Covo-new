import { createPresenceAccess, createPresenceIdToken } from './presenceAccess';
import {createRegistrationReceiptKey} from './registrationReceipt';
export { PushInbox } from './push';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { AttachmentStorage } from './attachments';
import { AccountDeletionError } from './accountDeletion';
import { deriveStorageCursorKey } from './platformStorage';
import { createSecurityHandler } from './http';
import { GroupAccessError } from './mlsGroups';
import { PlatformGrantError } from './platformAdmin';
import { LifecycleRejected } from './lifecycle';
import { ServiceOperationError } from './serviceOperations';
import { AccountAccessError } from './accountAccess';
import { ReportError } from './reports';
import { FirestoreRequestError, restSecurityStore } from './restStore';
import { createLegacyServerCleanup,createLegacyAccountCleanup } from './legacyServerData';
import type { DiagnosticResult, ManageDiagnostics, SubmitDiagnostic } from './diagnosticInbox';
export { DiagnosticInbox } from './diagnosticInbox';

interface Env {
  COVO_PUSH?: Env['COVO_DIAGNOSTICS'];
  COVO_DM_ATTACHMENTS?: AttachmentStorage;
  COVO_STORAGE_CURSOR_SECRET?: string;
  COVO_DIAGNOSTICS?: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
  COVO_FIREBASE_PROJECT_ID: string;
  COVO_FIRESTORE_DATABASE_ID: string;
  COVO_APP_ORIGIN: string;
  COVO_PERSIST_MLS_ORIGINAL_DEVICE?: string;
  COVO_FIREBASE_SERVICE_ACCOUNT?: string;
  FIREBASE_AUTH_EMULATOR_HOST?: string;
  FIRESTORE_EMULATOR_HOST?: string;
  COVO_LEGACY_RTDB_URL?: string;
  COVO_PRESENCE_RTDB_URL?: string;
  COVO_PRESENCE_AUTH_API_KEY?: string;
  COVO_ACCOUNT_LEGACY_RTDB_URL?:string;
}

let handler: ReturnType<typeof createSecurityHandler> | undefined;

function start(env: Env) {
  const projectId = env.COVO_FIREBASE_PROJECT_ID;
  const origin = env.COVO_APP_ORIGIN;
  const authEmulator = env.FIREBASE_AUTH_EMULATOR_HOST;
  const firestoreEmulator = env.FIRESTORE_EMULATOR_HOST;
  const local = Boolean(authEmulator || firestoreEmulator);
  if (!origin || !projectId || (local && (!projectId.startsWith('demo-')
    || ![authEmulator, firestoreEmulator].every((host) => /^127\.0\.0\.1:\d+$/.test(host ?? ''))))) {
    throw new Error('Invalid Worker configuration');
  }
  if (!local && !env.COVO_FIREBASE_SERVICE_ACCOUNT) throw new Error('Missing Firebase Worker credential');
  const credential = local ? undefined : cert(JSON.parse(env.COVO_FIREBASE_SERVICE_ACCOUNT!));
  if (authEmulator) process.env.FIREBASE_AUTH_EMULATOR_HOST = authEmulator;
  const firebase = getApps()[0] ?? initializeApp({ projectId, ...(credential && { credential }) });
  const token = async () => credential ? (await credential.getAccessToken()).access_token : 'owner';
  const store = restSecurityStore({
    project: projectId,
    database: env.COVO_FIRESTORE_DATABASE_ID || undefined,
    token,
    emulatorOrigin: firestoreEmulator ? 'http://' + firestoreEmulator : undefined,
  });
  const push = env.COVO_PUSH;
  const callPush = push && ((data: object) => push.get(push.idFromName('notifications-v1')).fetch(
    new Request('https://push.internal/', { method: 'POST', body: JSON.stringify(data) })));
  const inbox = env.COVO_DIAGNOSTICS;
  const submitDiagnostic: SubmitDiagnostic | undefined = inbox && (async (uid, submission) => {
    const response = await inbox.get(inbox.idFromName('inbox-v1')).fetch(new Request('https://diagnostics.internal/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid, submission }),
    }));
    if (!response.ok) throw new Error('Diagnostics unavailable');
    return await response.json() as DiagnosticResult;
  });
  const manageDiagnostics: ManageDiagnostics | undefined = inbox && ((operation) =>
    inbox.get(inbox.idFromName('inbox-v1')).fetch(new Request('https://diagnostics.internal/manage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation),
    })));
  const purgeDiagnostics=inbox && (async(uid:string)=>{
    const response=await inbox.get(inbox.idFromName('inbox-v1')).fetch(new Request('https://diagnostics.internal/purge-account',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uid}),
    }));
    if(!response.ok)throw Error('Diagnostic cleanup unavailable');
  });
  const storageCursorKey = env.COVO_DM_ATTACHMENTS && deriveStorageCursorKey(
    (env.COVO_FIREBASE_SERVICE_ACCOUNT || crypto.randomUUID()) + '\0' + (env.COVO_STORAGE_CURSOR_SECRET ?? ''),
  );
  const auth = getAuth(firebase);
  const presenceToken = env.COVO_PRESENCE_AUTH_API_KEY
    ? createPresenceIdToken(auth, env.COVO_PRESENCE_AUTH_API_KEY, local ? 'http://' + authEmulator : undefined, origin)
    : undefined;
  const presence = env.COVO_PRESENCE_RTDB_URL ? createPresenceAccess(env.COVO_PRESENCE_RTDB_URL,
    presenceToken ?? token, local, fetch, Date.now, Boolean(presenceToken)) : undefined;
  return createSecurityHandler(auth, {
    read: store.read,
    async transaction(work) {
      try { return await store.transaction(work); }
      catch (error) {
        if (!(error instanceof GroupAccessError) && !(error instanceof LifecycleRejected) && !(error instanceof PlatformGrantError) && !(error instanceof ReportError) && !(error instanceof AccountAccessError) && !(error instanceof ServiceOperationError) && !(error instanceof AccountDeletionError)) {
          console.warn('Security transaction failed', error instanceof FirestoreRequestError ? error.status : 'transport');
        }
        throw error;
      }
    },
  }, origin, env.COVO_DM_ATTACHMENTS, env.COVO_LEGACY_RTDB_URL
    ? createLegacyServerCleanup(env.COVO_LEGACY_RTDB_URL, token, local) : undefined, submitDiagnostic, manageDiagnostics, storageCursorKey, callPush,
  createRegistrationReceiptKey(env.COVO_FIREBASE_SERVICE_ACCOUNT || crypto.randomUUID(),
    JSON.stringify([projectId,env.COVO_FIRESTORE_DATABASE_ID,origin])),purgeDiagnostics,
  env.COVO_ACCOUNT_LEGACY_RTDB_URL?createLegacyAccountCleanup(env.COVO_ACCOUNT_LEGACY_RTDB_URL,token,local):undefined,
  env.COVO_PERSIST_MLS_ORIGINAL_DEVICE === '1',
  presence);
}

export default {
  fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }) {
    try {
      handler ??= start(env);
      return handler(request, ctx && (work => ctx.waitUntil(work)));
    } catch {
      return new Response('Service Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
  },
};
