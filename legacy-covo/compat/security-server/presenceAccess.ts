import { platformIdPattern } from './platformAdmin';
import type { Auth } from 'firebase-admin/auth';
import type { AccountRestrictions } from '../../../src/types/accountAccess';

type RecordState = { revision: number; operation: string; enabled?: true };
type PresenceAccount = { access?: RecordState; mode?: string; savedMode?: string; sessions?: Record<string, boolean> };
const deletionRevision = Number.MAX_SAFE_INTEGER;

class PresenceAccessError extends Error {
  constructor() { super('Presence access could not be synchronized'); }
}

export function createPresenceAccess(databaseUrl: string, token: () => Promise<string>, emulator = false, request = fetch, now = Date.now, useIdToken = false) {
  const base = new URL(databaseUrl);
  const hosted = base.protocol === 'https:' && !base.port && !base.search
    && /^[a-z0-9-]+(?:\.firebaseio\.com|\.[a-z0-9-]+\.firebasedatabase\.app)$/.test(base.hostname);
  const local = emulator && base.protocol === 'http:' && base.hostname === '127.0.0.1' && base.port
    && /^demo-[a-z0-9-]+$/.test(base.searchParams.get('ns') ?? '') && [...base.searchParams].length === 1;
  if ((!hosted && !local) || base.pathname !== '/' || base.username || base.password || base.hash) {
    throw new Error('Invalid presence Realtime Database URL');
  }

  async function write(uid: string, next: RecordState, preempt: boolean) {
    if (!platformIdPattern.test(uid)) throw new PresenceAccessError();
    const url = new URL(base);
    url.pathname = '/presenceV2/accounts/' + uid + '.json';
    const credential = await token();
    const auth: Record<string, string> = useIdToken ? {} : { Authorization: 'Bearer ' + credential };
    if (useIdToken) url.searchParams.set('auth', credential);
    const signal = AbortSignal.timeout(4000);
    const send: typeof fetch = (input, init) => request(input, init).catch(() => { throw new PresenceAccessError(); });
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await send(url, { headers: { ...auth, 'X-Firebase-ETag': 'true' },
        redirect: 'manual', signal });
      if (!response.ok) { console.warn('Presence database read rejected', response.status); throw new PresenceAccessError(); }
      const current = await response.json() as PresenceAccount | null;
      const etag = response.headers.get('ETag');
      if (!etag) throw new PresenceAccessError();
      const access = current?.access;
      if (access && access.revision > next.revision) return;
      if (access && access.revision === next.revision) {
        if (preempt && next.revision !== deletionRevision) return;
        if (access.operation === next.operation && access.enabled === next.enabled) return;
      }
      const wasEligible = access?.enabled === true;
      const eligible = next.enabled === true;
      const preference = wasEligible ? current?.mode : current?.savedMode;
      // The visible mode goes offline in the same update that removes all
      // sessions. Existing observers can see a later return without polling.
      const record: PresenceAccount = { access: next };
      if (next.revision !== deletionRevision) {
        if (eligible && preference) record.mode = preference;
        if (!eligible) {
          record.mode = 'offline';
          if (preference) record.savedMode = preference;
        }
        if (eligible && wasEligible && current?.sessions) record.sessions = current.sessions;
      }
      const result = await send(url, { method: 'PUT', headers: { ...auth, 'If-Match': etag, 'Content-Type': 'application/json' },
        body: JSON.stringify(record), redirect: 'manual', signal });
      await result.body?.cancel();
      if (result.ok) return;
      if (result.status !== 412) { console.warn('Presence database write rejected', result.status); throw new PresenceAccessError(); }
    }
    throw new PresenceAccessError();
  }

  return {
    fence(uid: string, revision: number, operation: string) {
      return write(uid, { revision, operation }, true);
    },
    deleteAccount(uid: string) {
      return write(uid, { revision: deletionRevision, operation: 'deleted' }, true);
    },
    sync(uid: string, restriction: AccountRestrictions, operation: string) {
      if (restriction.deleting) return write(uid, { revision: deletionRevision, operation: 'deleted' }, true);
      const enabled = restriction.mode === 'active' || (restriction.mode === 'suspended' && restriction.until <= now());
      return write(uid, { revision: restriction.revision, operation, ...(enabled && { enabled: true }) }, false);
    },
  };
}

export type PresenceAccess = ReturnType<typeof createPresenceAccess>;

const serviceUid = 'covo-presence-writer';

export function createPresenceIdToken(auth: Auth, apiKey: string, origin?: string, referer?: string) {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(apiKey)) throw new Error('Invalid Firebase API key for presence');
  let cached: { token: string; expires: number } | undefined;
  let pending: Promise<string> | undefined;
  return () => {
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.token);
    let step = 'sign';
    return pending ??= (async () => {
      const token = await auth.createCustomToken(serviceUid, { covoPresenceWriter: true }).catch(() => {
        console.warn('Presence credential signing failed');
        throw new PresenceAccessError();
      });
      step = 'request';
      const endpoint = new URL('v1/accounts:signInWithCustomToken',
        origin ? origin + '/identitytoolkit.googleapis.com/' : 'https://identitytoolkit.googleapis.com/');
      endpoint.searchParams.set('key', apiKey);
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(referer && { Referer: referer + '/' }) },
        body: JSON.stringify({ token, returnSecureToken: true }),
        redirect: 'manual', signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) {
        const details = await response.json().catch(() => null) as {error?: {message?:string}} | null;
        const reason = details?.error?.message?.match(/^[A-Z_]{3,80}/)?.[0];
        console.warn('Presence credential exchange rejected', response.status, reason);
        throw new PresenceAccessError();
      }
      step = 'decode';
      const { idToken, expiresIn } = await response.json() as { idToken?: string; expiresIn?: string };
      const seconds = Number(expiresIn);
      if (typeof idToken !== 'string' || !Number.isFinite(seconds) || seconds <= 0) throw new PresenceAccessError();
      cached = { token: idToken, expires: Date.now() + Math.max(0, Math.min(seconds, 3600) - 60) * 1000 };
      return idToken;
    })().catch(error => { if (!(error instanceof PresenceAccessError)) console.warn('Presence credential exchange failed', step, error instanceof Error ? error.name : 'unknown',
        error instanceof Error ? error.message.replace(/https?:\/\/\S+|[A-Za-z0-9_.-]{30,}/g, '[redacted]').slice(0, 180) : ''); throw new PresenceAccessError(); }).finally(() => { pending = undefined; });
  };
}
