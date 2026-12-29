import type { SecurityStore } from './store';
import { platformIdPattern, PlatformGrantError } from './platformAdmin';
import { normalizePermissionsMap } from '../../../src/utils/covoModel';

export function createPlatformServerAdministrationReader(store: SecurityStore) {
  return async (uid: string, id: string, member: string | null) => {
    if (member !== null && !platformIdPattern.test(member)) throw new PlatformGrantError(400, 'invalid-account');
    const root = 'servers/' + id;
    return store.transaction(async (txn) => {
      const [grant, server] = await Promise.all([txn.read('platformAdmins/' + uid), txn.read(root)]);
      const channelsAllowed = grant?.permissions?.['global.channels.manage'] === true;
      const rolesAllowed = grant?.permissions?.['global.serverRoles.manage'] === true;
      const membersAllowed = grant?.permissions?.['global.serverMembers.manage'] === true;
      if (grant?.active !== true || grant.permissions?.['global.servers.list'] !== true
        || !(channelsAllowed || rolesAllowed || membersAllowed)) throw new PlatformGrantError(403, 'grant-denied');
      if (!server || server.deleting || server.suspended) throw new PlatformGrantError(409, 'server-unavailable');
      if (member !== null) {
        if (!rolesAllowed && !membersAllowed) throw new PlatformGrantError(403, 'grant-denied');
        const [entry, ban] = await Promise.all([txn.read(root + '/members/' + member), txn.read(root + '/bans/' + member)]);
        if (!entry && !ban) throw new PlatformGrantError(404, 'account-not-found');
        const stamp = entry?.joinedAt;
        const joinedAt = typeof stamp?.toMillis === 'function' ? Math.floor(stamp.toMillis()) : Date.parse(stamp?.value ?? '');
        return { uid: member, present: !!entry, protected: member === server.ownerId || member === uid,
          roleIds: Array.isArray(entry?.roleIds) ? entry.roleIds.filter((id) => typeof id === 'string') : [],
          joinedAt: Number.isFinite(joinedAt) ? joinedAt : null,
          timeoutUntil: Number(entry?.timeoutUntil) || 0, banAt: typeof ban?.at === 'number' ? ban.at : null };
      }
      const [channels, roles] = await Promise.all([
        channelsAllowed ? txn.list(root + '/channels', 50) : [],
        channelsAllowed || rolesAllowed ? txn.list(root + '/roles', 30) : [],
      ]);
      return { channelsAllowed, rolesAllowed, membersAllowed,
        channels: channels.map(({ id, data }) => ({ id, name: String(data.name ?? id), topic: String(data.topic ?? ''),
          parentId: data.parentId ?? null, accessRoleId: data.accessRoleId ?? null })),
        roles: roles.map(({ id: roleId, data }) => ({ id: roleId, serverId: id, name: String(data.name ?? roleId), color: data.color ?? '#949CF7',
          position: data.position ?? 0, hoist: data.hoist === true, permissions: normalizePermissionsMap(data.permissions),
          revision: data.revision ?? 0 })) };
    });
  };
}
