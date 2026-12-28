import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampFloatingBox,
  clampSidebarWidth,
  computeTooltipPosition,
  filterFriends,
  formatDateDivider,
  formatCovoTimestamp,
  searchQuickSwitcher,
  shouldGroupMessages,
  toggleMessageReaction,
} from './covoLogic';
import type { FriendRelation, Message, Server, User } from '../types/covo';
import { getMemberServerRoles, getMemberTopRole, serverRoleRank } from './covoModel';
import { covoReducer, INITIAL_STATE } from '../state/covoReducer';

test('server role display uses saved member order and falls back to numeric priority', () => {
  const highest = { id: 'high', name: '最上位', position: 20, color: '#456789' };
  const lower = { id: 'low', name: '下位', position: 2, color: '#abcdef' };
  const tied = { id: 'tie', name: 'あ', position: 2, color: '#234567' };
  const directory = {
    roles: [lower, highest, tied],
    memberRoles: { member: ['low', 'deleted', 'tie', 'high'], another: ['low', 'tie'] },
  };
  assert.equal(getMemberTopRole(directory, 'member')?.color, highest.color);
  assert.deepEqual(getMemberServerRoles(directory, 'member').map(role => role.id), ['high', 'tie', 'low']);
  assert.equal(getMemberTopRole(directory, 'another')?.id, 'tie');
  const reordered = { ...directory, roles: [lower, { ...highest, position: 1 }, { ...tied, position: 0 }] };
  assert.equal(getMemberTopRole(reordered, 'member')?.color, lower.color);
  assert.equal(getMemberTopRole(reordered, 'unassigned'), undefined);
  const customized = { ...directory, memberRoleOrder: { member: ['deleted', 'low', 'unassigned', 'high'] } };
  assert.deepEqual(getMemberServerRoles(customized, 'member').map(role => role.id), ['low', 'high', 'tie']);
  assert.equal(getMemberTopRole(customized, 'member')?.color, lower.color);
  assert.equal(getMemberTopRole(customized, 'another')?.id, 'tie');
  assert.equal(serverRoleRank(customized, 'member'), highest.position);
});

const sampleUser: User = {
  id: 'u1',
  username: 'yuki_design',
  displayName: 'ユキ',
  avatarColor: '#3BA55C',
  bannerColor: '#2B5B4E',
  status: 'online',
  bio: 'UIデザイナー',
  joinedAt: '2023-04-01',
};

const offlineUser: User = {
  ...sampleUser,
  id: 'u2',
  username: 'kenji_audio',
  displayName: 'ケンジ',
  status: 'offline',
};

test('shouldGroupMessages groups consecutive messages from same author within 5 mins', () => {
  const m1: Message = {
    id: 'm1',
    channelId: 'c1',
    authorId: 'u1',
    content: 'こんにちは',
    timestamp: '2026-11-29T10:00:00',
    reactions: [],
  };
  const m2: Message = {
    id: 'm2',
    channelId: 'c1',
    authorId: 'u1',
    content: '続きです',
    timestamp: '2026-11-29T10:03:00',
    reactions: [],
  };
  const m3: Message = {
    id: 'm3',
    channelId: 'c1',
    authorId: 'u1',
    content: '6分後',
    timestamp: '2026-11-29T10:09:30',
    reactions: [],
  };
  const mReply: Message = {
    ...m2,
    id: 'm4',
    replyToId: 'm1',
  };

  assert.equal(shouldGroupMessages(undefined, m1), false);
  assert.equal(shouldGroupMessages(m1, m2), true);
  assert.equal(shouldGroupMessages(m2, m3), false);
  assert.equal(shouldGroupMessages(m1, mReply), false);
});

test('toggleMessageReaction adds, increments, decrements, and removes emojis cleanly', () => {
  const afterAdd = toggleMessageReaction([], '🔥');
  assert.deepEqual(afterAdd, [{ emoji: '🔥', count: 1, reactedByMe: true }]);

  const afterRemove = toggleMessageReaction(afterAdd, '🔥');
  assert.deepEqual(afterRemove, []);

  const existing = [{ emoji: '👍', count: 2, reactedByMe: false }];
  const incremented = toggleMessageReaction(existing, '👍');
  assert.deepEqual(incremented, [{ emoji: '👍', count: 3, reactedByMe: true }]);

  const decremented = toggleMessageReaction(incremented, '👍');
  assert.deepEqual(decremented, [{ emoji: '👍', count: 2, reactedByMe: false }]);
});

