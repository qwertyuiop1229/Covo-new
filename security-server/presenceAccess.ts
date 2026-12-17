import { platformIdPattern } from './platformAdmin';
import type { AccountRestrictions } from '../src/types/accountAccess';

type RecordState = { revision: number; operation: string; enabled?: true };
type PresenceAccount = { access?: RecordState; mode?: string; savedMode?: string; sessions?: Record<string, boolean> };
const deletionRevision = Number.MAX_SAFE_INTEGER;

class PresenceAccessError extends Error {
  constructor() { super('Presence access could not be synchronized'); }
}

export function createPresenceAccess(databaseUrl: string, token: () => Promise<string>, emulator = false, request = fetch, now = Date.now) {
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
    const auth = { Authorization: 'Bearer ' + await token() };
    const signal = AbortSignal.timeout(4000);
    for (let attempt = 0; attempt < 5; attempt++) {
      const response = await request(url, { headers: { ...auth, 'X-Firebase-ETag': 'true' },
        redirect: 'error', signal });
      if (!response.ok) throw new PresenceAccessError();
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
      const result = await request(url, { method: 'PUT', headers: { ...auth, 'If-Match': etag, 'Content-Type': 'application/json' },
        body: JSON.stringify(record), redirect: 'error', signal });
      await result.body?.cancel();
      if (result.ok) return;
      if (result.status !== 412) throw new PresenceAccessError();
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
