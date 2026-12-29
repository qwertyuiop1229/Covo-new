import { sharedSources } from '../../shared-sources.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { ref, set } from 'firebase/database';
import { doc, getDocFromServer } from 'firebase/firestore';
import { chromium, type Page } from 'playwright';
import { createServer } from 'vite';
import { createMlsGroupService, GroupAccessError } from '../../security-server/mlsGroups';
import { restSecurityStore } from '../../security-server/restStore';

declare global {
  interface Window {
    rtdbProbe: typeof import('./rtdbComparisonApp').probe;
  }
}

// These grants represent a trusted mirror of selected authorization data.
// Deliberately do not change the default-deny production database.rules.json.
const prototypeRules = {
  rules: {
    presence: {
      $uid: {
        '.read': 'auth != null && auth.token.email_verified == true && (auth.uid == $uid || root.child("viewers").child($uid).child(auth.uid).val() == true)',
        $session: {
          '.write': 'auth != null && auth.token.email_verified == true && auth.uid == $uid',
          '.validate': 'newData.val() == true',
        },
      },
    },
    typing: {
      $room: {
        '.read': 'auth != null && auth.token.email_verified == true && root.child("typingMembers").child($room).child(auth.uid).val() == true',
        $uid: {
          $session: {
            '.write': 'auth != null && auth.token.email_verified == true && auth.uid == $uid && (!newData.exists() || root.child("typingMembers").child($room).child(auth.uid).val() == true)',
            '.validate': 'newData.isNumber() && newData.val() > now && newData.val() <= now + 30000',
          },
        },
      },
    },
    wake: {
      $uid: {
        $device: {
          '.read': 'auth != null && auth.token.email_verified == true && auth.uid == $uid && auth.token.covoDevice == $device && root.child("wakeAllowed").child($uid).child($device).val() == true',
        },
      },
    },
  },
};

async function hasText(page: Page, id: string, expected: string) {
  await page.waitForFunction(({ id, expected }) => document.getElementById(id)?.textContent === expected,
    { id, expected }, { timeout: 8_000 });
}

