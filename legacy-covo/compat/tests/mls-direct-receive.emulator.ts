import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDocFromServer, getDocsFromServer, limit, onSnapshot, orderBy, query, Timestamp, where,
  writeBatch, type DocumentData, type QuerySnapshot } from 'firebase/firestore';

// Load only into the demo project. The published rules do not expose this collection.
const candidate = `
        match /mls/state/deliveryProbe/{eventId} {
          function withinDeliveryWindow() {
            let uid = request.auth.uid;
            let room = get(/databases/$(database)/documents/servers/$(serverId)/channels/$(channelId)/mls/state).data;
            let grant = room.deliveryMembers[uid];
            let member = memberData(serverId, uid);
            return room.closed == false
              && !(uid in room.bans) && !(uid in room.removals)
              && grant.device == request.auth.token.get('covoDevice', '')
              && grant.joinedAt == member.joinedAt && resource.data.seq >= grant.since;
          }
          function mayReceive() {
            return isVerifiedUser()
              && canReadChannelContent(serverId, channelId) && !serverDeleting(serverId)
              && activeMlsDevice() && canReadMlsSignal(serverId, channelId) && withinDeliveryWindow();
          }
          allow get: if mayReceive();
          allow list: if request.query.limit <= 40 && mayReceive();
        }
`;

const server = 'servers/probe';
const channel = server + '/channels/thread';
const room = channel + '/mls/state';
const stream = room + '/deliveryProbe';
const member = server + '/members/Reader';
const lifecycle = 'deviceLifecycle/Reader';
const joinedAt = Timestamp.fromMillis(1000);
const device = 'FirstDevice';
const grant = { device, joinedAt, since: 2 };
const currentMembership = { uid: 'Reader', roleIds: ['readers'], joinedAt };
const currentDevice = { activeDeviceId: device, devices: { [device]: { revoked: false } } };
const currentRoom = { closed: false, bans: [], removals: [], deliveryMembers: { Reader: grant } };

async function waitForObservation(observation: Promise<void>, description: string) {
  const timer = new AbortController();
  try {
    await Promise.race([observation, delay(8000, undefined, { signal: timer.signal }).then(() => {
      throw new Error(`Timed out observing ${description}`);
    })]);
  } finally { timer.abort(); }
}

