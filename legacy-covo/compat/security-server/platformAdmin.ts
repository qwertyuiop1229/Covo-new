import type { SecurityStore } from './store';
import { platformAuditPermission } from './platformAudit';
import { recoverySupportPermission } from '../../../src/types/recoverySupport';
import { storageReadPermission } from '../../../src/types/platformStorage';
import { operationsPermission } from '../../../src/types/serviceOperations';
import { accessPermissions, isAccountUnavailable } from '../../../src/types/accountAccess';
import { reportPermissions } from '../../../src/types/reports';
import { diagnosticPermissions } from '../../../src/types/platformDiagnostics';
import { platformPermissions, type PlatformGrantView, type PlatformPermission } from '../../../src/types/platformControl';

export const platformIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
export const platformRequestIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const idPattern = platformIdPattern;
const requestIdPattern = platformRequestIdPattern;
const registryPath = 'platformSecurity/owners';
const rolesPermission = 'global.roles.manage';
const supportedPermissions = Object.keys(platformPermissions) as PlatformPermission[];
const maxOwners = 10;

export class PlatformGrantError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

function requireGrant(condition: unknown, status: number, code: string): asserts condition {
  if (!condition) throw new PlatformGrantError(status, code);
}

function parseGrantChange(raw: unknown) {
  requireGrant(raw && typeof raw === 'object' && !Array.isArray(raw), 400, 'invalid-grant-change');
  const input = raw as Record<string, unknown>;
  const { requestId, expectedRevision, active, owner, permissions } = input;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  requireGrant(Object.keys(input).length === 6 && typeof requestId === 'string' && requestIdPattern.test(requestId)
    && typeof expectedRevision === 'number' && Number.isSafeInteger(expectedRevision) && expectedRevision >= 0
    && typeof active === 'boolean' && typeof owner === 'boolean' && Array.isArray(permissions)
    && permissions.length <= supportedPermissions.length
    && new Set(permissions).size === permissions.length
    && permissions.every((permission) => supportedPermissions.includes(permission))
    && (active || (!owner && permissions.length === 0))
    && (!active || owner || permissions.length > 0) && reason.length > 0 && reason.length <= 200,
  400, 'invalid-grant-change');
  return { requestId, expectedRevision, active, owner, permissions: (permissions as string[]).sort(), reason };
}

function enabledPermissions(grant: Record<string, unknown> | undefined) {
  const permissions = grant?.permissions;
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return [];
  return Object.entries(permissions).filter(([, enabled]) => enabled === true).map(([permission]) => permission).sort();
}

function readOwnerIds(value: unknown): string[] | undefined {
  if (Array.isArray(value) && value.length > 0 && value.length <= maxOwners && new Set(value).size === value.length
    && value.every((id) => typeof id === 'string' && idPattern.test(id))) return value;
}

function canManageTarget(uid: string, target: string, owners: string[], actorPermissions: string[], targetPermissions: string[]) {
  return owners.includes(uid) || (actorPermissions.includes(rolesPermission) && target !== uid && !owners.includes(target)
    && !targetPermissions.includes(rolesPermission) && targetPermissions.every((permission) => actorPermissions.includes(permission)));
}

