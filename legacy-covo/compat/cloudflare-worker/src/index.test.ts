import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './index';

const env = { FIREBASE_PROJECT_ID: 'demo-covo-rules' };

test('the client notification route rejects delivery before reading a request body', async () => {
  const request = new Request('https://covo.test/notify', {
    method: 'POST', body: JSON.stringify({ body: '本文', recipientIds: ['member'] }),
  });
  const result = await worker.fetch(request, env);
  assert.equal(result.status, 503);
  assert.equal(request.bodyUsed, false);
  assert.deepEqual(await result.json(), { error: 'Notification delivery paused' });
});

test('new push subscriptions are paused', async () => {
  const request = new Request('https://covo.test/subscribe', { method: 'POST' });
  const result = await worker.fetch(request, env);
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: 'Notification registration paused' });
});