test('evaluate an isolated MLS delivery query and its authorization boundaries', { timeout: 45_000 }, async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/);
  const projectId = 'demo-covo-mls-delivery';
  const original = readFileSync('config/firebase/compat/firestore.rules', 'utf8');
  const marker = '        // Channel Messages (Fallback when RTDB is not configured)';
  assert.ok(original.includes(marker));
  const env = await initializeTestEnvironment({ projectId, firestore: { rules: original.replace(marker, candidate + marker) } });
  t.after(() => env.cleanup());

  type Fixture = Record<string, DocumentData | null>;
  async function save(fields: Fixture) {
    await env.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      const batch = writeBatch(db);
      for (const [path, value] of Object.entries(fields)) {
        if (value) batch.set(doc(db, path), value);
        else batch.delete(doc(db, path));
      }
      await batch.commit();
    });
  }
  const event = (seq: number) => ({ seq, kind: 'message', wire: 'synthetic-ciphertext' });
  const control = channel + '/mls/signal';
  const welcome = room + '/events/join';
  const keyPackage = room + '/packages/join';
  await save({
    [server]: { ownerId: 'Owner' }, [member]: currentMembership, [lifecycle]: currentDevice,
    [server + '/channels/parent']: { type: 'text', accessRoleId: 'readers' },
    [channel]: { type: 'text', parentId: 'parent' }, [room]: currentRoom, [control]: { seq: 2, revision: 1 },
    [stream + '/before']: event(1), [stream + '/since']: { seq: 2, kind: 'commit', wire: 'synthetic-commit' },
    [welcome]: { seq: 2, kind: 'commit', welcome: 'synthetic-private-welcome' },
    [keyPackage]: { keyPackage: 'synthetic-private-key-package' },
  });
  const reader = env.authenticatedContext('Reader', { email_verified: true, covoDevice: device }).firestore();
  const feed = (db: typeof reader, from: number, count = 40) => query(collection(db, stream), where('seq', '>=', from), orderBy('seq'), limit(count));
  assert.deepEqual((await assertSucceeds(getDocsFromServer(feed(reader, 2)))).docs.map((entry) => entry.id), ['since']);
  await assertFails(getDocsFromServer(feed(reader, 1)));
  await assertFails(getDocsFromServer(feed(reader, 2, 41)));
  for (const path of [stream + '/before', welcome, keyPackage, room]) await assertFails(getDocFromServer(doc(reader, path)));

  const deltas: number[][] = [];
  const signalDeltas: Array<{ seq: number; revision: number }> = [];
  let initial!: () => void;
  let received!: () => void;
  let controlReceived!: () => void;
  let controlOnly!: () => void;
  let denied!: () => void;
  const opened = new Promise<void>((resolve) => { initial = resolve; });
  const delivered = new Promise<void>((resolve) => { received = resolve; });
  const signalled = new Promise<void>((resolve) => { controlReceived = resolve; });
  const revised = new Promise<void>((resolve) => { controlOnly = resolve; });
  const disconnected = new Promise<void>((resolve) => { denied = resolve; });
  const stopProbe = onSnapshot(feed(reader, 2), { includeMetadataChanges: true }, (snapshot: QuerySnapshot<DocumentData>) => {
    if (snapshot.metadata.fromCache) return;
    const next = deltas.length ? snapshot.docChanges().filter((entry) => entry.type === 'added').map((entry) => entry.doc.get('seq'))
      : snapshot.docs.map((entry) => entry.get('seq'));
    if (next.length) deltas.push(next);
    if (deltas.length === 1) initial();
    if (deltas.at(-1)?.includes(3)) received();
  }, (error) => { if (error.code === 'permission-denied') denied(); });
  const stopSignal = onSnapshot(doc(reader, control), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache) return;
    const seq = snapshot.get('seq');
    const revision = snapshot.get('revision');
    signalDeltas.push({ seq, revision });
    if (seq === 3 && revision === 1) controlReceived();
    if (seq === 3 && revision === 2) controlOnly();
  });
  try {
    await waitForObservation(opened, 'the first server snapshot');
    await save({ [stream + '/next']: event(3), [control]: { seq: 3, revision: 1 } });
    await waitForObservation(Promise.all([delivered, signalled]).then(() => undefined), 'a post and its control signal');
    assert.deepEqual(deltas, [[2], [3]]);
    assert.equal(signalDeltas.filter(({ seq, revision }) => seq === 3 && revision === 1).length, 1);
    await save({ [control]: { seq: 3, revision: 2 } });
    await waitForObservation(revised, 'a control-only group update');
    assert.deepEqual(deltas, [[2], [3]]);
    await save({ [lifecycle]: { activeDeviceId: 'NewDevice', devices: { [device]: { revoked: true }, NewDevice: { revoked: false } } } });
    await assertFails(getDocsFromServer(feed(reader, 3)));
    await save({ [stream + '/new-epoch']: event(4) });
    await waitForObservation(disconnected, 'live subscription denial after revocation');
    assert.deepEqual(deltas, [[2], [3]], 'A revoked subscription must receive no further ciphertext');
    const replacement = env.authenticatedContext('Reader', { email_verified: true, covoDevice: 'NewDevice' }).firestore();
    await assertFails(getDocsFromServer(feed(replacement, 3)));
  } finally {
    stopProbe();
    stopSignal();
  }

  await save({ [lifecycle]: currentDevice });
  const denialCases: Array<{ changes: Fixture; restore: Fixture }> = [
    { changes: { [room]: { ...currentRoom, removals: ['Reader'] } }, restore: { [room]: currentRoom } },
    { changes: { [room]: { ...currentRoom, bans: ['Reader'] } }, restore: { [room]: currentRoom } },
    { changes: { [member]: null }, restore: { [member]: currentMembership } },
    { changes: { [member]: { ...currentMembership, joinedAt: Timestamp.fromMillis(2000) } }, restore: { [member]: currentMembership } },
    { changes: { [member]: { ...currentMembership, roleIds: [] } }, restore: { [member]: currentMembership } },
    { changes: { [server]: { ownerId: 'Owner', deleting: true } }, restore: { [server]: { ownerId: 'Owner' } } },
  ];
  for (const { changes, restore } of denialCases) {
    await save(changes);
    await assertFails(getDocsFromServer(feed(reader, 3)));
    await save(restore);
  }
  const laterEvents: Fixture = {};
  for (let seq = 5; seq <= 44; seq++) laterEvents[stream + '/later-' + seq] = event(seq);
  await save(laterEvents);
  const firstPage = await assertSucceeds(getDocsFromServer(feed(reader, 3)));
  const secondPage = await assertSucceeds(getDocsFromServer(feed(reader, firstPage.docs.at(-1)!.get('seq') + 1)));
  const caughtUp = [...firstPage.docs, ...secondPage.docs].map((entry) => entry.get('seq'));
  assert.deepEqual(caughtUp, Array.from({ length: 42 }, (_, index) => index + 3));
  t.diagnostic(JSON.stringify({ initialDelivery: deltas[0].length, liveDelivery: deltas[1].length,
    concurrentSignal: 1, controlOnlySignal: 1, catchUp: [firstPage.size, secondPage.size], revokedDelivery: 0 }));
});
