import assert from 'node:assert/strict';
import test from 'node:test';
import { covoReducer, INITIAL_STATE } from '../state/covoReducer';

test('a delayed history callback cannot restore messages after suspension or departure', () => {
  const server = INITIAL_STATE.servers[0];
  const channelId = server.channels.find((channel) => channel.type === 'text')!.id;
  const action = { type: 'SET_CHANNEL_MESSAGES' as const, serverId: server.id, channelId,
    messages: [{ id: 'queued', channelId, authorId: 'user', content: 'history', timestamp: new Date().toISOString(), reactions: [] }] };
  const live = covoReducer(INITIAL_STATE, action);
  assert.equal(live.messages[channelId]?.[0]?.id, 'queued');
  for (const servers of [[], [{ ...server, suspended: true }], [{ ...server, channels: [] }]]) {
    const revoked = covoReducer(live, { type: 'SET_SERVERS', servers });
    assert.equal(revoked.messages[channelId], undefined);
    assert.equal(covoReducer(revoked, action), revoked);
  }
});
