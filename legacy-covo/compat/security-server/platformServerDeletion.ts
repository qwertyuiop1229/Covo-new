import { PlatformGrantError, platformIdPattern, requireRecentPlatformAuth } from './platformAdmin';
import type { SecurityStore, SecurityTransaction } from './store';

const batchSize = 40;
const rootCollections = ['roles', 'events', 'audit', 'bans', 'timeouts', 'retiredRoles', 'retiredChannels', 'expressions', 'expressionImages'];
const childCollections = ['messages', 'reactions', 'mls/state/events', 'mls/state/packages', 'mls/state/moderation', 'mls/state/readReceipts'];
type Stage = 'channels' | 'associated' | 'legacy' | 'final';
type Job = { ownerId: string; name: string; startedBy: string; reason: string; stage: Stage; revision: number; complete?: boolean };

function check(condition: unknown, status: number, code: string): asserts condition {
  if (!condition) throw new PlatformGrantError(status, code);
}
function view(job: Job) {
  return { name: job.name, stage: job.complete ? 'complete' as const : job.stage, revision: job.revision };
}

async function deleteChannelBatch(txn: SecurityTransaction, root: string) {
  const [channel] = await txn.listDeletionChannels(root + '/channels');
  if (!channel) return false;
  const base = root + '/channels/' + channel;
  for (const collection of childCollections) {
    const path = base + '/' + collection;
    const rows = await txn.list(path, batchSize, undefined, undefined, true);
    if (rows.length === 0) continue;
    for (const { id } of rows) txn.delete(path + '/' + id);
    return true;
  }
  txn.delete(base + '/mls/state/retention/v1');
  txn.delete(base + '/mls/receiptAccess');
  txn.delete(base + '/mls/signal');
  txn.delete(base + '/mls/state');
  txn.delete(base);
  return true;
}

async function deleteAssociatedBatch(txn: SecurityTransaction, server: string, root: string) {
  const [members, invites, linked, ...collections] = await Promise.all([
    txn.list(root + '/members', batchSize / 2, undefined, undefined, true),
    txn.list('invites', batchSize, { field: 'serverId', value: server, operator: 'equal' }, undefined, true),
    txn.listServerReferences(server, batchSize),
    ...rootCollections.map((collection) => txn.list(root + '/' + collection, batchSize, undefined, undefined, true)),
  ]);
  check(linked.every((path) => {
    const parts = path.split('/');
    return parts.length === 4 && parts[0] === 'users_private' && platformIdPattern.test(parts[1])
      && parts[2] === 'joinedServers' && parts[3] === server;
  }), 409, 'unexpected-server-reference');
  const paths = [
    ...members.flatMap(({ id }) => [root + '/members/' + id, 'users_private/' + id + '/joinedServers/' + server]),
    ...invites.map(({ id }) => 'invites/' + id),
    ...linked,
    ...collections.flatMap((rows, index) => rows.map(({ id }) => root + '/' + rootCollections[index] + '/' + id)),
  ];
  for (const path of [...new Set(paths)].slice(0, batchSize)) txn.delete(path);
  return paths.length > 0;
}

export function createPlatformServerDeletion(store: SecurityStore, cleanupLegacy?: (server: string) => Promise<void>) {
  return async (uid: string, server: string, mode: 'GET' | 'POST', raw: unknown, authTime: number) => {
    const root = 'servers/' + server;
    const jobPath = 'platformServerDeletions/' + server;
    const at = Date.now();
    if (mode === 'POST') requireRecentPlatformAuth(authTime, at);
    return store.transaction(async (txn) => {
      const [grant, current, saved] = await Promise.all([
        txn.read('platformAdmins/' + uid), txn.read(root), txn.read(jobPath),
      ]);
      check(grant?.active === true && grant.permissions?.['global.servers.list'] === true
        && grant.permissions?.['global.servers.delete'] === true, 403, 'deletion-denied');
      const job = saved as Job | undefined;
      if (mode === 'GET') {
        check(job || current, 404, 'server-not-found');
        return job ? view(job) : { name: String(current?.name ?? server), stage: 'ready' as const, revision: 0 };
      }
      check(raw && typeof raw === 'object' && !Array.isArray(raw), 400, 'invalid-deletion');
      const input = raw as Record<string, unknown>;
      if (input.action === 'start') {
        const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
        check(Object.keys(input).length === 3 && input.confirmation === server && reason.length > 0 && reason.length <= 200,
          400, 'invalid-deletion-confirmation');
        if (job) return view(job);
        check(current && typeof current.ownerId === 'string' && platformIdPattern.test(current.ownerId), 404, 'server-not-found');
        const next: Job = { ownerId: current.ownerId, name: String(current.name ?? server), stage: 'channels',
          startedBy: uid, reason, revision: 1 };
        txn.set(root, { ...current, deleting: true, deletionJob: true, updatedAt: new Date(at) });
        txn.create(jobPath, next);
        txn.create('platformAudit/' + crypto.randomUUID(), {
          action: 'platformServerAdministration', actorId: uid, serverId: server, targetId: server, operation: 'serverDeletionStarted', at, reason,
        });
        return view(next);
      }
      check(Object.keys(input).length === 2 && input.action === 'advance' && typeof input.revision === 'number'
        && Number.isSafeInteger(input.revision) && input.revision >= 1, 400, 'invalid-deletion');
      check(job, 404, 'job-not-found');
      if (job.complete || job.revision !== input.revision) return view(job);
      check(current?.deletionJob === true && current.deleting === true && current.ownerId === job.ownerId, 409, 'deletion-state-conflict');
      const next: Job = { ...job, revision: job.revision + 1 };
      if (job.stage === 'channels') {
        if (!await deleteChannelBatch(txn, root)) next.stage = 'associated';
      } else if (job.stage === 'associated') {
        if (!await deleteAssociatedBatch(txn, server, root)) next.stage = cleanupLegacy ? 'legacy' : 'final';
      } else if (job.stage === 'legacy') {
        check(cleanupLegacy, 409, 'legacy-cleanup-unavailable');
        await cleanupLegacy(server);
        next.stage = 'final';
      } else {
        const ledgerPath = 'serverOwnership/' + job.ownerId;
        const ledger = await txn.read(ledgerPath);
        if (Array.isArray(ledger?.serverIds) && ledger.serverIds.includes(server)) {
          txn.set(ledgerPath, { ...ledger, serverIds: ledger.serverIds.filter((id) => id !== server), changedServer: server });
        }
        txn.set('retiredServers/' + server, { deletedAt: new Date(at) });
        txn.delete(root);
        next.complete = true;
        txn.create('platformAudit/' + crypto.randomUUID(), {
          action: 'platformServerAdministration', actorId: uid, serverId: server, targetId: server,
          operation: 'serverDeletionCompleted', at, reason: job.reason,
        });
      }
      txn.set(jobPath, next);
      return view(next);
    });
  };
}
