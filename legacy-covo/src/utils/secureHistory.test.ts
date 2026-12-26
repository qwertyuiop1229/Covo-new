import { rememberHistory, type HistoryQueue } from './historyConsent';
import assert from 'node:assert/strict';
import test from 'node:test';
import { expireLocalPosts, trimSecureHistory } from './secureHistory';
import { encodeSecureMessageAction, readSecureMessageActions } from './secureMessageActions';

const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const line = (n: number, text = 'line ' + n, author = 'Alice') => ({ id: id(n), text, author });
const by = (entry: ReturnType<typeof line>) => entry.author;
const pin = (n: number, target: number, on = true) => line(n, encodeSecureMessageAction({ type: 'pin', target: id(target), on }));
const reply = (n: number, target: number) => line(n, encodeSecureMessageAction({ type: 'reply', target: id(target), text: 'reply' }));
const rest = Array.from({ length: 200 }, (_, i) => line(i + 1000));

test('retention outbox respects future pins, replies, same timestamps and unconfirmed posts', () => {
  const state: HistoryQueue = {};
  const lines = Array.from({length: 205}, (_, i) => ({ ...line(i), confirmedAt: i + 1 }));
  const trimmed = trimSecureHistory(lines, by);
  assert.ok(rememberHistory(state, lines, trimmed, by));
  assert.deepEqual(state.historyCandidates?.map(([key]) => key), lines.slice(0, 5).map(item => item.id));
  const later = [pin(302, 1), reply(303, 3)];
  rememberHistory(state, later, later, by, [id(4)]);
  assert.deepEqual(state.historyCandidates, [[id(0), 1], [id(2), 3]]);
  const tied = lines.map(item => ({ ...item, confirmedAt: 1 }));
  assert.equal(rememberHistory({}, tied, tied.slice(5), by), false);
  assert.equal(rememberHistory({}, lines.slice(0, 101), lines.slice(1, 101), by, [], id(100)), false);
});

test('seven-day boundary keeps pins, reply context, unknown ages and 100 visible posts', () => {
  const now = 1800000000000;
  const cutoff = now - 7 * 86400000;
  const old = (n: number) => ({ ...line(n), confirmedAt: cutoff });
  const rows = [old(1), pin(7, 1), old(2), old(3), { ...old(4), confirmedAt: cutoff + 1 },
    line(5), old(6), reply(8, 2), ...rest.slice(0, 99), pin(9, 6, false)];
  assert.equal(expireLocalPosts(rows, by, [], now - 1), rows);
  const compact = expireLocalPosts(rows, by, [], now);
  assert.deepEqual(compact, rows.filter(item => ![id(3), id(6), id(9)].includes(item.id)));
  assert.equal(expireLocalPosts(compact, by, [], now), compact);
  assert.ok(expireLocalPosts(rows, by, [id(1000)], now).some(item => item.id === id(6)));
});

test('control bursts do not evict the newest 100 actual posts or restore a withdrawn post', () => {
  const posts = Array.from({ length: 102 }, (_, i) => line(i));
  const controls = Array.from({ length: 210 }, (_, i) => pin(300 + i, 90, i % 2 === 0));
  const revoked = line(280, encodeSecureMessageAction({ type: 'retract', target: id(12) }));
  const history = trimSecureHistory([...posts, revoked, ...controls], by);
  const visible = readSecureMessageActions(history, by).messages;
  assert.deepEqual(visible, posts.slice(1).filter(post => post.id !== id(12)));
});

test('local history retains pins, reactions and nested replies, then releases detached context', () => {
  const reaction = line(4, encodeSecureMessageAction({ type: 'reaction', target: id(1), on: true, emoji: '👍' }));
  const batch = [line(1), reply(2, 1), pin(3, 2), reaction, ...rest];
  const compact = trimSecureHistory(batch, by);
  const view = readSecureMessageActions(compact, by);
  assert.equal(view.pins.get(id(2)), 'Alice');
  assert.equal(view.messages[1].replyTo, id(1));
  assert.deepEqual([...view.reactions.get(id(1))!.get('👍')!], ['Alice']);
  assert.deepEqual(compact.slice(-200), rest);
  const unpinned = trimSecureHistory([...compact, pin(5, 2, false)], by);
  assert.deepEqual(unpinned, [...rest.slice(1), pin(5, 2, false)]);
  assert.deepEqual(trimSecureHistory(batch, by, { hidden: [id(2)] }), rest);
});

test('an early withdrawal cannot expire while its target remains visible', () => {
  const cancel = encodeSecureMessageAction({ type: 'retract', target: id(2) });
  const batch = [line(1, cancel), line(2), ...rest.slice(1)];
  assert.equal(readSecureMessageActions(trimSecureHistory(batch, by), by).messages.length, 199);
  assert.equal(readSecureMessageActions(trimSecureHistory([line(1, cancel, 'Bob'), ...batch.slice(1)], by), by).messages.length, 200);
  assert.deepEqual(trimSecureHistory([...batch, line(3)], by), [...rest.slice(1), line(3)]);
});

test('an unconfirmed unpin keeps the old target and a queued reply retains its parent', () => {
  const pending = pin(4, 1, false);
  const trimmed = trimSecureHistory([line(1), pin(2, 1), line(3), pending, ...rest], by,
    { pending: pending.id, queued: [reply(5, 3)] });
  assert.deepEqual(trimmed.slice(0, 4), [line(1), pin(2, 1), line(3), pending]);
  assert.equal(trimSecureHistory([line(1), ...rest], by, { pending: id(1) })[0].id, id(1));
});

test('old pins have a bounded budget, with newest pairs retained together', () => {
  const batch = Array.from({ length: 120 }, (_, i) => [line(i), pin(200 + i, i)]).flat();
  const kept = trimSecureHistory([...batch, ...rest], by);
  assert.equal(kept.length, 300);
  assert.deepEqual(kept.slice(-200), rest);
  const view = readSecureMessageActions(kept, by);
  assert.equal(view.pins.size, 50);
  assert.equal(view.pins.has(id(119)), true);
  assert.ok([...view.pins.keys()].every((key) => view.messages.some((item) => item.id === key)));
});
