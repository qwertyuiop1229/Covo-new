import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  OWNER_PERMISSIONS,
  buildReactionSummary,
  canDeleteMessage,
  computeEffectivePermissions,
  encodeReactionKey,
  extractInviteCode,
  formatFirebaseAuthErrorJa,
  generateInviteCode,
  generateShortName,
  getDmThreadId,
  getMemberTopRole,
  getOtherParticipantId,
  hasServerPermission,
  isValidHandle,
  isValidHexColor,
  isValidRoleName,
  normalizeHandle,
  sanitizeMessageContent,
} from './covoModel';
import type { Server, ServerRole } from '../types/covo';

test('normalizeHandle & isValidHandle enforce lowercase alphanumeric underscore rules', () => {
  assert.equal(normalizeHandle('@Ren_Dev!!'), 'ren_dev');
  assert.equal(normalizeHandle('  Yuki.UX  '), 'yuki_ux');
  assert.equal(isValidHandle('ren_dev'), true);
  assert.equal(isValidHandle('ab'), false);
  assert.equal(isValidHandle('Ren'), false);
});

test('getDmThreadId is deterministic regardless of argument order', () => {
  const id1 = getDmThreadId('uid_z', 'uid_a');
  const id2 = getDmThreadId('uid_a', 'uid_z');
  assert.equal(id1, 'uid_a__uid_z');
  assert.equal(id1, id2);
  assert.equal(getOtherParticipantId(['uid_a', 'uid_z'], 'uid_a'), 'uid_z');
});

test('extractInviteCode handles raw codes and URLs cleanly', () => {
  assert.equal(extractInviteCode('covo-a9b8c7d6'), 'covo-a9b8c7d6');
  assert.equal(
    extractInviteCode('https://covo-talk.pages.dev/?invite=covo-a9b8c7d6'),
    'covo-a9b8c7d6',
  );
  assert.equal(
    extractInviteCode('https://covo.app/invite/tokyo123'),
    'tokyo123',
  );
  assert.equal(extractInviteCode('ab'), null);
});

test('generateInviteCode & generateShortName produce valid formatted identifiers', () => {
  const code = generateInviteCode();
  assert.match(code, /^covo-[A-Za-z0-9_-]{22}$/);
  assert.equal(generateShortName('Tokyo Creative'), 'TC');
  assert.equal(generateShortName('Covo'), 'CO');
});

test('sanitizeMessageContent enforces 2000 char boundary and trimming', () => {
  assert.equal(sanitizeMessageContent('  こんにちは  '), 'こんにちは');
  const longText = 'あ'.repeat(2500);
  assert.equal(sanitizeMessageContent(longText).length, 2000);
});

test('buildReactionSummary aggregates reaction counts and self state per message', () => {
  const summary = buildReactionSummary(
    [
      { messageId: 'm1', userId: 'u1', emoji: '🔥' },
      { messageId: 'm1', userId: 'u2', emoji: '🔥' },
      { messageId: 'm1', userId: 'u2', emoji: '👍' },
    ],
    'u1',
  );

  assert.deepEqual(summary.m1, [
    { emoji: '🔥', count: 2, reactedByMe: true },
    { emoji: '👍', count: 1, reactedByMe: false },
  ]);
  assert.match(encodeReactionKey('🔥'), /^[0-9a-f_]+$/);
});

test('formatFirebaseAuthErrorJa gives actionable Japanese guidance', () => {
  assert.match(formatFirebaseAuthErrorJa('auth/operation-not-allowed'), /Sign-in method/);
  assert.match(formatFirebaseAuthErrorJa('auth/weak-password'), /6文字/);
});

test('computeEffectivePermissions, hasServerPermission, and canDeleteMessage enforce RBAC accurately', () => {
  const roles: ServerRole[] = [
    {
      id: 'r_mod',
      serverId: 's1',
      name: 'モデレーター',
      color: '#43A25A',
      position: 20,
      hoist: true,
      permissions: { ...DEFAULT_MEMBER_PERMISSIONS, manageMessages: true, kickMembers: true },
    },
    {
      id: 'r_admin',
      serverId: 's1',
      name: '管理者',
      color: '#F23F42',
      position: 30,
      hoist: true,
      permissions: { ...OWNER_PERMISSIONS },
    },
    {
      id: 'r_muted',
      serverId: 's1',
      name: '読み取り専用',
      color: '#80848E',
      position: 5,
      hoist: false,
      permissions: { ...DEFAULT_MEMBER_PERMISSIONS, createInvites: false, sendMessages: false },
    },
  ];

  // Owner always gets full permissions
  assert.deepEqual(computeEffectivePermissions(true, [], roles), OWNER_PERMISSIONS);

  // Moderator gets manageMessages & kickMembers, but NOT manageRoles
  const modPerms = computeEffectivePermissions(false, ['r_mod'], roles);
  assert.equal(modPerms.manageMessages, true);
  assert.equal(modPerms.kickMembers, true);
  assert.equal(modPerms.manageRoles, false);

  // Administrator role grants all permissions
  const adminPerms = computeEffectivePermissions(false, ['r_admin'], roles);
  assert.equal(adminPerms.manageRoles, true);
  assert.equal(adminPerms.manageServer, true);

  // Read-only role restricts sendMessages
  const mutedPerms = computeEffectivePermissions(false, ['r_muted'], roles);
  assert.equal(mutedPerms.sendMessages, false);

  const server: Server = {
    id: 's1',
    name: 'Test Server',
    shortName: 'TS',
    accentColor: '#5865F2',
    description: 'desc',
    ownerId: 'owner_1',
    categories: [],
    channels: [],
    memberIds: ['owner_1', 'mod_1', 'user_1'],
    roles,
    memberRoles: {
      mod_1: ['r_mod'],
      user_1: [],
    },
    memberPermissions: {
      owner_1: OWNER_PERMISSIONS,
      mod_1: modPerms,
      user_1: { ...DEFAULT_MEMBER_PERMISSIONS },
    },
  };

  assert.equal(hasServerPermission(server, 'owner_1', 'manageRoles'), true);
  assert.equal(hasServerPermission(server, 'mod_1', 'manageMessages'), true);
  assert.equal(hasServerPermission(server, 'mod_1', 'manageRoles'), false);
  assert.equal(hasServerPermission(server, 'user_1', 'manageMessages'), false);
  assert.equal(hasServerPermission(server, 'outsider', 'sendMessages'), false);

  assert.equal(getMemberTopRole(server, 'mod_1')?.name, 'モデレーター');
  assert.equal(getMemberTopRole(server, 'user_1'), undefined);

  // Message deletion: author can delete own; mod can delete any server message; user cannot delete others
  assert.equal(canDeleteMessage(server, 'user_1', 'user_1', false), true);
  assert.equal(canDeleteMessage(server, 'user_1', 'mod_1', false), false);
  assert.equal(canDeleteMessage(server, 'mod_1', 'user_1', false), true);
  // In DM, only author can delete
  assert.equal(canDeleteMessage(undefined, 'mod_1', 'user_1', true), false);
  assert.equal(canDeleteMessage(undefined, 'user_1', 'user_1', true), true);

  assert.equal(isValidHexColor('#5865F2'), true);
  assert.equal(isValidHexColor('5865F2'), false);
  assert.equal(isValidRoleName('  新ロール  '), true);
  assert.equal(isValidRoleName('   '), false);
});
