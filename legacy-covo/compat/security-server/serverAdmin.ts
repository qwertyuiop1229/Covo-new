import type { SecurityStore } from './store';
import {
  ALL_SERVER_PERMISSIONS, computeEffectivePermissions, isValidHexColor, isValidRoleName,
} from '../../../src/utils/covoModel';
import type { ServerRole, ServerPermissionsMap } from '../../../src/types/covo';
import type { MlsRoom } from '../../../src/crypto/mlsGroup';
import { platformRequestIdPattern, requireRecentPlatformAuth } from './platformAdmin';

const id = /^[A-Za-z0-9_-]{1,128}$/;
export const serverRoleLimit = 30;
const roleMemberLimit = 100;
export const timeoutMinutes = [0, 1, 5, 10, 60, 1440, 10080] as const;

export class ServerAdminError extends Error {
  constructor(readonly status: number) { super('Server administration denied'); }
}

function requireAdmin(value: unknown, status = 403): asserts value {
  if (!value) throw new ServerAdminError(status);
}

function roleIds(member?: Record<string, unknown>): string[] {
  return Array.isArray(member?.roleIds) ? member.roleIds.filter((value): value is string => typeof value === 'string') : [];
}

function highest(ids: string[], roles: ServerRole[]) {
  const selected = new Set(ids);
  return Math.max(-1, ...roles.filter((role) => selected.has(role.id)).map((role) => role.position));
}

function validateRole(value: any, server: string, existing?: ServerRole): ServerRole {
  requireAdmin(value && typeof value.id === 'string' && id.test(value.id)
    && typeof value.name === 'string' && isValidRoleName(value.name)
    && typeof value.color === 'string' && isValidHexColor(value.color)
    && Number.isInteger(value.position) && value.position >= 0 && value.position <= 1000
    && typeof value.hoist === 'boolean' && value.permissions && typeof value.permissions === 'object', 400);
  const permissions = Object.fromEntries(ALL_SERVER_PERMISSIONS.map(({ key }) => {
    if ((key === 'createExpressions' || key === 'manageExpressions') && value.permissions[key] === undefined) {
      return [key, existing?.permissions[key] ?? false];
    }
    requireAdmin(typeof value.permissions[key] === 'boolean', 400);
    return [key, value.permissions[key]];
  })) as ServerPermissionsMap;
  return { id: value.id, serverId: server, name: value.name.trim(), color: value.color,
    position: value.position, hoist: value.hoist, permissions,
    ...(Number.isSafeInteger(value.revision) && value.revision >= 0 && { revision: value.revision }) };
}

export function canAccessServerChannel(owner: boolean, member: Record<string, any>, channel: Record<string, any>) {
  return owner || member.permissions?.administrator === true || !channel.accessRoleId || roleIds(member).includes(channel.accessRoleId);
}

