import { HANDLE_MIN, HANDLE_MAX } from './authFields';
export { normalizeHandle, isValidHandle, formatFirebaseAuthErrorJa } from './authFields';
import type {
  Channel,
  MessageReaction,
  Server,
  ServerPermission,
  ServerPermissionsMap,
  ServerRole,
} from '../types/covo';

export const COVO_LIMITS = {
  DISPLAY_NAME_MAX: 40,
  NICKNAME_MAX: 32,
  HANDLE_MIN,
  HANDLE_MAX,
  PRONOUNS_MAX: 24,
  BIO_MAX: 240,
  CUSTOM_STATUS_MAX: 80,
  SERVER_NAME_MAX: 50,
  SERVER_DESC_MAX: 240,
  ROLE_NAME_MAX: 32,
  CHANNEL_NAME_MAX: 40,
  CHANNEL_TOPIC_MAX: 200,
  EVENT_TITLE_MAX: 80,
  EVENT_DESC_MAX: 400,
  EVENT_LOCATION_MAX: 80,
  MESSAGE_MAX: 2000,
  INVITE_CODE_MIN: 4,
  INVITE_CODE_MAX: 32,
} as const;

export const ALL_SERVER_PERMISSIONS: Array<{
  key: ServerPermission;
  label: string;
  description: string;
  dangerous?: boolean;
}> = [
  {
    key: 'administrator',
    label: '管理者（全権限）',
    description: 'ロールや制限付きチャンネルの管理、サーバーの削除を含む、所有者と同等の管理権限を付与します。',
    dangerous: true,
  },
  {
    key: 'manageServer',
    label: 'サーバーの管理',
    description: 'サーバー名・アイコンカラー・説明文などの基本情報を編集できます。',
  },
  {
    key: 'manageRoles',
    label: 'ロールの管理',
    description: '自分より下位のロールを管理できます。この権限を付与できるのはオーナーです。',
    dangerous: true,
  },
  {
    key: 'manageChannels',
    label: 'チャンネルの管理',
    description: 'チャンネルの作成・設定変更・削除ができます。',
  },
  {
    key: 'manageMessages',
    label: 'メッセージの管理',
    description: '他のメンバーが送信したメッセージの削除やピン留め管理ができます。',
  },
  {
    key: 'kickMembers',
    label: 'メンバーのキック',
    description: '違反メンバーをサーバーから強制退出させることができます。',
    dangerous: true,
  },
  { key: 'createExpressions', label: '絵文字・スタンプの作成', description: 'サーバーに素材を追加し、自分が追加した素材を編集・削除できます。' },
  { key: 'manageExpressions', label: '絵文字・スタンプの管理', description: 'サーバー内の素材を編集・削除できます。' },
  {
    key: 'createInvites',
    label: '招待の作成',
    description: 'サーバーの招待リンクを発行できます。',
  },
  {
    key: 'sendMessages',
    label: 'メッセージの送信',
    description: 'テキストチャンネルに新しいメッセージを投稿できます。',
  },
];

export const DEFAULT_MEMBER_PERMISSIONS: ServerPermissionsMap = {
  administrator: false,
  manageServer: false,
  manageRoles: false,
  manageChannels: false,
  manageMessages: false,
  kickMembers: false,
  createExpressions: false,
  manageExpressions: false,
  createInvites: true,
  sendMessages: true,
};

export const OWNER_PERMISSIONS: ServerPermissionsMap = {
  administrator: true,
  manageServer: true,
  manageRoles: true,
  manageChannels: true,
  manageMessages: true,
  kickMembers: true,
  createExpressions: true,
  manageExpressions: true,
  createInvites: true,
  sendMessages: true,
};

export function isValidHexColor(color: string): boolean {
  return /^#[0-9A-Fa-f]{6}$/.test(color.trim());
}

export function isValidRoleName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= COVO_LIMITS.ROLE_NAME_MAX;
}

export function normalizePermissionsMap(
  raw?: Partial<Record<ServerPermission, unknown>> | null,
  fallback: ServerPermissionsMap = DEFAULT_MEMBER_PERMISSIONS,
): ServerPermissionsMap {
  return {
    administrator: typeof raw?.administrator === 'boolean' ? raw.administrator : fallback.administrator,
    manageServer: typeof raw?.manageServer === 'boolean' ? raw.manageServer : fallback.manageServer,
    manageRoles: typeof raw?.manageRoles === 'boolean' ? raw.manageRoles : fallback.manageRoles,
    manageChannels: typeof raw?.manageChannels === 'boolean' ? raw.manageChannels : fallback.manageChannels,
    manageMessages: typeof raw?.manageMessages === 'boolean' ? raw.manageMessages : fallback.manageMessages,
    kickMembers: typeof raw?.kickMembers === 'boolean' ? raw.kickMembers : fallback.kickMembers,
    createExpressions: typeof raw?.createExpressions === 'boolean' ? raw.createExpressions : !!fallback.createExpressions,
    manageExpressions: typeof raw?.manageExpressions === 'boolean' ? raw.manageExpressions : !!fallback.manageExpressions,
    createInvites: typeof raw?.createInvites === 'boolean' ? raw.createInvites : fallback.createInvites,
    sendMessages: typeof raw?.sendMessages === 'boolean' ? raw.sendMessages : fallback.sendMessages,
  };
}

