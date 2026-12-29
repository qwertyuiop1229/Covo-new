import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  applyChannelReadState,
  buildRtdbRoomBasePath,
  filterActiveTypingUsers,
  formatTypingSummary,
  parseRtdbReadState,
  sanitizeRtdbKey,
} from './rtdbModel';
import type { Channel } from '../types/covo';

const rtdbRulesRaw = fs.readFileSync(path.resolve(process.cwd(), 'legacy-covo/compat/config/firebase/compat/database.rules.json'), 'utf8');
const rtdbRules = JSON.parse(rtdbRulesRaw) as {
  rules: Record<string, unknown>;
};

test('buildRtdbRoomBasePath rejects invalid path characters and constructs clean paths', () => {
  assert.equal(
    buildRtdbRoomBasePath('messages', 'server', 'ch1', 'srv1'),
    'messages/servers/srv1/ch1',
  );
  assert.equal(
    buildRtdbRoomBasePath('typing', 'dm', 'uidA__uidB'),
    'typing/dmThreads/uidA__uidB',
  );
  assert.equal(buildRtdbRoomBasePath('messages', 'server', 'ch1/bad', 'srv1'), null);
  assert.equal(buildRtdbRoomBasePath('messages', 'dm', 'uid.bad'), null);
  assert.equal(buildRtdbRoomBasePath('messages', 'server', 'ch1', ''), null);
  assert.equal(sanitizeRtdbKey('a.b$c#d[e]/f'), 'a_b_c_d_e__f');
});

test('filterActiveTypingUsers excludes self and expired entries and formats summary', () => {
  const now = 1_700_000_010_000;
  const active = filterActiveTypingUsers(
    {
      me: { uid: 'me', displayName: '自分', updatedAt: now - 500 },
      expired: { uid: 'u_old', displayName: '古い人', updatedAt: now - 8000 },
      u1: { uid: 'u1', displayName: 'あかり', updatedAt: now - 2000 },
      u2: { uid: 'u2', displayName: 'たくや', updatedAt: now - 1000 },
    },
    'me',
    now,
    5000,
  );
  assert.equal(active.length, 2);
  assert.equal(active[0].uid, 'u1');
  assert.equal(formatTypingSummary([active[0]]), 'あかり が入力中...');
  assert.equal(formatTypingSummary(active), 'あかり と たくや が入力中...');
  assert.equal(
    formatTypingSummary([...active, { uid: 'u3', displayName: 'ゆき', updatedAt: now }]),
    'あかり ほか 2人 が入力中...',
  );
});

test('parseRtdbReadState and applyChannelReadState track unread vs muted vs active channels', () => {
  const parsed = parseRtdbReadState({
    channels: { ch_a: 200, ch_b: 500 },
    dms: { dm1: 300 },
    mutedChannels: { ch_muted: true, ch_old: false },
    mutedServers: { srv2: true },
  });
  assert.equal(parsed.channels.ch_a, 200);
  assert.deepEqual(parsed.mutedChannels, ['ch_muted']);
  assert.deepEqual(parsed.mutedServers, ['srv2']);

  const channels: Channel[] = [
    { id: 'ch_a', serverId: 'srv1', categoryId: 'c1', name: 'general', type: 'text' },
    { id: 'ch_b', serverId: 'srv1', categoryId: 'c1', name: 'dev', type: 'text', unread: true },
    { id: 'ch_muted', serverId: 'srv1', categoryId: 'c1', name: 'spam', type: 'text', unread: true },
  ];

  const updated = applyChannelReadState(
    channels,
    { ch_a: 350, ch_b: 400, ch_muted: 900 },
    parsed.channels,
    'ch_b',
    parsed.mutedChannels,
    parsed.mutedServers,
    'srv1',
  );
  assert.equal(updated.find((c) => c.id === 'ch_a')?.unread, true);
  assert.equal(updated.find((c) => c.id === 'ch_b')?.unread, false);
  assert.equal(updated.find((c) => c.id === 'ch_muted')?.unread, false);
});

test('Phase 0 denies legacy RTDB access without child permissions', () => {
  assert.equal(rtdbRules.rules['.read'], false);
  assert.equal(rtdbRules.rules['.write'], false);
  assert.deepEqual(Object.keys(rtdbRules.rules).filter(key => !key.startsWith('.')), ['presenceV2']);
});
