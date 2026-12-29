import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { chromium, type Page } from 'playwright';
import { createSecurityServer } from '../../security-server/nodeServer';
import { restSecurityStore } from '../../security-server/restStore';
import { observeMlsTraffic } from './mlsTraffic';

type Signal = { seq: number; revision: number };
interface RelayClient {
  socket: WebSocket;
  received: Signal[];
  bytes: number;
  closeCode?: number;
}

declare global {
  interface Window {
    relayClient: RelayClient;
  }
}

function openSocket(page: Page, identity: string) {
  return page.evaluate((identity) => new Promise<boolean>((resolve, reject) => {
    const socket = new WebSocket('/socket?' + new URLSearchParams({ identity }));
    const client: RelayClient = { socket, received: [], bytes: 0 };
    window.relayClient = client;
    const deadline = window.setTimeout(() => reject(new Error('Socket upgrade timed out')), 8000);
    socket.addEventListener('open', () => { window.clearTimeout(deadline); resolve(true); }, { once: true });
    socket.addEventListener('close', ({ code }) => {
      window.clearTimeout(deadline);
      client.closeCode = code;
      resolve(false);
    }, { once: true });
    socket.addEventListener('message', ({ data }) => {
      client.received.push(JSON.parse(data));
      client.bytes += new TextEncoder().encode(data).byteLength;
    });
  }), identity);
}

function waitForSignal(page: Page, seq: number) {
  return page.waitForFunction((seq) => window.relayClient.received.some((signal) => signal.seq === seq), seq);
}

