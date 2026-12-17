import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequestLimiter } from './requestLimits';

test('limits per user and operation without delaying normal MLS polling or another user', () => {
  let time = 0;
  const limit = createRequestLimiter(() => time);
  for (let poll = 0; poll < 90; poll++) {
    assert.equal(limit('alice', 'mls:GET'), 0);
    time += 2500;
  }
  for (let attempt = 0; attempt < 10; attempt++) assert.equal(limit('alice', 'lifecycle:POST'), 0);
  assert.equal(limit('alice', 'lifecycle:POST'), 2);
  assert.equal(limit('bob', 'lifecycle:POST'), 0);
  assert.equal(limit('alice', 'mls:POST'), 0);
  time += 1999;
  assert.equal(limit('alice', 'lifecycle:POST'), 1);
  time++;
  assert.equal(limit('alice', 'lifecycle:POST'), 0);
});

test('the limiter bounds memory and discards fully recovered idle buckets', () => {
  let time = 0;
  const limit = createRequestLimiter(() => time, 1);
  assert.equal(limit('alice', 'lifecycle:GET'), 0);
  assert.equal(limit('bob', 'lifecycle:GET'), 60);
  time = 60_000;
  assert.equal(limit('bob', 'lifecycle:GET'), 0);
});