export function computeEffectivePermissions(
  isOwner: boolean,
  roleIds: string[],
  roles: ServerRole[],
): ServerPermissionsMap {
  if (isOwner) {
    return { ...OWNER_PERMISSIONS };
  }
  const effective: ServerPermissionsMap = { ...DEFAULT_MEMBER_PERMISSIONS };
  const roleMap = new Map(roles.map((r) => [r.id, r]));
  let hasExplicitSendOverride = false;
  let sendAllowed = true;

  for (const rid of roleIds) {
    const role = roleMap.get(rid);
    if (!role) continue;
    const p = role.permissions;
    if (p.administrator) effective.administrator = true;
    if (p.manageServer) effective.manageServer = true;
    if (p.manageRoles) effective.manageRoles = true;
    if (p.manageChannels) effective.manageChannels = true;
    if (p.manageMessages) effective.manageMessages = true;
    if (p.kickMembers) effective.kickMembers = true;
    if (p.createExpressions) effective.createExpressions = true;
    if (p.manageExpressions) effective.manageExpressions = true;
    if (p.createInvites) effective.createInvites = true;
    if (p.sendMessages) {
      hasExplicitSendOverride = true;
      sendAllowed = true;
    } else if (!hasExplicitSendOverride) {
      sendAllowed = false;
    }
  }

  effective.sendMessages = roleIds.length === 0 ? true : hasExplicitSendOverride ? true : sendAllowed;

  if (effective.administrator) {
    return { ...OWNER_PERMISSIONS };
  }
  return effective;
}

export function hasServerPermission(
  server: Server | undefined,
  uid: string,
  permission: ServerPermission,
): boolean {
  if (!server || !uid) return false;
  if (server.ownerId === uid) return true;
  if (!server.memberIds.includes(uid)) return false;
  const stored = server.memberPermissions?.[uid];
  if (stored) {
    return Boolean(stored.administrator || stored[permission]);
  }

  if (getRankedMemberRoles(server, uid).some((role) => role.permissions.administrator)) return true;
  if (permission === 'manageRoles') return getRankedMemberRoles(server, uid).some((role) => role.delegation && role.permissions.manageRoles);

  const roleIds = server.memberRoles?.[uid] ?? [];
  const roles = server.roles ?? [];
  if (roles.length > 0 && roleIds.length > 0) {
    const computed = computeEffectivePermissions(false, roleIds, roles);
    return Boolean(computed.administrator || computed[permission]);
  }

  // Legacy members without explicit permissions doc default to standard member permissions
  return DEFAULT_MEMBER_PERMISSIONS[permission] === true;
}

export function canModerateServerMember(server: Server | undefined, actorId: string, targetId: string): boolean {
  return Boolean(server && actorId !== targetId && targetId !== server.ownerId && server.memberIds.includes(targetId)
    && hasServerPermission(server, actorId, 'kickMembers')
    && (hasServerPermission(server, actorId, 'administrator') || (!hasServerPermission(server, targetId, 'administrator')
      && serverRoleRank(server, actorId) > serverRoleRank(server, targetId))));
}

export function serverRoleRank(server: RoleDirectory<RankedServerRole>, uid: string): number {
  return getRankedMemberRoles(server, uid)[0]?.position ?? -1;
}

export function serverRoleManagementRank(server: Server, uid: string): number {
  return getRankedMemberRoles(server, uid).find(role=>role.delegation&&role.permissions.manageRoles)?.position??0;
}

export function canEditServerRole(server: Server, uid: string, role: ServerRole): boolean {
  return hasServerPermission(server, uid, 'administrator') || (hasServerPermission(server, uid, 'manageRoles') && role.position < serverRoleManagementRank(server, uid)
    && !role.permissions.administrator && !role.permissions.manageRoles
    && ALL_SERVER_PERMISSIONS.every(({ key }) => !role.permissions[key] || hasServerPermission(server, uid, key)));
}

export function canOpenServerChannel(server: Server, uid: string, channel: Channel): boolean {
  const parent = channel.parentId ? server.channels.find((item) => item.id === channel.parentId) : channel;
  return Boolean(parent && !parent.parentId && (uid === server.ownerId || hasServerPermission(server, uid, 'administrator')
    || !parent.accessRoleId || (server.memberRoles?.[uid] ?? []).includes(parent.accessRoleId)));
}