export function createPlatformGrantWriter(store: SecurityStore, now = Date.now) {
  return async (uid: string, target: string, body: unknown, authTime: number) => {
    requireGrant(idPattern.test(uid) && idPattern.test(target), 400, 'invalid-account');
    const change = parseGrantChange(body);
    const at = now();
    requireRecentPlatformAuth(authTime, at);

    await store.transaction(async (txn) => {
      const actorPath = 'platformAdmins/' + uid;
      const targetPath = 'platformAdmins/' + target;
      const receiptPath = 'platformAudit/' + change.requestId;
      const [registry, actor, prior, receipt] = await Promise.all([
        txn.read(registryPath), txn.read(actorPath), txn.read(targetPath), txn.read(receiptPath),
      ]);
      const owners = readOwnerIds(registry?.ownerIds);
      requireGrant(owners, 403, 'owner-registry-unavailable');

      const actorIsOwner = owners.includes(uid);
      const targetIsOwner = owners.includes(target);
      const actorPermissions = enabledPermissions(actor);
      requireGrant(actor?.active === true && (actorIsOwner || actorPermissions.includes(rolesPermission)), 403, 'grant-denied');
      if (receipt) {
        requireGrant(receipt.action === 'platformGrantChanged' && receipt.actorId === uid && receipt.targetId === target
          && receipt.before?.revision === change.expectedRevision && receipt.after?.active === change.active
          && receipt.after?.owner === change.owner && receipt.reason === change.reason
          && JSON.stringify(receipt.requestedPermissions ?? receipt.after?.permissions) === JSON.stringify(change.permissions),
        409, 'grant-request-conflict');
        // An earlier request may have committed before a later edit. Never
        // report that superseded change as the target's current permissions.
        requireGrant(prior?.revision === receipt.after.revision && prior?.active === change.active
          && targetIsOwner === change.owner
          && JSON.stringify(enabledPermissions(prior)) === JSON.stringify(receipt.after.permissions),
        409, 'grant-revision-conflict');
        return;
      }
      const previousPermissions = enabledPermissions(prior);
      requireGrant(canManageTarget(uid, target, owners, actorPermissions, previousPermissions), 403, 'grant-denied');
      if (!actorIsOwner) {
        requireGrant(!change.owner && !change.permissions.includes(rolesPermission)
          && change.permissions.every((permission) => actorPermissions.includes(permission)),
        403, 'grant-denied');
      }
      const revision = prior?.revision ?? 0;
      requireGrant(Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER
        && revision === change.expectedRevision, 409, 'grant-revision-conflict');
      requireGrant(!targetIsOwner || change.owner || owners.length > 1, 409, 'last-service-owner');
      requireGrant(!change.owner || targetIsOwner || owners.length < maxOwners, 409, 'owner-limit');
      requireGrant(change.active || prior, 404, 'grant-not-found');
      const previousKnown = previousPermissions.filter((permission) => Object.hasOwn(platformPermissions, permission));
      requireGrant(prior?.active !== change.active || targetIsOwner !== change.owner
        || JSON.stringify(previousKnown) !== JSON.stringify(change.permissions), 409, 'grant-unchanged');
      if (targetIsOwner && !change.owner && uid === target) {
        const remaining = await Promise.all(owners.filter((owner) => owner !== target)
          .map((owner) => txn.read('platformAdmins/' + owner)));
        requireGrant(remaining.some((grant) => grant?.active === true), 409, 'last-service-owner');
      }
      if (change.active) {
        const [profile, access] = await Promise.all([txn.read('users_public/' + target), txn.read('accountRestrictions/' + target)]);
        requireGrant(profile, 404, 'account-not-found');
        requireGrant(!isAccountUnavailable(access, at), 403, 'account-unavailable');
      }

      if (targetIsOwner !== change.owner) {
        const nextOwners = change.owner ? [...owners, target] : owners.filter((owner) => owner !== target);
        txn.set(registryPath, { ...registry, ownerIds: nextOwners.sort() });
      }
      const permissions = change.active
        ? [...change.permissions, ...previousPermissions.filter((permission) => !Object.hasOwn(platformPermissions, permission))].sort()
        : [];
      txn.set(targetPath, { ...prior, active: change.active,
        permissions: Object.fromEntries(permissions.map((permission) => [permission, true])), revision: revision + 1 });
      txn.create(receiptPath, {
        action: 'platformGrantChanged', actorId: uid, targetId: target, at, reason: change.reason,
        requestedPermissions: change.permissions,
        before: { active: prior?.active === true, owner: targetIsOwner, permissions: previousPermissions, revision },
        after: { active: change.active, owner: change.owner, permissions, revision: revision + 1 },
      });
    });
  };
}

export function requireRecentPlatformAuth(authTime: number, at: number) {
  const age = Math.floor(at / 1000) - authTime;
  requireGrant(Number.isSafeInteger(authTime) && age >= 0 && age <= 300, 403, 'reauthentication-required');
}

export function createPlatformGrantReader(store: SecurityStore) {
  return async (uid: string, target: string): Promise<PlatformGrantView> => {
    requireGrant(idPattern.test(uid) && idPattern.test(target), 400, 'invalid-account');
    return store.transaction(async (txn) => {
      const [registry, actor, prior] = await Promise.all([
        txn.read(registryPath), txn.read('platformAdmins/' + uid), txn.read('platformAdmins/' + target),
      ]);
      const owners = readOwnerIds(registry?.ownerIds);
      requireGrant(owners, 403, 'owner-registry-unavailable');
      const actorPermissions = enabledPermissions(actor);
      const permissions = enabledPermissions(prior);
      requireGrant(actor?.active === true && canManageTarget(uid, target, owners, actorPermissions, permissions), 403, 'grant-denied');
      const profile = await txn.read('users_public/' + target);
      requireGrant(profile || prior, 404, 'account-not-found');
      const canChangeOwner = owners.includes(uid);
      return { uid: target, displayName: typeof profile?.displayName === 'string' ? profile.displayName : target,
        hasGrant: !!prior, active: prior?.active === true, owner: owners.includes(target), permissions,
        revision: prior?.revision ?? 0, canChangeOwner,
        assignablePermissions: supportedPermissions.filter((permission) => canChangeOwner
          || (permission !== rolesPermission && actorPermissions.includes(permission))) };
    });
  };
}

