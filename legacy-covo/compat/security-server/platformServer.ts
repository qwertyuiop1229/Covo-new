import { COVO_LIMITS, generateShortName } from '../../../src/utils/covoModel';
import type { PlatformServerChange, PlatformServerOverview, PlatformServerState } from '../../../src/types/platformControl';
import { PlatformGrantError, platformIdPattern, platformRequestIdPattern, platformServerState, requireRecentPlatformAuth } from './platformAdmin';
import type { SecurityStore } from './store';

const color = /^#[0-9a-f]{6}$/i;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function need(value: unknown, status: number, code: string): asserts value {
  if (!value) throw new PlatformGrantError(status, code);
}
function overview(value: Record<string, unknown>): value is Record<string, unknown> & PlatformServerOverview {
  return typeof value.name === 'string' && value.name.trim().length > 0 && value.name.length <= COVO_LIMITS.SERVER_NAME_MAX
    && typeof value.description === 'string' && value.description.length <= COVO_LIMITS.SERVER_DESC_MAX
    && typeof value.accentColor === 'string' && color.test(value.accentColor);
}

export function createPlatformServerWriter(store: SecurityStore) {
  return async (uid: string, server: string, raw: unknown, authTime: number) => {
    const invalid = 'invalid-server-change';
    need(platformIdPattern.test(uid) && platformIdPattern.test(server) && record(raw) && Object.keys(raw).length === 4, 400, invalid);
    const { requestId, expected, change } = raw;
    const reason = typeof raw.reason === 'string' ? raw.reason.trim() : '';
    need(typeof requestId === 'string' && platformRequestIdPattern.test(requestId) && reason.length > 0 && reason.length <= 200
      && record(expected) && Object.keys(expected).length === 5 && overview(expected)
      && typeof expected.suspended === 'boolean' && typeof expected.revision === 'number'
      && Number.isSafeInteger(expected.revision) && expected.revision >= 0 && record(change) && Object.keys(change).length === 2,
    400, invalid);
    const updatingOverview = change.type === 'overview';
    let command: PlatformServerChange['change'];
    if (updatingOverview) {
      const requested = change.overview;
      need(record(requested) && Object.keys(requested).length === 3 && overview(requested), 400, invalid);
      command = { type: 'overview', overview: { name: requested.name.trim(), description: requested.description.trim(),
        accentColor: requested.accentColor } };
    } else {
      need(change.type === 'suspension' && typeof change.suspended === 'boolean', 400, invalid);
      command = { type: 'suspension', suspended: change.suspended };
    }
    const at = Date.now();
    requireRecentPlatformAuth(authTime, at);
    const previous: PlatformServerState = { name: expected.name, description: expected.description,
      accentColor: expected.accentColor, suspended: expected.suspended, revision: expected.revision };
    const operation = JSON.stringify([previous, command, reason]);
    const permission = updatingOverview ? 'global.servers.manage' : 'global.servers.suspend';
    const path = 'servers/' + server;
    const auditPath = 'platformAudit/' + requestId;
    await store.transaction(async (txn) => {
      const [grant, guild, receipt] = await Promise.all([
        txn.read('platformAdmins/' + uid), txn.read(path), txn.read(auditPath),
      ]);
      need(grant?.active === true && grant.permissions?.['global.servers.list'] === true
        && grant.permissions?.[permission] === true, 403, 'platform-server-denied');
      if (receipt) {
        need(receipt.action === 'platformServerChanged' && receipt.actorId === uid && receipt.serverId === server
          && receipt.operation === operation, 409, 'server-request-conflict');
        return;
      }
      need(guild, 404, 'server-not-found');
      need(guild.deleting !== true, 409, 'server-deleting');
      const current = platformServerState(server, guild);
      need(current.revision < Number.MAX_SAFE_INTEGER && JSON.stringify(current) === JSON.stringify(previous),
        409, 'server-state-conflict');
      const changed = command.type === 'overview' ? command.overview : { suspended: command.suspended };
      const fields = Object.keys(changed).filter((field) => changed[field as keyof typeof changed] !== current[field as keyof PlatformServerState]);
      if (fields.length === 0) return;
      txn.set(path, { ...guild, ...changed, platformRevision: current.revision + 1, updatedAt: new Date(at),
        ...(command.type === 'overview' && fields.includes('name') && { shortName: generateShortName(command.overview.name) }) });
      txn.create(auditPath, { action: 'platformServerChanged', actorId: uid, targetId: server, serverId: server, at, reason, fields, operation,
        ...(command.type === 'suspension' && { suspended: command.suspended }) });
    });
  };
}
