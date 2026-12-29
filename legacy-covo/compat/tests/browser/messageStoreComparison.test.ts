import assert from 'node:assert/strict';
import { createDeviceVault, unlockDeviceVault } from '../../../../src/crypto/deviceKeys';
import { createOlmConversation, createOlmIdentity, decryptOlm, encryptOlm, prekeysOf } from '../../../../src/crypto/olmDm';
import test from 'node:test';
import { decodeSecureMessageAction, encodeSecureMessageAction, readSecureMessageActions } from '../../../../src/utils/secureMessageActions';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { child, get, goOffline, goOnline, limitToLast, onValue, orderByKey, query as rtdbQuery, ref, remove, set, startAfter, update } from 'firebase/database';
import { collection, disableNetwork, doc, enableNetwork, getDocsFromServer, limitToLast as limitFirestore, onSnapshot, orderBy, query, startAfter as startFirestore, writeBatch } from 'firebase/firestore';

type RetentionFixtureLine = {
  id: string;
  sender: string;
  text: string;
  sentAt: number;
  storedBytes: number;
  sessionSetup?: boolean;
};

// Local analysis of a fully decrypted fixture. This does not provide a deletion path.
function previewRetention(
  timeline: readonly RetentionFixtureLine[], cutoff: number,
  completeHistory: boolean, confirmedThrough: readonly (number | undefined)[],
) {
  const confirmed = confirmedThrough.filter((time): time is number => time !== undefined);
  if (!completeHistory || !confirmed.length || confirmed.length !== confirmedThrough.length
    || !Number.isSafeInteger(cutoff) || !confirmed.every(Number.isSafeInteger)
    || new Set(timeline.map((line) => line.id)).size !== timeline.length
    || timeline.some((line) => !Number.isSafeInteger(line.sentAt))) return [];
  const oldestConfirmed = Math.min(...confirmed);
  const { messages, pins, removed } = readSecureMessageActions(timeline, ({ sender }) => sender);
  const newest = [...messages].sort((a, b) => b.sentAt - a.sentAt || b.id.localeCompare(a.id)).slice(0, 100);
  const keep = new Set([...newest.map(({ id }) => id), ...pins.keys(), ...removed]);
  const byId = new Map(messages.map((line) => [line.id, line]));

  for (const line of timeline) {
    const action = decodeSecureMessageAction(line.text);
    // Control events remain intact in this estimate. The boundary timestamp can contain an unprocessed envelope.
    if ((action && action.type !== 'reply') || line.sessionSetup || line.sentAt > cutoff || line.sentAt >= oldestConfirmed) {
      keep.add(line.id);
    }
  }
  // Follow reply chains from retained messages to the oldest referenced ancestor.
  for (const id of keep) {
    const target = byId.get(id)?.replyTo;
    if (target) keep.add(target);
  }
  return timeline.filter(({ id }) => !keep.has(id));
}

type RegisteredFixtureDevice = { id: string; epoch: number; revision: number };
type FixtureReceipt = RegisteredFixtureDevice & { contiguousThrough: number };
type RelationSnapshot = { head: string; complete: boolean };

function qualifiedReceipts(
  devices: readonly RegisteredFixtureDevice[], receipts: readonly FixtureReceipt[],
  snapshot: RelationSnapshot, currentHead: string,
): number[] | undefined {
  // Prototype inputs come from an authoritative device roster and a verified local snapshot.
  if (!devices.length || new Set(devices.map(({ id }) => id)).size !== devices.length
    || receipts.length !== devices.length || !snapshot.complete || !currentHead || snapshot.head !== currentHead) return;
  const confirmed: number[] = [];
  for (const device of devices) {
    const matches = receipts.filter(({ id }) => id === device.id);
    if (matches.length !== 1) return;
    const [receipt] = matches;
    if (receipt.epoch !== device.epoch || receipt.revision !== device.revision
      || !Number.isSafeInteger(receipt.contiguousThrough)) return;
    confirmed.push(receipt.contiguousThrough);
  }
  return confirmed;
}