export function createPlatformAdminReader(store: SecurityStore) {
  return async (uid: string, cursor: string, control = false, accessOnly = false) => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || (cursor && !/^[A-Za-z0-9_-]{1,128}$/.test(cursor))) return null;
    return store.transaction(async (txn) => {
      const grant = await txn.read('platformAdmins/' + uid);
      if (grant?.active !== true) return null;
      const canList = grant.permissions?.['global.servers.list'] === true;
      const canManageServers = canList && grant.permissions?.['global.servers.manage'] === true;
      const canSuspendServers = canList && grant.permissions?.['global.servers.suspend'] === true;
      const canReadAudit = grant.permissions?.[platformAuditPermission] === true;
      const canInspectRecovery = grant.permissions?.[recoverySupportPermission] === true;
      const canReadStorage = grant.permissions?.[storageReadPermission] === true;
      const canManageOperations = grant.permissions?.[operationsPermission] === true;
      const canManageRegistration = grant.permissions?.[accessPermissions.registration] === true;
      const canRestrictAccounts = grant.permissions?.[accessPermissions.accounts] === true;
      const canReadReports = grant.permissions?.[reportPermissions.read] === true;
      const canReadDiagnostics = grant.permissions?.[diagnosticPermissions.list] === true;
      // The settings link only asks whether ANY console section is available.
      const directAccess = canList || canReadAudit || canReadDiagnostics || canReadReports || canManageRegistration
        || canRestrictAccounts || canManageOperations || canReadStorage || canInspectRecovery;
      const owners = control && !(accessOnly && directAccess) ? readOwnerIds((await txn.read(registryPath))?.ownerIds) : undefined;
      const canManageGrants = !!owners && (owners.includes(uid) || grant.permissions?.[rolesPermission] === true);
      if (!canList && !(control && (canReadAudit || canManageGrants || canReadDiagnostics || canReadReports || canManageRegistration || canRestrictAccounts || canManageOperations || canReadStorage || canInspectRecovery))) return null;
      const list = canList && !accessOnly ? await txn.list('servers', 26, undefined, cursor) : [];
      const servers = list.slice(0, 25).map(({ id, data }) => ({
        id,
        name: typeof data.name === 'string' ? data.name : id,
        ownerId: typeof data.ownerId === 'string' ? data.ownerId : null,
        memberCount: Number.isSafeInteger(data.memberCount) ? data.memberCount as number : null,
        deleting: data.deleting === true,
        ...(control && { suspended: data.suspended === true,
          ...((canManageServers || canSuspendServers) && { management: platformServerState(id, data) }) }),
      }));
      return {
        servers,
        next: list.length > servers.length ? servers.at(-1)!.id : null,
        canModerate: grant.permissions?.['global.messages.delete'] === true,
        ...(control && { capabilities: { canList, canManageGrants, canReadAudit,
          ...(canManageOperations && { canManageOperations }), ...(canReadStorage && { canReadStorage }), ...(canInspectRecovery && { canInspectRecovery }),
          ...(canManageRegistration && { canManageRegistration }), ...(canRestrictAccounts && { canRestrictAccounts }), ...(canReadReports && { canReadReports,
          canManageReports: grant.permissions?.[reportPermissions.manage] === true }), ...(canReadDiagnostics && { canReadDiagnostics,
          canExportDiagnostics: grant.permissions?.[diagnosticPermissions.export] === true,
          canManageDiagnostics: grant.permissions?.[diagnosticPermissions.status] === true }) } }),
        ...(control && { canManageServers, canSuspendServers }),
        ...(control && { canDeleteServers: canList && grant.permissions?.['global.servers.delete'] === true }),
        ...(control && { canAdministerServers: canList && ['global.channels.manage', 'global.serverRoles.manage', 'global.serverMembers.manage']
          .some((permission) => grant.permissions?.[permission] === true) }),
      };
    });
  };
}

export function platformServerState(id: string, data: Record<string, unknown>) {
  return {
    name: typeof data.name === 'string' ? data.name : id,
    description: typeof data.description === 'string' ? data.description : '',
    accentColor: typeof data.accentColor === 'string' ? data.accentColor : '#5865F2',
    suspended: data.suspended === true,
    revision: typeof data.platformRevision === 'number' ? data.platformRevision : 0,
  };
}