export function canDeleteMessage(
  server: Server | undefined,
  uid: string,
  authorId: string,
  isDm: boolean,
): boolean {
  if (!uid) return false;
  if (authorId === uid) return true;
  if (isDm) return false;
  return hasServerPermission(server, uid, 'manageMessages');
}

type RankedServerRole = Pick<ServerRole, 'id' | 'name' | 'color'> & { position?: number };
const roleNameOrder = new Intl.Collator('ja');

export function compareServerRolePriority(a: RankedServerRole, b: RankedServerRole): number {
  return (b.position ?? 0) - (a.position ?? 0)
    || roleNameOrder.compare(a.name, b.name)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

type RoleDirectory<Role extends RankedServerRole> = {
  roles?: readonly Role[];
  memberRoles?: Record<string, string[]>;
  memberRoleOrder?: Record<string, string[]>;
};

function getRankedMemberRoles<Role extends RankedServerRole>(
  server: RoleDirectory<Role> | undefined,
  uid: string,
): Role[] {
  if (!server || !server.roles?.length) return [];
  const ids = server.memberRoles?.[uid] ?? [];
  if (ids.length === 0) return [];
  const idSet = new Set(ids);
  return server.roles.filter(role => idSet.has(role.id)).sort(compareServerRolePriority);
}

export function getMemberServerRoles<Role extends RankedServerRole>(
  server: RoleDirectory<Role> | undefined,
  uid: string,
): Role[] {
  const ranked = getRankedMemberRoles(server, uid);
  const saved = server?.memberRoleOrder?.[uid];
  if (!saved?.length) return ranked;
  const order = new Map(saved.map((id, index) => [id, index]));
  const position = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  return ranked.sort((a, b) => position(a.id) - position(b.id));
}

export function getMemberTopRole<Role extends RankedServerRole>(
  server: RoleDirectory<Role> | undefined,
  uid: string,
): Role | undefined {
  return getMemberServerRoles(server, uid)[0];
}

export function getDmThreadId(uidA: string, uidB: string): string {
  const pair = [uidA.trim(), uidB.trim()].sort();
  return `${pair[0]}__${pair[1]}`;
}

export function getOtherParticipantId(
  participantIds: string[],
  myUid: string,
): string | null {
  return participantIds.find((id) => id !== myUid) ?? null;
}

export function extractInviteCode(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    if (trimmed.includes('://') || trimmed.includes('invite=')) {
      const url = new URL(trimmed.startsWith('http') ? trimmed : `https://covo.app/${trimmed.replace(/^\/+/, '')}`);
      const param = url.searchParams.get('invite');
      if (param && /^[a-zA-Z0-9_-]{4,32}$/.test(param.trim())) {
        return param.trim();
      }
      const parts = url.pathname.split('/').filter(Boolean);
      const last = parts[parts.length - 1];
      if (last && /^[a-zA-Z0-9_-]{4,32}$/.test(last)) {
        return last;
      }
    }
  } catch {
    // Fallback to raw pattern check below
  }

  const slashParts = trimmed.split('/').filter(Boolean);
  const candidate = slashParts[slashParts.length - 1] ?? trimmed;
  if (/^[a-zA-Z0-9_-]{4,32}$/.test(candidate)) {
    return candidate;
  }
  return null;
}

export function generateShortName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'CV';
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0].slice(0, 1)}${words[1].slice(0, 1)}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function generateInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const base64 = btoa(String.fromCharCode(...bytes));
  return 'covo-' + base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sanitizeMessageContent(raw: string): string {
  return raw.trim().slice(0, COVO_LIMITS.MESSAGE_MAX);
}

export function encodeReactionKey(emoji: string): string {
  return Array.from(emoji)
    .map((ch) => ch.codePointAt(0)?.toString(16) ?? '0')
    .join('_');
}

export interface RawReactionRecord {
  messageId: string;
  userId: string;
  emoji: string;
}

export function buildReactionSummary(
  records: RawReactionRecord[],
  myUid: string,
): Record<string, MessageReaction[]> {
  const grouped: Record<string, Map<string, { count: number; reactedByMe: boolean }>> = {};

  for (const rec of records) {
    if (!grouped[rec.messageId]) {
      grouped[rec.messageId] = new Map();
    }
    const emojiMap = grouped[rec.messageId];
    const current = emojiMap.get(rec.emoji) ?? { count: 0, reactedByMe: false };
    emojiMap.set(rec.emoji, {
      count: current.count + 1,
      reactedByMe: current.reactedByMe || rec.userId === myUid,
    });
  }

  const result: Record<string, MessageReaction[]> = {};
  for (const [messageId, emojiMap] of Object.entries(grouped)) {
    result[messageId] = Array.from(emojiMap.entries()).map(([emoji, info]) => ({
      emoji,
      count: info.count,
      reactedByMe: info.reactedByMe,
    }));
  }
  return result;
}