test('compare encrypted-message history, two live readers, reconnect and expiry in both emulators', { timeout: 25_000 }, async (t) => {
  const projectId = 'demo-covo-message-store';
  for (const host of [process.env.FIRESTORE_EMULATOR_HOST, process.env.FIREBASE_DATABASE_EMULATOR_HOST]) {
    assert.match(host ?? '', /^127\.0\.0\.1:\d+$/);
  }
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[key];
  const db = await initializeTestEnvironment({
    projectId,
    // Isolate payload measurements with the same stable membership in both stores.
    firestore: { rules: "rules_version = '2'; service cloud.firestore { match /databases/{db}/documents { match /threads/room/{path=**} { allow read: if request.auth.uid in ['alice', 'bob']; } } }" },
    database: { rules: JSON.stringify({ rules: { threads: { room: {
      '.read': "auth != null && root.child('members').child(auth.uid).val() == true"
        + " && (auth.token.fixtureDevice == null || root.child('devices').child(auth.uid).child(auth.token.fixtureDevice).val() == true)",
    } } } }) },
  });
  t.after(() => db.cleanup());
  const member = db.authenticatedContext('bob');
  const oldDay = '2026-12-07';
  const newDay = '2026-12-14';
  const [alice, bob] = await Promise.all(['alice', 'bob'].map(async (uid) => {
    const passphrase = 'local ciphertext comparison';
    const vault = await createDeviceVault(uid, passphrase);
    const keys = await unlockDeviceVault(vault, passphrase);
    return createOlmIdentity(vault.publicKeys, keys.deviceSigningKey);
  }));
  const thread = 'alice__bob';
  await t.test('local Olm preserves an earlier pin across the window and releases it after unpin', async () => {
    let local = structuredClone(alice);
    const room = createOlmConversation({
      async update(apply) {
        const result = await apply(local);
        local = result.state;
        return result.result;
      },
    }, {
      async reserve() { return prekeysOf(bob.bundle)[0]; },
      async send() { /* Keep the fixture entirely local. */ },
    }, thread, bob.bundle);
    await room.confirm();
    const target = 'aa000000-0000-4000-8000-000000000001';
    await room.send('以前のピン留め対象', target);
    await room.send(encodeSecureMessageAction({ type: 'pin', target, on: true }));
    assert.equal(readSecureMessageActions(await room.lines(), ({ sender }) => sender).pins.get(target), 'alice');
    for (let i = 0; i < 201; i++) await room.send('履歴ウィンドウの投稿 ' + i);
    const lines = await room.lines();
    assert.equal(lines.length, 202);
    const restored = readSecureMessageActions(lines, ({ sender }) => sender);
    assert.equal(restored.pins.get(target), 'alice');
    assert.equal(restored.messages.find((line) => line.id === target)?.text, '以前のピン留め対象');
    await room.send(encodeSecureMessageAction({ type: 'pin', target, on: false }));
    await room.send('次の投稿');
    const unpinned = await room.lines();
    assert.equal(readSecureMessageActions(unpinned, ({ sender }) => sender).pins.has(target), false);
    assert.equal(unpinned.some((line) => line.id === target), false);
  });
  const aliceFields = { version: 1 as const, sender: 'alice', recipient: 'bob' };
  const initial = encryptOlm(alice.account, undefined, bob.bundle, prekeysOf(bob.bundle)[0], thread,
    { ...aliceFields, id: '00000000-0000-4000-8000-000000000001' }, '最初の投稿');
  const bobInbound = decryptOlm(bob.account, undefined, alice.bundle, thread, initial.message);
  const reply = encryptOlm(bobInbound.account, bobInbound.session, alice.bundle, undefined, thread,
    { version: 1, id: '00000000-0000-4000-8000-000000000002', sender: 'bob', recipient: 'alice' }, '最初の返信');
  let aliceSession = decryptOlm(alice.account, initial.session, bob.bundle, thread, reply.message).session;
  const messageId = (id: string) => 'aa000000-0000-4000-8000-00000000' + id;
  const fixtureActions: Record<string, string> = {
    '0016': encodeSecureMessageAction({ type: 'reply', target: messageId('0014'), text: '関連する返信元の確認' }),
    '0220': encodeSecureMessageAction({ type: 'reply', target: messageId('0016'), text: '元の返信を参照する' }),
    '0221': encodeSecureMessageAction({ type: 'pin', target: messageId('0015'), on: true }),
    '0222': encodeSecureMessageAction({ type: 'retract', target: messageId('0018') }),
  };
  const textFor = (id: string) => fixtureActions[id] ?? '新着メッセージ ' + id + '。次の打ち合わせは明日の午後です。';
  function createRow(id: string, sentAt: number) {
    const packet = encryptOlm(alice.account, aliceSession, bob.bundle, undefined, thread,
      { ...aliceFields, id: messageId(id) }, textFor(id));
    aliceSession = packet.session;
    assert.equal(packet.message.messageType, 1);
    return { ...packet.message, senderIdentity: alice.bundle.identity, recipientIdentity: bob.bundle.identity,
      recipientEpoch: 0, sentAt };
  }
  const rows = Object.fromEntries(Array.from({ length: 240 }, (_, i) => {
    const id = String(i).padStart(4, '0');
    return [id, createRow(id, 1_797_000_000_000 + i)];
  }));
  const cutoff = Date.parse('2026-12-14T00:00:00+09:00') - 7 * 86_400_000;
  const describe = (packet: typeof initial.message, text: string, sentAt: number, sessionSetup?: boolean): RetentionFixtureLine =>
    ({ id: packet.id, sender: packet.sender, text, sentAt, storedBytes: Buffer.byteLength(JSON.stringify(packet)), sessionSetup });
  const timeline = [describe(initial.message, bobInbound.text, cutoff - 152, true),
    describe(reply.message, '最初の返信', cutoff - 151, true)];
  let bobSession = reply.session;
  let phoneSession = bobSession;
  for (const [index, item] of Object.values(rows).entries()) {
    const decoded = decryptOlm(bobInbound.account, bobSession, alice.bundle, thread, item);
    bobSession = decoded.session;
    if (index === 29) phoneSession = bobSession;
    timeline.push(describe(item, decoded.text, cutoff + index - 149));
  }
  const scenarios = [
    ['caught-up', [cutoff + 200, cutoff + 200]],
    ['long-offline', [cutoff + 200, cutoff - 120]],
    ['unknown-checkpoint', [cutoff + 200, undefined]],
  ] as const;
  const candidatesFor = (cursors: readonly (number | undefined)[], complete = true) =>
    previewRetention(timeline, cutoff, complete, cursors);
  const caughtUp = candidatesFor(scenarios[0][1]);
  const removedIds = new Set(caughtUp.map(({ id }) => id));
  const before = readSecureMessageActions(timeline, ({ sender }) => sender);
  const projection = readSecureMessageActions(timeline.filter(({ id }) => !removedIds.has(id)), ({ sender }) => sender);
  assert.deepEqual(projection.messages.slice(-100), before.messages.slice(-100));
  assert.deepEqual(projection.pins, before.pins);
  assert.deepEqual(projection.removed, before.removed);
  for (const protectedId of ['0014', '0015', '0016', '0018', '0150', '0200']) {
    assert.equal(removedIds.has(messageId(protectedId)), false);
  }
  assert.equal(removedIds.has(initial.message.id), false);
  assert.equal(removedIds.has(reply.message.id), false);
  assert.ok(caughtUp.length > 0);
  assert.equal(candidatesFor(scenarios[0][1], false).length, 0);
  assert.equal(candidatesFor(scenarios[2][1]).length, 0);
  const offline = candidatesFor(scenarios[1][1]);
  assert.ok(offline.length > 0 && offline.length < caughtUp.length);
  assert.ok(offline.every(({ sentAt }) => sentAt < cutoff - 120));
  for (const [label, cursors] of scenarios) {
    const candidates = candidatesFor(cursors);
    t.diagnostic(JSON.stringify({ retentionPreview: label, total: timeline.length, candidates: candidates.length,
      serializedCandidateBytes: candidates.reduce((sum, { storedBytes }) => sum + storedBytes, 0) }));
  }
  await t.test('retention preview stops at a missing key generation, older client or incomplete relationship snapshot', () => {
    const devices = [{ id: 'desktop', epoch: 1, revision: 2 }, { id: 'phone', epoch: 2, revision: 4 }];
    const head = 'fixture-head-242';
    const complete = { head, complete: true };
    const [desktop, phone] = devices.map((device) => ({ ...device, contiguousThrough: cutoff + 200 }));
    const cases = [
      { name: 'synchronized', receipts: [desktop, phone], snapshot: complete, expected: 134 },
      { name: 'offline-with-valid-checkpoint', receipts: [desktop, { ...phone, contiguousThrough: cutoff - 120 }], snapshot: complete, expected: 25 },
      { name: 'offline-without-checkpoint', receipts: [desktop], snapshot: complete, expected: 0 },
      { name: 'old-client', receipts: [phone], snapshot: complete, expected: 0 },
      { name: 'old-key-same-high-cursor', receipts: [desktop, { ...phone, epoch: phone.epoch - 1 }], snapshot: complete, expected: 0 },
      { name: 're-added-device-old-receipt', receipts: [desktop, { ...phone, revision: phone.revision - 1 }], snapshot: complete, expected: 0 },
      { name: 'duplicate-receipt', receipts: [desktop, phone, phone], snapshot: complete, expected: 0 },
      { name: 'new-operation-after-snapshot', receipts: [desktop, phone], snapshot: { ...complete, head: 'fixture-head-241' }, expected: 0 },
      { name: 'missing-relationships-with-current-cursor', receipts: [desktop, phone], snapshot: { ...complete, complete: false }, expected: 0 },
    ];
    for (const { name, receipts, snapshot, expected } of cases) {
      const accepted = qualifiedReceipts(devices, receipts, snapshot, head);
      const candidates = accepted ? candidatesFor(accepted) : [];
      assert.equal(candidates.length, expected, name);
      t.diagnostic(JSON.stringify({ retentionCoverage: name, candidates: candidates.length }));
    }
    // A revoked device's old receipt cannot stand in for a replacement that has no receipt.
    assert.equal(qualifiedReceipts([devices[0], { ...devices[1], id: 'replacement' }], [desktop, phone], complete, head), undefined);
    assert.equal(qualifiedReceipts([devices[0], devices[0]], [desktop, phone], complete, head), undefined);
    assert.equal(qualifiedReceipts(devices, [desktop, phone, { ...phone, id: 'old' }], complete, head), undefined);
    assert.deepEqual(candidatesFor([NaN]), []);
    assert.deepEqual(previewRetention([...timeline, timeline[0]], cutoff, true, [cutoff]), []);
  });
  await db.withSecurityRulesDisabled(async (admin) => {
    const batch = writeBatch(admin.firestore());
    for (const [id, body] of Object.entries(rows)) {
      batch.set(doc(admin.firestore(), 'threads/room/messages/' + id), body);
    }
    await batch.commit();
    await set(ref(admin.database()), { members: { alice: true, bob: true }, devices: { bob: { desktop: true, phone: true } }, threads: { room: {
      [newDay]: rows, [oldDay]: { '0000': rows['0000'], '0001': rows['0001'] },
    } } });
  });
  const history = collection(member.firestore(), 'threads/room/messages');
  const bucket = ref(member.database(), 'threads/room/' + newDay);
  for (const [label, after, expected] of [['open', undefined, 50], ['reconnect', '0220', 19], ['next-message', '0238', 1]] as const) {
    const fsQuery = query(history, orderBy('sentAt'), ...(after ? [startFirestore(rows[after].sentAt)] : []), limitFirestore(50));
    const rtQuery = rtdbQuery(bucket, orderByKey(), ...(after ? [startAfter(after)] : []), limitToLast(50));
    const [docs, snapshot] = await Promise.all([getDocsFromServer(fsQuery), get(rtQuery)]);
    const fromFirestore = Object.fromEntries(docs.docs.map((item) => [item.id, item.data()]));
    const fromRtdb = snapshot.val();
    assert.deepEqual(fromRtdb, fromFirestore);
    assert.equal(docs.size, expected);
    t.diagnostic(JSON.stringify({ label, records: expected, serializedPayloadBytes: Buffer.byteLength(JSON.stringify(fromRtdb)) }));
  }
  const desktop = db.authenticatedContext('bob', { fixtureDevice: 'desktop' });
  const phone = db.authenticatedContext('bob', { fixtureDevice: 'phone' });
  const desktopDb = desktop.firestore();
  const phoneDb = phone.firestore();
  const desktopRtdb = desktop.database();
  const phoneRtdb = phone.database();
  const write = async (id: string, sentAt: number) => {
    const body = createRow(id, sentAt);
    await db.withSecurityRulesDisabled(async (admin) => {
      const batch = writeBatch(admin.firestore());
      batch.set(doc(admin.firestore(), 'threads/room/messages/' + id), body);
      await Promise.all([batch.commit(), set(ref(admin.database(), 'threads/room/' + newDay + '/' + id), body)]);
    });
    return body;
  };
  function watchNext(firestore: typeof desktopDb, rtdb: typeof desktopRtdb, id: string, after: string, afterAt: number) {
    const base = 'threads/room';
    const fsQuery = query(collection(firestore, base + '/messages'), orderBy('sentAt'), startFirestore(afterAt));
    const rtQuery = rtdbQuery(ref(rtdb, base + '/' + newDay), orderByKey(), startAfter(after));
    const firestoreValue = new Promise<unknown>((resolve, reject) => {
      const stop = onSnapshot(fsQuery, (snapshot) => {
        const row = snapshot.docs.find((entry) => entry.id === id);
        if (!row || snapshot.metadata.fromCache) return;
        stop();
        resolve(row.data());
      }, reject);
      t.after(stop);
    });
    const rtdbValue = new Promise<unknown>((resolve, reject) => {
      const stop = onValue(rtQuery, (snapshot) => {
        const row = snapshot.child(id);
        if (!row.exists()) return;
        stop();
        resolve(row.val());
      }, reject);
      t.after(stop);
    });
    return Promise.all([firestoreValue, rtdbValue]);
  }
  await t.test('offline Olm resumes after physical pruning of confirmed ciphertext in both stores', async () => {
    const path = 'threads/room/pruned';
    const removals = new Set(offline.map((item) => item.id));
    const keys = Object.keys(rows).filter((key) => removals.has(rows[key].id));
    assert.equal(keys.length, 25);
    await disableNetwork(phoneDb);
    goOffline(phoneRtdb);
    try {
      await db.withSecurityRulesDisabled(async (admin) => {
        const fs = admin.firestore();
        const rt = ref(admin.database(), path);
        const seed = writeBatch(fs);
        for (const [key, row] of Object.entries(rows)) seed.set(doc(fs, path, key), row);
        await Promise.all([seed.commit(), set(rt, rows)]);
        const batch = writeBatch(fs);
        for (const key of keys) batch.delete(doc(fs, path, key));
        await Promise.all([batch.commit(), update(rt, Object.fromEntries(keys.map((key) => [key, null])))]);
      });
    } finally {
      await enableNetwork(phoneDb);
      goOnline(phoneRtdb);
    }
    const [docs, rt] = await Promise.all([getDocsFromServer(query(collection(phoneDb, path), orderBy('sentAt'))),
      get(ref(phoneRtdb, path))]);
    const persisted = Object.fromEntries(docs.docs.map((item) => [item.id, item.data()]));
    assert.deepEqual(persisted, rt.val());
    assert.equal(docs.size, 215);
    for (const key of keys) assert.equal(persisted[key], undefined);
    const resumed = timeline.slice(0, 32);
    let session = phoneSession;
    for (const snapshot of docs.docs) {
      if (snapshot.id <= '0029') continue;
      const packet = snapshot.data() as typeof initial.message;
      const result = decryptOlm(bobInbound.account, session, alice.bundle, thread, packet);
      session = result.session;
      assert.equal(result.text, textFor(snapshot.id));
      resumed.push(describe(packet, result.text, cutoff + Number(snapshot.id) - 149));
    }
    assert.equal(resumed.length, timeline.length);
    const visible = readSecureMessageActions(resumed, ({ sender }) => sender);
    assert.deepEqual(visible, before);
    assert.ok(visible.pins.has(messageId('0015')));
    assert.ok(visible.removed.has(messageId('0018')));
    assert.equal(visible.messages.find((line) => line.id === messageId('0220'))?.replyTo, messageId('0016'));
    t.diagnostic('Pruned 25/240 envelopes in each emulator. Decrypted all 210 missed packets from checkpoint 29.');
  });

  const previousTime = rows['0239'].sentAt;
  const live = [watchNext(desktopDb, desktopRtdb, '0240', '0239', previousTime), watchNext(phoneDb, phoneRtdb, '0240', '0239', previousTime)];
  const first = await write('0240', previousTime + 1);
  assert.deepEqual(await Promise.all(live), [[first, first], [first, first]]);
  // A device which never received the initial session packet cannot open a retained ratcheted message.
  assert.throws(() => decryptOlm(bob.account, undefined, alice.bundle, thread, first), /Initial message required/);
  const decryptedFirst = decryptOlm(bobInbound.account, bobSession, alice.bundle, thread, first);
  assert.equal(decryptedFirst.text, textFor('0240'));

  await disableNetwork(phoneDb);
  goOffline(phoneRtdb);
  const desktopLive = watchNext(desktopDb, desktopRtdb, '0241', '0240', first.sentAt);
  const missed = await write('0241', first.sentAt + 1);
  assert.deepEqual(await desktopLive, [missed, missed]);
  await enableNetwork(phoneDb);
  goOnline(phoneRtdb);
  assert.deepEqual(await watchNext(phoneDb, phoneRtdb, '0241', '0240', first.sentAt), [missed, missed]);
  assert.equal(decryptOlm(bobInbound.account, decryptedFirst.session, alice.bundle, thread, missed).text, textFor('0241'));
  t.diagnostic('Both clients receive real Olm ciphertext; the missed packet decrypts from the previous session state.');

  // Explicit pin flags belong to this fixture. Production E2EE pins are encrypted events.
  const retentionRows = Object.fromEntries([
    ...Array.from({ length: 98 }, (_, i) => [`recent-${i}`, { sentAt: cutoff + i + 1, pinned: false }] as const),
    ['z-keep-at-tie', { sentAt: cutoff, pinned: false }],
    ['y-keep-at-tie', { sentAt: cutoff, pinned: false }],
    ['x-expired-at-tie', { sentAt: cutoff, pinned: false }],
    ['expired', { sentAt: cutoff - 1, pinned: false }],
    ['pinned', { sentAt: cutoff - 2, pinned: true }],
  ] as const);
  const deletionsFor = (fixture: typeof retentionRows) =>
    Object.entries(fixture)
      .sort(([aId, a], [bId, b]) => b.sentAt - a.sentAt || bId.localeCompare(aId))
      .slice(100)
      .filter(([, row]) => row.sentAt <= cutoff && !row.pinned)
      .map(([id]) => id);
  const deleteIds = deletionsFor(retentionRows);
  assert.deepEqual(deleteIds, ['x-expired-at-tie', 'expired']);
  assert.deepEqual(deletionsFor({ expired: retentionRows.expired }), []);
  // A message may be outside the latest 100 and still be under seven days old.
  assert.deepEqual(deletionsFor(Object.fromEntries(Array.from({ length: 101 }, (_, i) =>
    [`new-${i}`, { sentAt: cutoff + i + 1, pinned: false }]))), []);

  const retentionPath = 'threads/room/retention';
  await db.withSecurityRulesDisabled(async (admin) => {
    const rtFixture = ref(admin.database(), retentionPath);
    const firestore = admin.firestore();
    const seed = writeBatch(firestore);
    for (const [id, item] of Object.entries(retentionRows)) seed.set(doc(firestore, retentionPath + '/' + id), item);
    await Promise.all([seed.commit(), set(rtFixture, retentionRows)]);
    const batch = writeBatch(firestore);
    for (const id of deleteIds) batch.delete(doc(firestore, retentionPath + '/' + id));
    await Promise.all([batch.commit(), update(rtFixture, Object.fromEntries(deleteIds.map((id) => [id, null])))]);
  });
  const kept = Object.fromEntries(Object.entries(retentionRows).filter(([id]) => !deleteIds.includes(id)));
  assert.equal(Object.keys(kept).length, 101);
  assert.deepEqual((await get(ref(member.database(), retentionPath))).val(), kept);
  assert.deepEqual(Object.fromEntries((await getDocsFromServer(collection(member.firestore(), retentionPath)))
    .docs.map((item) => [item.id, item.data()])), kept);
  assert.deepEqual(deletionsFor(kept), []);
  t.diagnostic('Seven-day cutoff, latest 100, old pin and safe repeat verified with explicit fixture metadata.');

  await assert.rejects(get(ref(db.authenticatedContext('guest').database(), 'threads/room/' + newDay)));
  await db.withSecurityRulesDisabled(async (admin) => {
    await remove(ref(admin.database(), 'threads/room/' + oldDay));
  });
  assert.equal((await get(child(ref(member.database(), 'threads/room'), oldDay))).exists(), false);
  assert.equal((await get(bucket)).size, 242);
  const phoneQuery = rtdbQuery(ref(phoneRtdb, 'threads/room/' + newDay), orderByKey(), startAfter('0240'));
  let phoneOnline!: () => void;
  const online = new Promise<void>((resolve) => { phoneOnline = resolve; });
  let observePhone!: (outcome: string) => void;
  const phoneOutcome = new Promise<string>((resolve) => { observePhone = resolve; });
  const phoneIds = new Set<string>();
  const stopPhone = onValue(phoneQuery, (snapshot) => {
    snapshot.forEach((entry) => { phoneIds.add(entry.key!); });
    if (snapshot.child('0241').exists()) phoneOnline();
    if (snapshot.child('0242').exists()) observePhone('received');
  }, (error) => observePhone(error.message));
  t.after(stopPhone);
  await online;
  await db.withSecurityRulesDisabled((admin) => remove(ref(admin.database(), 'devices/bob/phone')));
  const stillAuthorized = watchNext(desktopDb, desktopRtdb, '0242', '0241', missed.sentAt);
  const afterRemoval = await write('0242', missed.sentAt + 1);
  assert.deepEqual(await stillAuthorized, [afterRemoval, afterRemoval]);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([phoneOutcome, new Promise<string>((resolve) => {
    deadline = setTimeout(() => resolve('no callback within two seconds'), 2000);
  })]);
  clearTimeout(deadline);
  assert.equal(phoneIds.has('0242'), false);
  t.diagnostic('RTDB open listener after local grant removal: ' + outcome + '; new packet not observed');
  stopPhone();
  goOffline(phoneRtdb);
  const reconnectedPhone = db.authenticatedContext('bob', { fixtureDevice: 'phone' }).database();
  await assert.rejects(get(rtdbQuery(ref(reconnectedPhone, 'threads/room/' + newDay), orderByKey(), startAfter('0240'))));

  await db.withSecurityRulesDisabled((admin) => remove(ref(admin.database(), 'members/bob')));
  await assert.rejects(get(bucket));
  t.diagnostic('A single day-path removal drops that bucket and keeps the current day. Authorization propagation across databases is outside this payload benchmark.');
});
