import assert from 'node:assert/strict';
import test from 'node:test';
import { searchDecryptedMessages, searchMessagePage } from './messageSearch';

test('local search matches normalized terms and returns newest matches first without changing history', () => {
  const oldest = { text: '新しい Ｃｏｖｏ です' };
  const hidden = { text: '別の会話' };
  const latest = { text: 'COVO は新しい機能を追加しました' };
  const messages = [oldest, hidden, latest];
  assert.deepEqual(searchDecryptedMessages(messages, '　Covo　新しい　'), [latest, oldest]);
  assert.deepEqual(searchDecryptedMessages(messages, '　 '), []);
  assert.deepEqual(searchDecryptedMessages(messages, 'missing'), []);
  assert.deepEqual(messages, [oldest, hidden, latest]);
  const exact = { text: 'DMログ 1 番' };
  const partial = { text: 'DMログ 101 番' };
  assert.deepEqual(searchDecryptedMessages([exact, partial], 'ＤＭログ １ 番'), [exact, partial]);
});

test('limited page keeps exact ranking, full count and newest-first order', () => {
  const messages = ['ping old', 'PING', 'ping new', 'ｐｉｎｇ', 'ping last'].map(text=>({text}));
  const expected=searchDecryptedMessages(messages, 'ping');
  for (const limit of [0,1,2,3,5,20]) {
    assert.deepEqual(searchMessagePage(messages,'ping',limit,m=>m.text),
      {count:expected.length,matches:expected.slice(0,limit)});
  }
});