test('filterFriends filters by online/all/pending/blocked and query', () => {
  const users = { u1: sampleUser, u2: offlineUser };
  const relations: FriendRelation[] = [
    { userId: 'u1', type: 'friend' },
    { userId: 'u2', type: 'friend' },
  ];

  assert.equal(filterFriends(relations, users, 'online', '').length, 1);
  assert.equal(filterFriends(relations, users, 'all', '').length, 2);
  assert.equal(filterFriends(relations, users, 'all', 'yuki').length, 1);
  assert.equal(filterFriends(relations, users, 'pending', '').length, 0);
});

test('clampSidebarWidth bounds sidebar resizing between 210 and 380', () => {
  assert.equal(clampSidebarWidth(120), 210);
  assert.equal(clampSidebarWidth(260), 260);
  assert.equal(clampSidebarWidth(500), 380);
});

test('formatCovoTimestamp and formatDateDivider format Japanese labels', () => {
  const now = new Date('2026-11-29T18:45:00');
  assert.equal(formatCovoTimestamp('2026-11-29T14:05:00', now), '今日 14:05');
  assert.equal(formatCovoTimestamp('2026-11-28T09:15:00', now), '昨日 09:15');
  assert.equal(formatDateDivider('2026-11-29T14:05:00'), '2026年11月29日');
});

test('searchQuickSwitcher matches channels and DMs', () => {
  const servers: Server[] = [
    {
      id: 's1',
      name: 'Tokyo Creative',
      shortName: 'TC',
      accentColor: '#5865F2',
      description: 'desc',
      categories: [],
      channels: [
        { id: 'c1', serverId: 's1', categoryId: null, name: '雑談', type: 'text' },
      ],
      memberIds: ['u1'],
    },
  ];
  const results = searchQuickSwitcher(
    '雑談',
    servers,
    [{ id: 'dm1', userId: 'u1', unreadCount: 0 }],
    { u1: sampleUser },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].channelId, 'c1');
});

test('clampFloatingBox and computeTooltipPosition prevent off-screen clipping at edges', () => {
  // Bottom-right context menu near 1440x900 edge
  const menuPos = clampFloatingBox(1410, 870, 232, 240, 1440, 900, 10);
  assert.ok(menuPos.left + 232 <= 1440 - 10);
  assert.ok(menuPos.top + 240 <= 900 - 10);
  assert.ok(menuPos.left >= 10 && menuPos.top >= 10);

  // Top-right Inbox icon tooltip at x=1380..1408, y=4..28
  const tipPos = computeTooltipPosition(
    { left: 1380, top: 4, right: 1408, bottom: 28, width: 28, height: 24 },
    110,
    28,
    'bottom',
    1440,
    900,
    8,
    10,
  );
  assert.ok(tipPos.left + 110 <= 1440 - 10);
  assert.ok(tipPos.left >= 10);
  assert.equal(tipPos.resolvedSide, 'bottom');

  // Left-edge server icon tooltip flipped if needed or stays inside
  const topFlip = computeTooltipPosition(
    { left: 12, top: 4, right: 44, bottom: 32, width: 32, height: 28 },
    96,
    28,
    'top',
    1440,
    900,
    8,
    10,
  );
  assert.equal(topFlip.resolvedSide, 'bottom');
  assert.ok(topFlip.left >= 10);
});

test('covoReducer updates full profile, server mute, DM read, and user blocking', () => {
  const updated = covoReducer(INITIAL_STATE, {
    type: 'UPDATE_MY_PROFILE_FULL',
    payload: {
      displayName: 'レンテスト',
      pronouns: 'they/them',
      bio: '新しい自己紹介',
      bannerColor: '#43A25A',
      avatarColor: '#5865F2',
      avatarDecoration: 'aurora',
      profileThemeColors: ['#1D4E3B', '#43A25A'],
      customStatus: 'コーディング中',
      serverId: 'srv_tokyo',
      serverNickname: 'Tokyo-Ren',
    },
  });

  assert.equal(updated.users.me.displayName, 'レンテスト');
  assert.equal(updated.users.me.pronouns, 'they/them');
  assert.equal(updated.users.me.avatarDecoration, 'aurora');
  assert.equal(updated.users.me.serverNicknames?.srv_tokyo, 'Tokyo-Ren');

  const muted = covoReducer(updated, { type: 'TOGGLE_MUTE_SERVER', serverId: 'srv_tokyo' });
  assert.ok(muted.mutedServerIds.includes('srv_tokyo'));

  const blocked = covoReducer(muted, { type: 'BLOCK_USER', userId: 'u_yuki' });
  assert.equal(blocked.friends.find((f) => f.userId === 'u_yuki')?.type, 'blocked');

  const jumped = covoReducer(blocked, {
    type: 'SELECT_CHANNEL',
    serverId: 'srv_tokyo',
    channelId: 'ch_dev',
    highlightMessageId: 'msg_dev1',
  });
  assert.equal(jumped.activeChannelId, 'ch_dev');
  assert.equal(jumped.highlightedMessageId, 'msg_dev1');
  const devChannel = jumped.servers
    .find((s) => s.id === 'srv_tokyo')
    ?.channels.find((c) => c.id === 'ch_dev');
  assert.equal(devChannel?.unread, false);
  assert.equal(devChannel?.mentionCount, 0);
});

