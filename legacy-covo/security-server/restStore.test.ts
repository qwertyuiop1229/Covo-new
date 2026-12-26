import assert from 'node:assert/strict';
import test from 'node:test';
import { restSecurityStore } from './restStore';

test('a transaction deduplicates document requests and batches independent reads', async (context) => {
  const requests: Array<{ route: string; body: any }> = [];
  context.mock.method(globalThis, 'fetch', async (request: string, options: RequestInit) => {
    const route = new URL(request).pathname.split(':').at(-1)!;
    const body = JSON.parse(String(options.body));
    requests.push({ route, body });
    if (route === 'batchGet') return Response.json([
      { transaction: 'test-transaction' },
      { missing: body.documents[1] },
      { found: { name: body.documents[0], fields: { name: { stringValue: 'existing' } } } },
    ]);
    if (route === 'commit') return Response.json({});
    throw new Error('Unexpected request: ' + route);
  });

  const store = restSecurityStore({ project: 'demo-covo', token: async () => 'demo' });
  await store.transaction(async (txn) => {
    const [first, missing, duplicate] = await Promise.all([
      txn.read('rooms/current'), txn.read('rooms/missing'), txn.read('rooms/current'),
    ]);
    assert.deepEqual(first, { name: 'existing' });
    assert.equal(duplicate, first);
    assert.equal(missing, undefined);
    txn.create('rooms/missing', { seq: 1 });
  });
  assert.deepEqual(requests.map(({ route }) => route), ['batchGet', 'commit']);
  assert.equal(requests[0].body.documents.length, 2);
  assert.deepEqual(requests[0].body.newTransaction, { readWrite: {} });
  assert.equal(requests[1].body.transaction, 'test-transaction');
  assert.deepEqual(requests[1].body.writes[0].currentDocument, { exists: false });
});

test('an aborted read-write transaction repeats its reads and commits only the fresh state', async (context) => {
  const requests: Array<{ route: string; body: any }> = [];
  let attempts = 0;
  context.mock.method(globalThis, 'fetch', async (request: string, options: RequestInit) => {
    const route = new URL(request).pathname.split(':').at(-1)!;
    const body = JSON.parse(String(options.body));
    requests.push({ route, body });
    if (route === 'batchGet') {
      if (body.newTransaction) attempts++;
      return Response.json([{ ...(body.newTransaction && { transaction: 'attempt-' + attempts }),
        found: { name: body.documents[0], fields: { count: { integerValue: String(attempts) } } } }]);
    }
    if (route === 'commit' && attempts === 1) return Response.json({ error: { status: 'ABORTED' } }, { status: 409 });
    if (route === 'commit' || route === 'rollback') return Response.json({});
    throw new Error('Unexpected request: ' + route);
  });

  const store = restSecurityStore({ project: 'demo-covo', token: async () => 'demo' });
  const count = await store.transaction(async (txn) => {
    const first = await txn.read('rooms/current');
    const second = await txn.read('rooms/related');
    const total = first!.count + second!.count;
    txn.set('rooms/current', { count: total });
    return total;
  });
  assert.equal(count, 4);
  assert.deepEqual(requests.map(({ route }) => route), ['batchGet', 'batchGet', 'commit', 'rollback', 'batchGet', 'batchGet', 'commit']);
  assert.equal(requests[1].body.transaction, 'attempt-1');
  assert.equal(requests[3].body.transaction, 'attempt-1');
  assert.deepEqual(requests[4].body.newTransaction, { readWrite: { retryTransaction: 'attempt-1' } });
  assert.equal(requests[5].body.transaction, 'attempt-2');
  assert.equal(requests[6].body.transaction, 'attempt-2');
  assert.deepEqual(requests[6].body.writes[0].update.fields.count, { integerValue: '4' });
});
