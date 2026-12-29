import { platformIdPattern, platformRequestIdPattern, requireRecentPlatformAuth } from './platformAdmin';
import type { SecurityStore } from './store';
import {
  defaultServiceStatus, isFeatureReleased, maintenanceLabels, operationsPermission, releaseLabels, rolloutLabels,
  type MaintenanceKey, type RolloutKey, type ServiceNotice, type ServiceOperations, type ServiceStatus,
} from '../../../src/types/serviceOperations';

export const registrationSettingsPath = 'registrationSettings/current';
const publicPath = 'serviceStatus/current';
const noticePath = 'serviceAnnouncements/current';
const day = 86_400_000;

export class ServiceOperationError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}
function requireOperation(condition: unknown, status: number, code: string): asserts condition {
  if (!condition) throw new ServiceOperationError(status, code);
}

function map(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}
function notice(value: unknown): ServiceNotice | null {
  if (value === null) return null;
  requireOperation(map(value, ['title', 'text', 'start', 'end', 'audience'])
    && typeof value.title === 'string' && value.title.trim().length > 0 && value.title.length <= 80
    && typeof value.text === 'string' && value.text.trim().length > 0 && value.text.length <= 600
    && (value.audience === 'test' || value.audience === 'all')
    && typeof value.start === 'number' && Number.isSafeInteger(value.start) && value.start >= 0
    && typeof value.end === 'number' && Number.isSafeInteger(value.end) && value.end > value.start
    && value.end - value.start <= 90 * day, 400, 'invalid-service-operations');
  return { title: value.title.trim(), text: value.text.trim(), start: value.start, end: value.end, audience: value.audience };
}

function parse(value: unknown): ServiceOperations {
  requireOperation(map(value, ['revision', 'maintenance', 'rollout', 'testers', 'notice'])
    && typeof value.revision === 'number' && Number.isSafeInteger(value.revision) && value.revision >= 0
    && Array.isArray(value.testers) && value.testers.length <= 64 && new Set(value.testers).size === value.testers.length
    && value.testers.every((uid) => typeof uid === 'string' && platformIdPattern.test(uid))
    && value.testers.join(',').length <= 3000
    && map(value.maintenance, Object.keys(maintenanceLabels)) && Object.values(value.maintenance).every((state) => typeof state === 'boolean')
    && map(value.rollout, Object.keys(rolloutLabels)) && Object.values(value.rollout)
      .every((state) => typeof state === 'string' && Object.hasOwn(releaseLabels, state)), 400, 'invalid-service-operations');
  return {
    revision: value.revision, maintenance: value.maintenance as ServiceOperations['maintenance'],
    rollout: value.rollout as ServiceOperations['rollout'], testers: [...value.testers].sort(), notice: notice(value.notice),
  };
}

type StoredOperations = ServiceStatus & { testers: string[] };

export function serviceOperations(raw: Record<string, unknown> | undefined): StoredOperations {
  if (raw?.operations === undefined) return { ...defaultServiceStatus(), testers: [] };
  // This document is write-protected in Rules. The only writer validates the full configuration.
  return raw.operations as StoredOperations;
}

function summary({ revision, maintenance, rollout, notice }: ServiceStatus): ServiceStatus {
  return { revision, maintenance, rollout, notice: notice && { start: notice.start, end: notice.end, audience: notice.audience } };
}

export function requireServiceAccess(settings: Record<string, unknown> | undefined, uid: string,
  feature?: RolloutKey, action?: MaintenanceKey, attachmentParent: 'dm' | 'groups' = 'dm') {
  const state = serviceOperations(settings);
  requireOperation(!state.maintenance.all && (!action || !state.maintenance[action]), 503, 'service-maintenance');
  const effective = { ...summary(state), tester: state.testers.includes(uid) };
  requireOperation(!feature || (isFeatureReleased(effective, feature)
    && (feature !== 'attachments' || isFeatureReleased(effective, attachmentParent))), 403, 'service-feature-unavailable');
  return state;
}

export function createServiceOperations(db: SecurityStore, now = Date.now) {
  return {
    status(uid: string) {
      return db.transaction(async (txn) => {
        const state = serviceOperations(await txn.read(registrationSettingsPath));
        return { ...summary(state), tester: state.testers.includes(uid) };
      });
    },
    async manage(uid: string, authTime: number, value: unknown) {
      requireOperation(platformIdPattern.test(uid), 403, 'service-operations-denied');
      const read = map(value, ['op']) && value.op === 'read';
      const at = now();
      let change: { requestId: string; reason: string; next: ServiceOperations; signature: string } | undefined;
      if (!read) {
        requireOperation(map(value, ['op', 'requestId', 'reason', 'settings']) && value.op === 'save'
          && typeof value.requestId === 'string' && platformRequestIdPattern.test(value.requestId)
          && typeof value.reason === 'string' && value.reason.trim().length > 0 && value.reason.length <= 200, 400, 'invalid-service-operations');
        requireRecentPlatformAuth(authTime, at);
        const next = parse(value.settings);
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([next, value.reason.trim()])));
        const signature = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        change = { requestId: value.requestId, reason: value.reason.trim(), next, signature };
      }
      return db.transaction(async (txn) => {
        const [grant, settings, previous] = await Promise.all([
          txn.read('platformAdmins/' + uid), txn.read(registrationSettingsPath),
          change ? txn.read('platformAudit/' + change.requestId) : undefined,
        ]);
        requireOperation(grant?.active === true && grant.permissions?.[operationsPermission] === true, 403, 'service-operations-denied');
        const current = serviceOperations(settings);
        if (!change) {
          const saved = current.notice ? await txn.read(noticePath) : undefined;
          return { ...current, notice: saved ? notice({ title: saved.title, text: saved.text, ...current.notice }) : null };
        }
        if (previous) {
          requireOperation(previous.action === 'serviceOperationsChanged' && previous.actorId === uid
            && previous.operationHash === change.signature, 409, 'service-operations-changed');
          return;
        }
        requireOperation(current.revision === change.next.revision && current.revision < Number.MAX_SAFE_INTEGER, 409, 'service-operations-changed');
        const next = { ...change.next, revision: current.revision + 1 };
        const oldNotice = current.notice ? await txn.read(noticePath) : undefined;
        const projected = summary(next);
        txn.set(registrationSettingsPath, { revision: 0, ...settings, mode: 'approval', operations: { ...projected, testers: next.testers } });
        txn.set(publicPath, projected);
        if (next.notice) txn.set(noticePath, { revision: next.revision, ...next.notice });
        else if (current.notice) txn.delete(noticePath);
        txn.create('platformAudit/' + change.requestId, {
          action: 'serviceOperationsChanged', actorId: uid, at, reason: change.reason, operationHash: change.signature,
          fields: [
            ...(['maintenance', 'rollout', 'testers'] as const).filter((key) => JSON.stringify(current[key]) !== JSON.stringify(next[key])),
            ...(JSON.stringify(current.notice) !== JSON.stringify(projected.notice)
              || oldNotice?.title !== next.notice?.title || oldNotice?.text !== next.notice?.text ? ['notice'] : []),
          ],
        });
      });
    },
  };
}
