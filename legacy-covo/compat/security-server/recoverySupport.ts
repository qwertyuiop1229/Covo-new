import { PlatformGrantError, platformIdPattern, platformRequestIdPattern, requireRecentPlatformAuth } from './platformAdmin';
import type { SecurityStore } from './store';
import { recoverySupportPermission, type RecoverySupportSummary } from '../../../src/types/recoverySupport';

export function createRecoverySupportReader(store: SecurityStore, now = Date.now) {
  return async (actor: string, authTime: number, input: unknown): Promise<RecoverySupportSummary> => {
    if (!platformIdPattern.test(actor) || !input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).length !== 3) throw new PlatformGrantError(400, 'invalid-recovery-request');
    const { uid, requestId, reason } = input as Record<string, unknown>;
    if (typeof uid !== 'string' || !platformIdPattern.test(uid)
      || typeof requestId !== 'string' || !platformRequestIdPattern.test(requestId)
      || typeof reason !== 'string' || !reason.trim() || reason.length > 200) {
      throw new PlatformGrantError(400, 'invalid-recovery-request');
    }
    const at = now();
    requireRecentPlatformAuth(authTime, at);
    return store.transaction(async (txn) => {
      const grant = await txn.read('platformAdmins/' + actor);
      if (grant?.active !== true || grant.permissions?.[recoverySupportPermission] !== true) {
        throw new PlatformGrantError(403, 'recovery-support-denied');
      }
      const audit = 'platformAudit/' + requestId;
      const [profile, job, prior] = await Promise.all([
        txn.read('users_public/' + uid), txn.read('accountDeletionJobs/' + uid), txn.read(audit),
      ]);
      if (!profile && !job) throw new PlatformGrantError(404, 'account-not-found');
      if (prior) throw new PlatformGrantError(409, 'recovery-request-used');
      const summary: RecoverySupportSummary = {
        account: job ? 'deleting' : 'registered', devices: 'none', activeDevices: 0, revokedDevices: 0, backup: 'unknown',
      };
      if (!job) {
        const lifecycle = await txn.read('deviceLifecycle/' + uid);
        if (lifecycle) {
          const devices = lifecycle.devices && typeof lifecycle.devices === 'object' ? Object.values(lifecycle.devices) : [];
          summary.devices = 'managed';
          for (const device of devices) {
            const revoked = (device as { revoked?: boolean } | null)?.revoked;
            if (revoked === true) summary.revokedDevices++;
            if (revoked === false) summary.activeDevices++;
          }
          summary.backup = lifecycle.backup ? 'configured' : 'absent';
        } else if (await txn.read('cryptoIdentities/' + uid)) {
          summary.devices = 'legacy';
        } else {
          summary.backup = 'absent';
        }
      }
      txn.create(audit, { action: 'recoverySupportViewed', actorId: actor, targetId: uid, at, reason: reason.trim() });
      return summary;
    });
  };
}
