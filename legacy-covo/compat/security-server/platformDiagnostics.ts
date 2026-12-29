import { platformIdPattern, platformRequestIdPattern } from './platformAdmin';
import { diagnosticCodes } from '../../../src/security/diagnosticSchema';
import { diagnosticPermissions, type DiagnosticFilters, type DiagnosticOperation, type DiagnosticPosition } from '../../../src/types/platformDiagnostics';
import type { SecurityStore } from './store';

const uidPattern = platformIdPattern;
const reportIdPattern = platformRequestIdPattern;

function object(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
}

function status(value: unknown): value is 'new' | 'reviewed' {
  return value === 'new' || value === 'reviewed';
}

function position(value: unknown): value is DiagnosticPosition {
  return object(value, ['expiresAt', 'uid', 'id']) && typeof value.expiresAt === 'number'
    && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 && typeof value.uid === 'string'
    && uidPattern.test(value.uid) && typeof value.id === 'string' && reportIdPattern.test(value.id);
}

export function parsePlatformDiagnostic(value: unknown): DiagnosticOperation | undefined {
  if (!object(value, ['op', 'filters', 'after', 'target', 'targets', 'expected', 'status'])) return;
  if (value.op === 'status') {
    if (!object(value, ['op', 'target', 'expected', 'status']) || !position(value.target)
      || !status(value.expected) || !status(value.status) || value.status === value.expected) return;
    return { op: 'status', target: value.target, expected: value.expected, status: value.status };
  }
  if (value.op === 'export') {
    if (!object(value, ['op', 'targets']) || !Array.isArray(value.targets) || value.targets.length < 1
      || value.targets.length > 20 || !value.targets.every(position)) return;
    const keys = value.targets.map(({ uid, id }) => uid + ':' + id);
    if (new Set(keys).size !== keys.length) return;
    return { op: 'export', targets: value.targets };
  }
  if (value.op !== 'list' || !object(value, ['op', 'filters', 'after'])
    || (value.after !== undefined && !position(value.after))) return;
  const filters = value.filters;
  if (!object(filters, ['source', 'version', 'uid', 'status'])) return;
  if (filters.uid !== undefined && (typeof filters.uid !== 'string' || !uidPattern.test(filters.uid))) return;
  if (filters.version !== undefined && (typeof filters.version !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(filters.version))) return;
  if (filters.source !== undefined && (typeof filters.source !== 'string' || !Object.hasOwn(diagnosticCodes, filters.source))) return;
  if (filters.status !== undefined && !status(filters.status)) return;
  return { op: value.op, filters: filters as DiagnosticFilters, after: value.after as DiagnosticPosition | undefined };
}

export async function canAccessPlatformDiagnostics(store: SecurityStore, uid: string, op: DiagnosticOperation['op']) {
  if (!uidPattern.test(uid)) return false;
  return store.transaction(async (txn) => {
    const grant = await txn.read('platformAdmins/' + uid);
    return grant?.active === true && grant.permissions?.[diagnosticPermissions.list] === true
      && grant.permissions?.[diagnosticPermissions[op]] === true;
  });
}