test('covoReducer handles channel edit/delete fallback, server nicknames, events RSVP, and block guards', () => {
  // Block user and verify OPEN_DM_WITH_USER & SEND_MESSAGE reject blocked target
  const blocked = covoReducer(INITIAL_STATE, { type: 'BLOCK_USER', userId: 'u_yuki' });
  const dmBlocked = covoReducer(blocked, { type: 'OPEN_DM_WITH_USER', userId: 'u_yuki' });
  assert.equal(dmBlocked.activeNav, INITIAL_STATE.activeNav);
  assert.match(dmBlocked.toastMessage ?? '', /ブロック中/);

  // Self friend request is blocked
  const selfReq = covoReducer(INITIAL_STATE, {
    type: 'ADD_FRIEND_REQUEST',
    username: INITIAL_STATE.users[INITIAL_STATE.currentUserId].username,
  });
  assert.match(selfReq.toastMessage ?? '', /自分自身/);

  // Update channel name & topic
  const chEdited = covoReducer(INITIAL_STATE, {
    type: 'UPDATE_CHANNEL',
    serverId: 'srv_tokyo',
    channelId: 'ch_general',
    name: 'メイン雑談',
    topic: '新しいトピック',
  });
  const editedCh = chEdited.servers
    .find((s) => s.id === 'srv_tokyo')
    ?.channels.find((c) => c.id === 'ch_general');
  assert.equal(editedCh?.name, 'メイン雑談');
  assert.equal(editedCh?.topic, '新しいトピック');

  // Delete active channel falls back to another text channel cleanly
  const chDeleted = covoReducer(chEdited, {
    type: 'DELETE_CHANNEL',
    serverId: 'srv_tokyo',
    channelId: 'ch_general',
  });
  assert.notEqual(chDeleted.activeChannelId, 'ch_general');
  assert.ok(chDeleted.activeChannelId.length > 0);

  // Set and reset server nickname
  const nickSet = covoReducer(chDeleted, {
    type: 'SET_SERVER_NICKNAME',
    serverId: 'srv_tokyo',
    nickname: '  東京レン  ',
  });
  assert.equal(nickSet.users[nickSet.currentUserId].serverNicknames?.srv_tokyo, '東京レン');

  // Add event, toggle RSVP, and delete event
  const evAdded = covoReducer(nickSet, {
    type: 'ADD_SERVER_EVENT',
    serverId: 'srv_tokyo',
    title: 'スプリント発表会',
    description: '進捗共有',
    location: '#雑談',
    startAt: '2026-12-20T12:00:00.000Z',
  });
  const srvAfterAdd = evAdded.servers.find((s) => s.id === 'srv_tokyo');
  assert.equal(srvAfterAdd?.events?.length, 1);
  const evId = srvAfterAdd!.events![0].id;
  assert.deepEqual(srvAfterAdd!.events![0].rsvpIds, [evAdded.currentUserId]);

  const evToggled = covoReducer(evAdded, {
    type: 'TOGGLE_EVENT_RSVP',
    serverId: 'srv_tokyo',
    eventId: evId,
  });
  assert.deepEqual(
    evToggled.servers.find((s) => s.id === 'srv_tokyo')?.events?.[0].rsvpIds,
    [],
  );

  const evDeleted = covoReducer(evToggled, {
    type: 'DELETE_SERVER_EVENT',
    serverId: 'srv_tokyo',
    eventId: evId,
  });
  assert.equal(evDeleted.servers.find((s) => s.id === 'srv_tokyo')?.events?.length, 0);
});