export function createServerAdminService(store: SecurityStore) {
  return async (uid: string, server: string, body: unknown, credential?: { authTime: number; isDeviceToken: boolean },
    platform?: { requestId: string; reason: string }) => {
    requireAdmin(id.test(uid) && id.test(server) && body && typeof body === 'object' && !Array.isArray(body), 400);
    const input = body as Record<string, unknown>;
    const op = input.op;
    const now = Date.now();
    const root = 'servers/' + server;
    if (platform) {
      requireAdmin(platformRequestIdPattern.test(platform.requestId) && platform.reason.length > 0 && platform.reason.length <= 200, 400);
      requireAdmin(credential && !credential.isDeviceToken);
      requireRecentPlatformAuth(credential.authTime, now);
      requireAdmin(op !== 'moderateMessage' && op !== 'platformModerateMessage', 400);
    }
    if (op === 'moderateMessage' || op === 'platformModerateMessage') {
      const { channel, target, reason } = input;
      requireAdmin(Object.keys(input).length === 4 && typeof channel === 'string' && id.test(channel) && typeof target === 'string'
        && /^[0-9a-f-]{36}$/.test(target) && typeof reason === 'string' && reason.trim().length > 0 && reason.trim().length <= 200, 400);
      const global = op === 'platformModerateMessage';
      const channelPath = root + '/channels/' + channel;
      await store.transaction(async (txn) => {
        const grantPath = global ? 'platformAdmins/' + uid : root + '/members/' + uid;
        const [guild, grant, channelDoc] = await Promise.all([txn.read(root), txn.read(grantPath), txn.read(channelPath)]);
        requireAdmin(guild && grant && guild.deleting !== true && channelDoc && ['text', 'announcement'].includes(channelDoc.type));
        if (global) {
          const age = now / 1000 - (credential?.authTime ?? 0);
          requireAdmin(credential && !credential.isDeviceToken && age >= -5 && age <= 300
            && grant.active === true && grant.permissions?.['global.messages.delete'] === true);
        } else {
          requireAdmin(guild.suspended !== true);
          const owner = guild.ownerId === uid;
          requireAdmin(owner || (!(Number(grant.timeoutUntil) > now)
            && (grant.permissions?.administrator === true || grant.permissions?.manageMessages === true)));
          const effective = channelDoc.parentId ? await txn.read(root + '/channels/' + channelDoc.parentId) : channelDoc;
          requireAdmin(effective && !effective.parentId && canAccessServerChannel(owner, grant, effective));
        }
        const state = channelPath + '/mls/state';
        const tombstone = state + '/moderation/' + target;
        const [saved, event, prior] = await Promise.all([
          txn.read(state), txn.read(state + '/events/' + target), txn.read(tombstone),
        ]);
        requireAdmin(saved && event?.kind === 'message' && event.id === target, 404);
        if (prior) return;
        const room = saved as MlsRoom;
        const seq = (room.moderationSeq ?? 0) + 1;
        const revision = room.revision + 1;
        txn.create(tombstone, { id: target, seq });
        txn.set(state, { ...saved, moderationSeq: seq, revision });
        txn.set(channelPath + '/mls/signal', { seq: room.seq, revision });
        const audit = { action: 'messageRemoved', actorId: uid, channelId: channel, targetId: target, at: now, reason: reason.trim() };
        txn.create(global ? 'platformAudit/' + crypto.randomUUID() : root + '/audit/' + crypto.randomUUID(),
          global ? { ...audit, serverId: server } : audit);
      });
      return;
    }
    const rolesOperation = op === 'saveRole' || op === 'deleteRole' || op === 'assignRoles';
    const channelOperation = op === 'channelAccess' || op === 'createThread' || op === 'deleteChannel'
      || (!!platform && (op === 'createChannel' || op === 'updateChannel'));
    requireAdmin(channelOperation || rolesOperation || op === 'kick' || op === 'ban' || op === 'unban' || op === 'timeout', 400);
    const target = input.target;
    const memberOperation = !channelOperation && op !== 'saveRole' && op !== 'deleteRole';
    if (memberOperation) requireAdmin(typeof target === 'string' && id.test(target) && target !== uid, 400);

    const memberPath = (user: string) => root + '/members/' + user;
    await store.transaction(async (txn) => {
      const receiptPath = platform ? 'platformAudit/' + platform.requestId : undefined;
      const [guild, actor, receipt] = await Promise.all([
        txn.read(root), txn.read(platform ? 'platformAdmins/' + uid : memberPath(uid)),
        receiptPath ? txn.read(receiptPath) : undefined,
      ]);
      requireAdmin(guild && actor && guild.deleting !== true && guild.suspended !== true);
      const request = platform ? JSON.stringify(input) : undefined;
      if (platform) {
        const permission = channelOperation ? 'global.channels.manage' : rolesOperation ? 'global.serverRoles.manage' : 'global.serverMembers.manage';
        requireAdmin(actor.active === true && actor.permissions?.['global.servers.list'] === true && actor.permissions?.[permission] === true);
        if (receipt) {
          requireAdmin(receipt.action === 'platformServerAdministration' && receipt.actorId === uid && receipt.serverId === server
            && receipt.request === request && receipt.reason === platform.reason, 409);
          return;
        }
      }
      // Platform authority is confined to this operation. It does not create a membership or a key.
      const owner = !!platform || guild.ownerId === uid;
      const audit = (action: string, targetId: string, extra = {}) => {
        if (platform && receiptPath) txn.create(receiptPath, { action: 'platformServerAdministration', actorId: uid, serverId: server,
          targetId, operation: action, at: now, reason: platform.reason, request });
        txn.create(root + '/audit/' + crypto.randomUUID(), { action, actorId: uid, targetId, at: now, ...extra });
      };
      if (channelOperation) {
        if (op === 'createChannel' || op === 'updateChannel') {
          requireAdmin(typeof input.name === 'string' && input.name.trim().length > 0 && input.name.trim().length <= 40
            && typeof input.topic === 'string' && input.topic.length <= 200, 400);
          const fields = { name: input.name.trim(), topic: input.topic.trim() };
          if (op === 'createChannel') {
            requireAdmin((await txn.list(root + '/channels', 50)).length < 50, 409);
            const channelId = crypto.randomUUID();
            txn.create(root + '/channels/' + channelId, { ...fields, id: channelId, serverId: server,
              type: 'text', createdBy: uid, createdAt: new Date(now) });
            audit('channelCreated', channelId);
          } else {
            requireAdmin(typeof input.channel === 'string' && id.test(input.channel), 400);
            const path = root + '/channels/' + input.channel;
            const previous = await txn.read(path);
            requireAdmin(previous && previous.name === input.expectedName && (previous.topic ?? '') === input.expectedTopic, 409);
            txn.set(path, { ...previous, ...fields });
            audit('channelUpdated', input.channel);
          }
          return;
        }
        const channelId = op === 'createThread' ? input.parent : input.channel;
        requireAdmin(typeof channelId === 'string' && id.test(channelId), 400);
        const channelPath = root + '/channels/' + channelId;
        const channel = await txn.read(channelPath);
        requireAdmin(channel && ['text', 'announcement'].includes(channel.type));
        if (platform && op !== 'createThread') requireAdmin((channel.accessRoleId ?? null) === input.expectedAccessRoleId, 409);
        requireAdmin(owner || !(Number(actor.timeoutUntil) > now));
        if (op === 'deleteChannel') {
          requireAdmin(owner || actor.permissions?.administrator === true || actor.permissions?.manageChannels === true);
          const effective = channel.parentId ? await txn.read(root + '/channels/' + channel.parentId) : channel;
          requireAdmin(effective && canAccessServerChannel(owner, actor, effective));
          if (!channel.parentId) {
            const channels = await txn.list(root + '/channels', 101);
            requireAdmin(channels.some(({ id, data }) => id !== channelId && !data.parentId), 409);
          }
          const children = channel.parentId ? [] : await txn.list(root + '/channels', 101, { field: 'parentId', value: channelId, operator: 'equal' });
          requireAdmin(children.length <= 100, 409);
          for (const targetId of [channelId, ...children.map(({ id }) => id)]) {
            txn.create(root + '/retiredChannels/' + targetId, { deletedAt: new Date(now) });
            txn.delete(root + '/channels/' + targetId);
          }
          audit('channelDeleted', channelId, { label: channel.name });
          return;
        }
        requireAdmin(!channel.parentId);
        requireAdmin(canAccessServerChannel(owner, actor, channel));
        if (op === 'channelAccess') {
          requireAdmin(owner || actor.permissions?.administrator === true);
          requireAdmin(input.roleId === null || (typeof input.roleId === 'string' && id.test(input.roleId)), 400);
          if (input.roleId) requireAdmin(await txn.read(root + '/roles/' + input.roleId), 409);
          const { accessRoleId: _before, ...rest } = channel;
          txn.set(channelPath, { ...rest, ...(input.roleId && { accessRoleId: input.roleId }) });
          audit('channelAccess', channelId, { channelId });
        } else {
          requireAdmin(owner || actor.permissions?.administrator === true || actor.permissions?.manageChannels === true);
          requireAdmin(typeof input.name === 'string' && input.name.trim().length >= 1 && input.name.trim().length <= 40, 400);
          const channels = await txn.list(root + '/channels', 50);
          requireAdmin(channels.length < 50 && channels.filter((row) => row.data.parentId === channelId).length < 20, 409);
          const threadId = crypto.randomUUID();
          txn.create(root + '/channels/' + threadId, { id: threadId, serverId: server, name: input.name.trim(),
            parentId: channelId, type: 'text', topic: '', createdBy: uid, createdAt: new Date(now) });
          if (platform) audit('threadCreated', threadId, { channelId });
        }
        return;
      }
      if (!owner) requireAdmin(rolesOperation ? actor.permissions?.manageRoles === true
        : actor.permissions?.kickMembers === true || actor.permissions?.administrator === true);
      const actorIds = roleIds(actor);
      const targetId = typeof target === 'string' ? target : '';
      const roleRows = await txn.list(root + '/roles', serverRoleLimit + 1);
      requireAdmin(roleRows.length <= serverRoleLimit, 409);
      const roles = roleRows.map(({ id, data }) => ({ ...data, id, serverId: server }) as ServerRole);
      const actorPermissions = computeEffectivePermissions(owner, actorIds, roles);
      if (!owner) {
        requireAdmin(!(Number(actor.timeoutUntil) > now));
        requireAdmin(rolesOperation
          ? actorPermissions.manageRoles && roleRows.some((row) => actorIds.includes(row.id) && row.data.delegation === true && row.data.permissions?.manageRoles === true)
          : actorPermissions.kickMembers);
      }
      const actorRank = highest(actorIds, roles);
      const manageableRole = (role: ServerRole) => owner || (role.position < actorRank
        && !role.permissions.administrator && !role.permissions.manageRoles
        && ALL_SERVER_PERMISSIONS.every(({ key }) => !role.permissions[key] || actorPermissions[key]));
      const canGrantChange = (before: ServerPermissionsMap, after: ServerPermissionsMap) => owner
        || ALL_SERVER_PERMISSIONS.every(({ key }) => before[key] || !after[key] || actorPermissions[key]);

      if (op === 'saveRole' || op === 'deleteRole') {
        const next = op === 'saveRole' ? validateRole(input.role, server, roles.find(role => role.id === (input.role as { id?: unknown } | undefined)?.id)) : undefined;
        const targetRole = next?.id ?? input.roleId;
        requireAdmin(typeof targetRole === 'string' && id.test(targetRole), 400);
        const prior = roles.find((role) => role.id === targetRole);
        if (platform) requireAdmin(!roleIds(await txn.read(memberPath(uid))).includes(targetRole));
        requireAdmin((prior || next) && (!prior || manageableRole(prior)) && (!next || manageableRole(next)));
        requireAdmin(prior || roles.length < serverRoleLimit, 409);
        if (!prior) requireAdmin(!await txn.read(root + '/retiredRoles/' + targetRole), 409);
        const previousRevision = prior?.revision ?? 0;
        requireAdmin((next ? next.revision ?? 0 : input.revision) === previousRevision, 409);
        if (platform && !next) requireAdmin((await txn.list(root + '/channels', 1,
          { field: 'accessRoleId', value: targetRole, operator: 'equal' })).length === 0, 409);
        const changesPermissions = !next || (prior && ALL_SERVER_PERMISSIONS.some(({ key }) => prior.permissions[key] !== next.permissions[key]));
        const members = changesPermissions ? await txn.list(root + '/members', roleMemberLimit + 1, { field: 'roleIds', value: targetRole }) : [];
        requireAdmin(members.length <= roleMemberLimit, 409);
        if (!owner) requireAdmin(members.every(({ id, data }) => id !== uid && id !== guild.ownerId
          && highest(roleIds(data), roles) < actorRank && !computeEffectivePermissions(false, roleIds(data), roles).administrator));
        const after = [...roles.filter((role) => role.id !== targetRole), ...(next ? [next] : [])];
        if (next) txn.set(root + '/roles/' + targetRole, { ...next, revision: previousRevision + 1, delegation: owner ? next.permissions.manageRoles : false,
          createdAt: roleRows.find((row) => row.id === targetRole)?.data.createdAt ?? new Date(now), updatedAt: new Date(now) });
        else {
          txn.create(root + '/retiredRoles/' + targetRole, { deletedAt: new Date(now) });
          txn.delete(root + '/roles/' + targetRole);
        }
        for (const row of members) {
          const ids = roleIds(row.data).filter((key) => next || key !== targetRole);
          const permissions = computeEffectivePermissions(row.id === guild.ownerId, ids, after);
          requireAdmin(canGrantChange(computeEffectivePermissions(row.id === guild.ownerId, roleIds(row.data), roles), permissions));
          txn.set(memberPath(row.id), { ...row.data, roleIds: ids, permissions });
        }
        audit(next ? (prior ? 'roleUpdated' : 'roleCreated') : 'roleDeleted', targetRole, { label: next?.name ?? prior?.name ?? '' });
        return;
      }

      requireAdmin(targetId !== guild.ownerId);
      const banPath = root + '/bans/' + targetId;
      const [member, ban] = await Promise.all([txn.read(memberPath(targetId)), txn.read(banPath)]);
      if (op === 'unban') {
        requireAdmin(ban, 409);
        if (platform) requireAdmin(ban.at === input.expectedBanAt, 409);
        requireAdmin(owner || (ban.protected !== true && Number(ban.rank) < actorRank));
        txn.delete(banPath);
        audit('serverUnban', targetId);
        return;
      }
      requireAdmin(member, 409);
      if (platform) {
        const joined = member.joinedAt;
        const joinedAt = typeof joined?.toMillis === 'function' ? Math.floor(joined.toMillis()) : Date.parse(joined?.value ?? '');
        requireAdmin((Number.isFinite(joinedAt) ? joinedAt : null) === input.expectedJoinedAt, 409);
        if (op === 'timeout') requireAdmin((Number(member.timeoutUntil) || 0) === input.expectedTimeoutUntil, 409);
      }
      const previousIds = roleIds(member);
      const targetRank = highest(previousIds, roles);
      const protectedMember = computeEffectivePermissions(false, previousIds, roles).administrator || member.permissions?.administrator === true;
      requireAdmin(owner || (!protectedMember && targetRank < actorRank));
      if (op === 'assignRoles') {
        requireAdmin(Array.isArray(input.roleIds) && input.roleIds.length <= 20
          && input.roleIds.every((value: unknown) => typeof value === 'string' && id.test(value)), 400);
        requireAdmin(Array.isArray(input.expectedRoleIds) && input.expectedRoleIds.length === previousIds.length
          && previousIds.every((key) => (input.expectedRoleIds as unknown[]).includes(key)), 409);
        const nextIds = [...new Set(input.roleIds as string[])];
        requireAdmin(nextIds.every((key) => roles.some((role) => role.id === key)));
        const changed = [...nextIds.filter((key) => !previousIds.includes(key)), ...previousIds.filter((key) => !nextIds.includes(key))];
        if (!changed.length) return;
        requireAdmin(owner || changed.every((key) => roles.some((role) => role.id === key && manageableRole(role))));
        const permissions = computeEffectivePermissions(false, nextIds, roles);
        requireAdmin(canGrantChange(computeEffectivePermissions(false, previousIds, roles), permissions));
        txn.set(memberPath(targetId), { ...member, roleIds: nextIds, permissions });
        audit('rolesAssigned', targetId, { label: nextIds.map((key) => roles.find((role) => role.id === key)?.name).filter(Boolean).join('、').slice(0, 300) });
        return;
      }
      if (op === 'timeout') {
        const minutes = input.minutes;
        requireAdmin(typeof minutes === 'number' && timeoutMinutes.some((allowed) => allowed === minutes), 400);
        const until = minutes ? now + minutes * 60000 : 0;
        txn.set(memberPath(targetId), { ...member, timeoutUntil: until });
        const timeoutPath = root + '/timeouts/' + targetId;
        if (until) txn.set(timeoutPath, { until: new Date(until) });
        else txn.delete(timeoutPath);
        audit(minutes ? 'timeout' : 'timeoutCleared', targetId, { minutes });
        return;
      }
      if (op === 'ban') {
        requireAdmin(!ban, 409);
        txn.create(banPath, { uid: targetId, by: uid, at: now, rank: targetRank, protected: protectedMember });
      }
      txn.delete(memberPath(targetId));
      txn.delete('users_private/' + targetId + '/joinedServers/' + server);
      txn.set(root, { ...guild, memberCount: Math.max(1, (Number(guild.memberCount) || 2) - 1), updatedAt: new Date(now) });
      audit(op === 'ban' ? 'serverBan' : 'kick', targetId);
    });
  };
}