test('compare hibernating Durable Object delivery with current MLS synchronization', { timeout: 75_000 }, async (t) => {
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';
  assert.match(firestoreHost, /^127\.0\.0\.1:\d+$/);
  const firestoreOrigin = 'http://' + firestoreHost;
  // Use the Miniflare version installed and locked with the existing Worker CLI.
  const requireWorker = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));
  const { Miniflare, convertV4MiniflareOptions } = requireWorker('miniflare');
  const project = 'demo-covo-do-comparison';
  const database = restSecurityStore({ project, emulatorOrigin: firestoreOrigin, token: async () => 'owner' });
  const actors = {
    desktop: { uid: 'Alice', covoDevice: 'A'.repeat(22), email_verified: true },
    phone: { uid: 'Bob', covoDevice: 'B'.repeat(22), email_verified: true },
    visitor: { uid: 'Visitor', covoDevice: 'V'.repeat(22), email_verified: true },
  };
  const auth = {
    async verifyIdToken(identity: keyof typeof actors) {
      if (!Object.hasOwn(actors, identity)) throw new Error('Unknown test identity');
      return actors[identity];
    },
  } as unknown as Auth;
  const server = createSecurityServer(auth, database, 'http://localhost');
  const traffic = observeMlsTraffic(server, firestoreOrigin);
  t.after(() => traffic.stop());
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const securityOrigin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const resource = '/security/v1/mls/comparison/general';
  const upstream = (identity: string, cursor: number) => fetch(securityOrigin + resource + '?after=' + cursor,
    { headers: { Authorization: 'Bearer ' + identity } });
  let sourceUnavailable = false;
  const worker = new Miniflare(convertV4MiniflareOptions({
    name: 'comparison', host: '127.0.0.1', cf: false, compatibilityDate: '2026-11-01',
    modules: true, scriptPath: 'tests/browser/durableObjectComparisonWorker.mjs',
    durableObjects: { RELAY: { className: 'WakeRelay', useSQLite: true } },
    bindings: { ACTORS: actors },
    serviceBindings: {
      AUTHORITY: async (request: Request) => {
        if (sourceUnavailable) return new Response(null, { status: 503 });
        const url = new URL(request.url);
        return fetch(securityOrigin + url.pathname + url.search, { headers: request.headers });
      },
    },
  }));
  t.after(() => worker.dispose());
  const origin = String(await worker.ready);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const desktop = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await Promise.all([desktop, phone].map((page) => page.goto(origin)));

  const root = 'servers/comparison';
  const channel = root + '/channels/general';
  const roomPath = channel + '/mls/state';
  const signalPath = channel + '/mls/signal';
  const roster = [actors.desktop, actors.phone].map(({ uid, covoDevice }) => ({ uid, device: covoDevice, since: 1 }));
  const room = { seq: 0, revision: 0, epoch: 0, roster, joins: [], removals: [], bans: [], closed: false };
  await database.transaction(async (txn) => {
    for (const uid of ['Alice','Bob','Visitor']) txn.set('registrationAdmissions/' + uid, { at: 1 });
    txn.set(root, { ownerId: 'Alice' });
    txn.set(channel, { type: 'text', accessRoleId: 'reader' });
    txn.set(root + '/members/Alice', { uid: 'Alice' });
    txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: ['reader'] });
    txn.set(root + '/members/Visitor', { uid: 'Visitor', roleIds: ['reader'] });
    for (const actor of Object.values(actors)) txn.set('cryptoIdentities/' + actor.uid, { firstDeviceId: actor.covoDevice });
    txn.set(roomPath, room);
    txn.set(signalPath, { seq: 0, revision: 0 });
  });

  async function committedPost(seq: number) {
    await database.transaction(async (txn) => {
      txn.set(roomPath + '/events/event' + seq, { id: 'event' + seq, seq, wire: 'opaque_test_fixture' });
      txn.set(roomPath, { ...room, seq });
      txn.set(signalPath, { seq, revision: 0 });
    });
  }
  async function publish(seq: number) {
    const response = await worker.dispatchFetch(origin + 'publish', {
      method: 'POST', headers: { Authorization: 'Bearer local-committed-publisher' },
      body: JSON.stringify({ seq, revision: 0 }),
    });
    assert.equal(response.status, 200);
    return response.json() as Promise<{ instance: string; sockets: number; deliveries: number }>;
  }
  async function catchUp(identity: string, cursor: number, expected: string[]) {
    const response = await upstream(identity, cursor);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(result.events.map((event: { id: string }) => event.id), expected);
  }
  async function closed(page: Page, code: number) {
    await page.waitForFunction((code) => window.relayClient.closeCode === code, code);
  }

  assert.equal((await worker.dispatchFetch(origin + 'publish', { method: 'POST', body: '{}' })).status, 403);
  assert.equal(await openSocket(phone, 'visitor'), false);
  const connectMark = traffic.mark();
  assert.deepEqual(await Promise.all([openSocket(desktop, 'desktop'), openSocket(phone, 'phone')]), [true, true]);
  const connects = traffic.since(connectMark);
  assert.equal(connects.length, 2);
  await committedPost(1);
  const baselineMark = traffic.mark();
  await catchUp('phone', 0, ['event1']);
  const baseline = traffic.since(baselineMark);
  assert.equal(baseline.length, 1);
  await committedPost(2);
  const relayMark = traffic.mark();
  const first = await publish(2);
  assert.equal(first.deliveries, 2);
  await Promise.all([waitForSignal(desktop, 2), waitForSignal(phone, 2)]);
  const deliveryChecks = traffic.since(relayMark);
  assert.equal(deliveryChecks.length, 2);
  const wakeBytes = await phone.evaluate(() => window.relayClient.bytes);
  assert.equal(wakeBytes, Buffer.byteLength(JSON.stringify({ seq: 2, revision: 0 })));
  await catchUp('phone', 1, ['event2']);
  const withRelay = traffic.since(relayMark);
  assert.equal(withRelay.length, 3);

  await worker.unsafeEvictDurableObject('comparison', 'WakeRelay', { name: 'comparison', webSockets: 'hibernate' });
  await committedPost(3);
  const warmed = await publish(3);
  assert.notEqual(warmed.instance, first.instance, 'Publish should reconstruct an evicted instance');
  assert.equal(warmed.sockets, 2);
  assert.equal(warmed.deliveries, 2);
  await Promise.all([waitForSignal(desktop, 3), waitForSignal(phone, 3)]);

  // A dropped wake-up and an edge outage must not advance the saved Firestore delivery cursor.
  sourceUnavailable = true;
  await committedPost(4);
  assert.equal((await publish(4)).deliveries, 0);
  await phone.evaluate(() => window.relayClient.socket.close(1000));
  await closed(phone, 1000);
  sourceUnavailable = false;
  await catchUp('phone', 2, ['event3', 'event4']);
  assert.equal(await openSocket(phone, 'phone'), true);
  assert.equal((await publish(4)).deliveries, 2);
  await waitForSignal(phone, 4);
  await catchUp('phone', 4, []);

  await database.transaction(async (txn) => txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: [] }));
  assert.equal((await publish(4)).deliveries, 1);
  await closed(phone, 1008);
  assert.equal((await upstream('phone', 0)).status, 403);
  assert.equal(await openSocket(phone, 'phone'), false);
  await database.transaction(async (txn) => {
    txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: ['reader'] });
    txn.set(roomPath, { ...room, seq: 4 });
  });
  assert.equal(await openSocket(phone, 'phone'), true);
  await database.transaction(async (txn) => txn.set(roomPath, { ...room, seq: 4, bans: ['Bob'] }));
  assert.equal((await publish(4)).deliveries, 1);
  await closed(phone, 1008);
  assert.equal((await upstream('phone', 0)).status, 403);
  assert.equal(await openSocket(phone, 'phone'), false);
  await database.transaction(async (txn) => txn.set(roomPath, { ...room, seq: 4 }));
  assert.equal(await openSocket(phone, 'phone'), true);
  await database.transaction(async (txn) => txn.set('deviceLifecycle/Bob', {
    activeDeviceId: actors.phone.covoDevice, devices: { [actors.phone.covoDevice]: { revoked: true } },
  }));
  assert.equal((await publish(4)).deliveries, 1);
  await closed(phone, 1008);
  assert.equal((await upstream('phone', 0)).status, 403);
  assert.equal(await openSocket(phone, 'phone'), false);

  const burst = await Promise.all(Array.from({ length: 6 }, () => browser.newPage()));
  await Promise.all(burst.map((page) => page.goto(origin)));
  assert.deepEqual(await Promise.all(burst.map((page) => openSocket(page, 'desktop'))), Array(6).fill(true));
  await Promise.all(burst.map(async (page) => {
    await page.evaluate(() => window.relayClient.socket.close(1000));
    await closed(page, 1000);
  }));
  const reconnectMark = traffic.mark();
  assert.deepEqual(await Promise.all(burst.map((page) => openSocket(page, 'desktop'))), Array(6).fill(true));
  const reconnects = traffic.since(reconnectMark);
  assert.equal(reconnects.length, 6);
  const totals = (rows: typeof baseline) => ({
    authorityRequests: rows.length,
    firestoreRestRequests: rows.reduce((sum, row) => sum + Object.values(row.firestore).reduce((a, b) => a + b, 0), 0),
    firestoreRequestBodyBytes: rows.reduce((sum, row) => sum + row.requestBodyBytes, 0),
  });
  t.diagnostic(JSON.stringify({ baseline: totals(baseline), withRelay: totals(withRelay), wakeBytes,
    initialConnections: totals(connects), simultaneousReconnects: totals(reconnects) }));
});
