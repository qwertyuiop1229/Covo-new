import type { SecurityStore } from './store';
import type { AuditAction, AuditEntry } from '../../../src/types/platformControl';

export const platformAuditPermission = 'global.audit.read';
export type PlatformAuditPosition = { at: number; id: string };
export type PlatformAuditQuery = {
  action?: AuditAction;
  after?: PlatformAuditPosition;
  limit: number;
};
export const platformAuditFields = ['action', 'at', 'actorId', 'targetId', 'reason', 'serverId', 'channelId', 'fields', 'suspended', 'operation', 'mode', 'feature', 'hours',
  'before.active', 'before.owner', 'before.permissions', 'before.revision',
  'after.active', 'after.owner', 'after.permissions', 'after.revision'];

const pageSize = 25;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
function isAction(action: unknown): action is AuditAction {
  return action === 'platformGrantChanged' || action === 'messageRemoved' || action === 'platformServerChanged' || action === 'platformServerAdministration'
    || action === 'accountAccessChanged' || action === 'registrationChanged' || action === 'serviceOperationsChanged' || action === 'recoverySupportViewed';
}

export function parsePlatformAuditQuery(params: URLSearchParams): PlatformAuditQuery | null {
  const keys = Array.from(params.keys());
  if (keys.some((key) => key !== 'action' && key !== 'after') || new Set(keys).size !== keys.length) return null;
  const action = params.get('action');
  if (action !== null && !isAction(action)) return null;
  const cursor = params.get('after');
  if (cursor === null) return { action: action ?? undefined, limit: pageSize + 1 };
  const [filter, timestamp, id, extra] = cursor.split('.');
  const at = Number(timestamp);
  if (filter !== (action ?? 'all') || extra !== undefined || !/^\d{1,16}$/.test(timestamp ?? '')
    || !Number.isSafeInteger(at) || typeof id !== 'string' || !idPattern.test(id)) return null;
  return { action: action ?? undefined, after: { at, id }, limit: pageSize + 1 };
}

function safeId(value: unknown) {
  return typeof value === 'string' && idPattern.test(value) ? value : null;
}

function grantSnapshot(value: Record<string, unknown> | undefined) {
  if (!value || typeof value.active !== 'boolean' || typeof value.owner !== 'boolean'
    || !Number.isSafeInteger(value.revision) || !Array.isArray(value.permissions)) return null;
  return { active: value.active, owner: value.owner, revision: value.revision as number,
    permissions: value.permissions.filter((permission): permission is string => typeof permission === 'string'
      && /^global(?:\.[a-z][A-Za-z0-9]*)+$/.test(permission)) };
}

export function createPlatformAuditReader(store: SecurityStore) {
  return async (uid: string, query: PlatformAuditQuery) => {
    if (!idPattern.test(uid)) return null;
    return store.transaction(async (txn) => {
      const grant = await txn.read('platformAdmins/' + uid);
      if (grant?.active !== true || grant.permissions?.[platformAuditPermission] !== true) return null;
      const page = await txn.readPlatformAudit(query);
      const rows = page.slice(0, pageSize);
      const nextPosition = page.length > pageSize ? rows.at(-1) : undefined;
      if (nextPosition && (!Number.isSafeInteger(nextPosition.data.at) || nextPosition.data.at < 0 || !idPattern.test(nextPosition.id))) {
        throw new Error('Invalid platform audit position');
      }
      const entries = rows.flatMap<AuditEntry>(({ id, data }) => {
        if (!isAction(data.action) || !Number.isSafeInteger(data.at) || data.at < 0) return [];
        const common = { id, at: data.at as number, actorId: safeId(data.actorId), targetId: safeId(data.targetId),
          reason: typeof data.reason === 'string' ? data.reason.slice(0, 200) : null };
        if (data.action === 'platformGrantChanged') return [{ ...common, action: data.action, before: grantSnapshot(data.before), after: grantSnapshot(data.after) }];
        if (data.action === 'accountAccessChanged' || data.action === 'registrationChanged') {
          return [{ ...common, action: data.action, operation: safeId(data.operation), mode: safeId(data.mode),
            feature: safeId(data.feature), hours: Number.isInteger(data.hours) ? data.hours as number : null }];
        }
        if (data.action === 'serviceOperationsChanged') return [{ ...common, action: data.action,
          fields: Array.isArray(data.fields) ? data.fields.filter((field) => ['maintenance', 'rollout', 'notice', 'testers'].includes(field)) : [] }];
        if (data.action === 'platformStorageDeleted') return [{ ...common, action: data.action, kind: safeId(data.kind) ?? 'unknown', file: safeId(data.file) ?? undefined }];
        if (data.action === 'recoverySupportViewed') return [{ ...common, action: data.action }];
        const serverId = safeId(data.serverId);
        if (data.action === 'platformServerAdministration') return [{ ...common, action: data.action, serverId, operation: safeId(data.operation) }];
        if (data.action === 'messageRemoved') return [{ ...common, action: data.action, serverId, channelId: safeId(data.channelId) }];
        return [{ ...common, action: data.action, serverId, suspended: typeof data.suspended === 'boolean' ? data.suspended : null,
          fields: Array.isArray(data.fields) ? data.fields.filter((field) => ['name', 'description', 'accentColor', 'suspended'].includes(field)) : [] }];
      });
      return { entries, next: nextPosition ? [query.action ?? 'all', nextPosition.data.at, nextPosition.id].join('.') : null };
    });
  };
}
