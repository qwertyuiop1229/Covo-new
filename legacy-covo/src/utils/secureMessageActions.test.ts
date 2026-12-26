import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeSecureMessageAction, readSecureMessageActions } from './secureMessageActions';

const id = '10000000-0000-4000-8000-000000000000';
const message = { id, author: 'alice', text: '削除する本文' };
const author = (line: typeof message) => line.author;
const retract = (uid: string) => ({ id: '20000000-0000-4000-8000-000000000000', author: uid,
  text: encodeSecureMessageAction({ type: 'retract', target: id }) });

test('retracts only the authenticated sender’s message, including duplicate and out-of-order events', () => {
  const denied = readSecureMessageActions([message, retract('bob')], author);
  assert.deepEqual(denied.messages, [message]);
  assert.equal(denied.removed.size, 0);
  const accepted = readSecureMessageActions([retract('alice'), message, retract('alice')], author);
  assert.deepEqual(accepted.messages, []);
  assert.deepEqual([...accepted.removed], [id]);
});

test('a deleted target cannot regain a pin or a reaction, and replies retain only their own text', () => {
  const reply = { id: '30000000-0000-4000-8000-000000000000', author: 'bob',
    text: encodeSecureMessageAction({ type: 'reply', target: id, text: '返信の本文' }) };
  const pin = { ...reply, text: encodeSecureMessageAction({ type: 'pin', target: id, on: true }) };
  const reaction = { ...reply, text: encodeSecureMessageAction({ type: 'reaction', target: id, emoji: '👍', on: true }) };
  const view = readSecureMessageActions([message, retract('alice'), pin, reaction, reply], author);
  assert.equal(view.pins.size, 0);
  assert.equal(view.reactions.size, 0);
  assert.deepEqual(view.messages, [{ ...reply, text: '返信の本文', replyTo: id }]);
  // An authoritative deletion may arrive after the message has left the view.
  const paged = readSecureMessageActions([pin, reaction, reply], author, [id]);
  assert.equal(paged.pins.size, 0);
  assert.equal(paged.reactions.size, 0);
  assert.deepEqual(paged.messages, view.messages);
});

test('an unconfirmed action stays out of history and a receipt cannot override a later reaction', () => {
  const pendingRetraction = { ...retract('alice'), delivery: 'pending' };
  assert.deepEqual(readSecureMessageActions([message, pendingRetraction], author).messages, [message]);
  const add = { id: '40000000-0000-4000-8000-000000000000', author: 'bob',
    text: encodeSecureMessageAction({ type: 'reaction', target: id, emoji: '👍', on: true }) };
  const undo = { ...add, id: '50000000-0000-4000-8000-000000000000',
    text: encodeSecureMessageAction({ type: 'reaction', target: id, emoji: '👍', on: false }) };
  assert.deepEqual([...readSecureMessageActions([message], author, undefined, add).reactions.get(id)!.get('👍')!], ['bob']);
  assert.equal(readSecureMessageActions([message, add, undo], author, undefined, add).reactions.size, 0);
});