test('compare scoped RTDB presence, typing and MLS wake-ups with the existing authorization source', { timeout: 80_000 }, async (t) => {
  const projectId = 'demo-covo-rtdb-comparison';
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';
  const databaseHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '';
  assert.match(firestoreHost, /^127\.0\.0\.1:\d+$/);
  assert.match(databaseHost, /^127\.0\.0\.1:\d+$/);
  // Firebase's Node WebSocket agent would otherwise proxy the emulator requests.
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[key];
  const env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: await readFile('config/firebase/compat/firestore.rules', 'utf8') },
    database: { rules: JSON.stringify(prototypeRules) },
  });
  t.after(() => env.cleanup());
  await env.clearDatabase();
  const cacheDir = await mkdtemp(join(tmpdir(), 'covo-rtdb-comparison-'));
  const vite = await createServer({
    configFile: false, logLevel: 'error', cacheDir,
    optimizeDeps: { entries: ['tests/browser/rtdbComparisonApp.ts'] },
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [sharedSources(), {
      name: 'rtdb-comparison-page',
      configureServer(dev) {
        dev.middlewares.use('/rtdb-comparison', (_request, response) => {
          response.setHeader('content-type', 'text/html; charset=utf-8');
          response.end('<!doctype html><meta charset="utf-8"><output id="connected"></output><output id="presence"></output>'
            + '<output id="typing"></output><output id="wake"></output><script type="module" src="/tests/browser/rtdbComparisonApp.ts"></script>');
        });
      },
    }],
  });
  await vite.listen();
  t.after(async () => { await vite.close(); await rm(cacheDir, { recursive: true, force: true }); });
  const origin = 'http://127.0.0.1:' + (vite.httpServer!.address() as AddressInfo).port;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function open(uid: string, device: string, mobile = false) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    await context.route(/^(?:https?):\/\/(?!127\.0\.0\.1:)/, (route) => route.abort());
    const page = await context.newPage();
    let connects = 0;
    let sent = 0;
    let received = 0;
    page.on('websocket', (ws) => {
      if (new URL(ws.url()).host !== databaseHost) return;
      connects++;
      ws.on('framesent', ({ payload }) => { sent += Buffer.byteLength(payload); });
      ws.on('framereceived', ({ payload }) => { received += Buffer.byteLength(payload); });
    });
    const query = new URLSearchParams({ project: projectId, port: databaseHost.split(':')[1], uid, device });
    await page.goto(origin + '/rtdb-comparison?' + query);
    await hasText(page, 'connected', 'online');
    return { page, stats: () => ({ connects, sent, received }), close: () => context.close() };
  }

  function mirror(path: string, value: unknown) {
    return env.withSecurityRulesDisabled((context) => set(ref(context.database(), path), value));
  }

  const desktopId = 'A'.repeat(22);
  const phoneId = 'P'.repeat(22);
  const viewerId = 'B'.repeat(22);

  await t.test('two device connections, scoped typing, local expiry and reconnection', async (t) => {
    await mirror('viewers/Alice/Bob', true);
    await mirror('typingMembers/qa', { Alice: true, Bob: true });
    const [desktop, phone, viewer, outsider] = await Promise.all([
      open('Alice', desktopId), open('Alice', phoneId, true), open('Bob', viewerId), open('Eve', viewerId),
    ]);
    t.after(async () => { await Promise.all([desktop, phone, viewer, outsider].map((client) => client.close())); });
    await viewer.page.evaluate(() => window.rtdbProbe.observe('presence'));
    await outsider.page.evaluate(() => window.rtdbProbe.observe('presence'));
    await hasText(outsider.page, 'presence', 'denied');
    await Promise.all([
      desktop.page.evaluate(() => window.rtdbProbe.presence('desktop')),
      phone.page.evaluate(() => window.rtdbProbe.presence('phone')),
    ]);
    await hasText(viewer.page, 'presence', '2');
    await viewer.page.evaluate(() => window.rtdbProbe.observe('typing'));
    await outsider.page.evaluate(() => window.rtdbProbe.observe('typing'));
    await hasText(outsider.page, 'typing', 'denied');
    assert.equal(await outsider.page.evaluate(() => window.rtdbProbe.write('typing/qa/Alice/another', Date.now() + 1000)), 'denied');
    await desktop.page.evaluate(() => window.rtdbProbe.typing('desktop', 5000));
    await hasText(viewer.page, 'typing', 'typing');
    await desktop.page.evaluate(() => window.rtdbProbe.offline());
    await hasText(viewer.page, 'presence', '1');
    await hasText(viewer.page, 'typing', 'quiet');
    await phone.page.evaluate(() => window.rtdbProbe.typing('phone', 1300));
    await hasText(viewer.page, 'typing', 'typing');
    const beforeExpiry = viewer.stats();
    await hasText(viewer.page, 'typing', 'quiet');
    assert.deepEqual(viewer.stats(), beforeExpiry, 'Expiry must not require another network message');
    await phone.page.evaluate(() => window.rtdbProbe.stopTyping('phone'));
    await hasText(viewer.page, 'typing', 'quiet');
    await viewer.page.evaluate(() => window.rtdbProbe.stop('typing'));
    await Promise.all([viewer, phone].map(({ page }) => page.evaluate(() => window.rtdbProbe.offline())));
    await Promise.all([desktop, viewer, phone].map(({ page }) => page.evaluate(() => window.rtdbProbe.online())));
    await Promise.all([desktop, viewer, phone].map(({ page }) => hasText(page, 'connected', 'online')));
    await Promise.all([
      desktop.page.evaluate(() => window.rtdbProbe.presence('desktop-reconnect')),
      phone.page.evaluate(() => window.rtdbProbe.presence('phone-reconnect')),
    ]);
    await hasText(viewer.page, 'presence', '2');
    assert.equal(viewer.stats().connects, 2);
    await phone.close();
    await hasText(viewer.page, 'presence', '1');
    await mirror('viewers/Alice/Bob', null);
    await hasText(viewer.page, 'presence', 'denied');
    t.diagnostic(JSON.stringify({ desktop: desktop.stats(), phone: phone.stats(), viewer: viewer.stats() }));
  });

  await t.test('missing notices recover through Firestore, stale notices cannot authorize access', async (t) => {
    const database = restSecurityStore({ project: projectId, token: async () => 'owner', emulatorOrigin: 'http://' + firestoreHost });
    const service = createMlsGroupService(database);
    const server = 'comparison-server';
    const channel = 'qa';
    const root = 'servers/' + server;
    const channelPath = root + '/channels/' + channel;
    const roomPath = channelPath + '/mls/state';
    const signalPath = channelPath + '/mls/signal';
    const actor = { uid: 'Bob', device: viewerId };
    const members = [{ uid: 'Bob', device: viewerId, since: 1 }, { uid: 'Alice', device: desktopId, since: 1 }];
    const room = { seq: 0, revision: 0, epoch: 0, roster: members, joins: [], removals: [], bans: [], closed: false };
    await database.transaction(async (txn) => {
      for (const uid of ['Alice','Bob','Visitor']) txn.set('registrationAdmissions/' + uid, { at: 1 });
      txn.set(root, { ownerId: 'Alice' });
      txn.set(channelPath, { type: 'text', accessRoleId: 'reader' });
      txn.set(root + '/members/Alice', { uid: 'Alice' });
      txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: ['reader'] });
      txn.set('cryptoIdentities/Alice', { firstDeviceId: desktopId });
      txn.set('cryptoIdentities/Bob', { firstDeviceId: viewerId });
      txn.set(roomPath, room);
      txn.set(signalPath, { seq: 0, revision: 0 });
    });
    const signal = doc(env.authenticatedContext(actor.uid, { email_verified: true, covoDevice: viewerId }).firestore(), signalPath);
    const wakePath = 'wake/Bob/' + viewerId;
    await mirror('wakeAllowed/Bob/' + viewerId, true);
    const [recipient, wrongDevice] = await Promise.all([open('Bob', viewerId, true), open('Bob', phoneId)]);
    t.after(async () => { await Promise.all([recipient.close(), wrongDevice.close()]); });
    await recipient.page.evaluate(() => window.rtdbProbe.observe('wake'));
    await wrongDevice.page.evaluate(() => window.rtdbProbe.observe('wake'));
    await hasText(wrongDevice.page, 'wake', 'denied');
    assert.equal(await recipient.page.evaluate((path) => window.rtdbProbe.write(path, 99), wakePath), 'denied');

    async function committedPost(seq: number) {
      await database.transaction(async (txn) => {
        txn.set(roomPath + '/events/event' + seq, { id: 'event' + seq, seq, wire: 'opaque_test_fixture' });
        txn.set(roomPath, { ...room, seq });
        txn.set(signalPath, { seq, revision: 0 });
      });
    }
    await hasText(recipient.page, 'wake', 'none');
    const before = recipient.stats();
    await committedPost(1);
    await mirror(wakePath, 1);
    await hasText(recipient.page, 'wake', '1');
    const after = recipient.stats();
    assert.equal(after.connects, 1);
    assert.ok(after.received > before.received);
    assert.equal((await getDocFromServer(signal)).data()?.seq, 1);
    assert.deepEqual((await service.read(actor, server, channel, 0)).events.map((event) => event.id), ['event1']);

    // Lost secondary publish: the original Firestore signal and the worker still recover it.
    await recipient.page.evaluate(() => window.rtdbProbe.offline());
    await committedPost(2);
    assert.equal((await getDocFromServer(signal)).data()?.seq, 2);
    assert.deepEqual((await service.read(actor, server, channel, 1)).events.map((event) => event.id), ['event2']);
    await recipient.page.evaluate(() => window.rtdbProbe.online());
    await hasText(recipient.page, 'connected', 'online');
    await hasText(recipient.page, 'wake', '1');
    assert.equal((await service.read(actor, server, channel, 2)).events.length, 0);

    const denied = (reason: unknown) => reason instanceof GroupAccessError && reason.status === 403;
    await database.transaction(async (txn) => txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: [] }));
    await mirror(wakePath, 3);
    await hasText(recipient.page, 'wake', '3');
    await assert.rejects(getDocFromServer(signal), /permission/i);
    await assert.rejects(service.read(actor, server, channel, 0), denied);
    await database.transaction(async (txn) => {
      txn.set(root + '/members/Bob', { uid: 'Bob', roleIds: ['reader'] });
      txn.set(roomPath, { ...room, seq: 2, bans: ['Bob'] });
    });
    await assert.rejects(getDocFromServer(signal), /permission/i);
    await assert.rejects(service.read(actor, server, channel, 0), denied);
    await database.transaction(async (txn) => {
      txn.set(roomPath, { ...room, seq: 2 });
      txn.set('deviceLifecycle/Bob', { activeDeviceId: viewerId, devices: { [viewerId]: { revoked: true } } });
    });
    await mirror(wakePath, 4);
    await hasText(recipient.page, 'wake', '4');
    await assert.rejects(getDocFromServer(signal), /permission/i);
    await assert.rejects(service.read(actor, server, channel, 0), denied);
    await mirror('wakeAllowed/Bob/' + viewerId, null);
    await mirror(wakePath, 5);
    await hasText(recipient.page, 'wake', 'denied');
    t.diagnostic(JSON.stringify({ extraConnections: after.connects, additionalBytesForOneWake: after.received - before.received,
      recipient: recipient.stats() }));
  });
});
