import assert from 'node:assert/strict';
import test from 'node:test';
import { groupSyncRetryDelay, nextGroupSyncDelay } from './groupSync';

test('quiet rooms with complete event coverage do not schedule API reads', () => {
  const covered = { pending: false, signalAvailable: true, deviceAvailable: true, needsReconciliation: false };
  assert.equal(nextGroupSyncDelay(covered), undefined);
  assert.equal(nextGroupSyncDelay({ ...covered, pending: true }), 0);
  assert.equal(nextGroupSyncDelay({ ...covered, signalAvailable: false }), 2500);
  assert.equal(nextGroupSyncDelay({ ...covered, deviceAvailable: false }), 15000);
  assert.equal(nextGroupSyncDelay({ ...covered, needsReconciliation: true }), 15000);
});

test('failed checks back off with jitter and keep the delay inside 30 seconds', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((count) => groupSyncRetryDelay(count, false, 1)), [2500, 5000, 10_000, 20_000, 30_000, 30_000]);
  assert.deepEqual([1, 2, 50].map((count) => groupSyncRetryDelay(count, true, 0)), [12_000, 24_000, 24_000]);
  assert.equal(groupSyncRetryDelay(3, false, 0.5), 9000);
});
