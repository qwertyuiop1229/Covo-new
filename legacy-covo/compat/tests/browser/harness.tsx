import { ChatDeviceGate } from '../../../../src/components/ChatDeviceGate';
import { getMlsCiphersuite } from '../../../../src/crypto/mlsCiphersuite';
import * as groupMls from '../../../../src/crypto/mlsGroup';
import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { approvePairing, createRecoveryBackup, finishPairing, newPairRequest, openRecoveryBackup, pairingCode } from '../../../../src/crypto/deviceLifecycle';
import { exportAccountMaterial } from '../../../../src/crypto/deviceKeys';
import { createOlmConversation, createOlmIdentity, openOlmStore, prekeysOf, verifyOlmBundle, type DmEnvelope } from '../../../../src/crypto/olmDm';
import { encodeSecureMessageAction, readSecureMessageActions } from '../../../../src/utils/secureMessageActions';
import { rememberedDeviceStore } from '../../../../src/crypto/rememberedDevice';
import { openEncryptedStore } from '../../../../src/crypto/encryptedStore';
import { openMlsRoom } from '../../../../src/crypto/mlsRoomClient';
import React from 'react';
import { createRoot } from 'react-dom/client';
import {
  createApplicationMessage,
  createCommit,
  createGroup,
  decode,
  defaultCredentialTypes,
  encode,
  generateKeyPackage,
  joinGroup,
  mlsMessageDecoder,
  mlsMessageEncoder,
  processKeyPackage,
  processMessage,
  unsafeTestingAuthenticationService,
  wireformats,
} from 'ts-mls';
import { SecureMessageSearch } from '../../../../src/components/SecureMessageSearch';
import { DeviceSecurityPanel } from '../../../../src/components/DeviceSecurityPanel';
import { createDeviceEnrollment } from '../../../../src/crypto/deviceEnrollment';
import { createDeviceVault, unlockDeviceVault, verifyDevicePublicKeys, type DevicePublicKeys } from '../../../../src/crypto/deviceKeys';
import { openDeviceVaultStore } from '../../../../src/crypto/deviceStore';
import { openGeneratedDeviceSecret } from '../../../../src/crypto/generatedDeviceVault';
import { useRememberedDeviceUnlock } from '../../../../src/hooks/useRememberedDeviceUnlock';
import { clearSessionDeviceKeys, openSessionDeviceKeys } from '../../../../src/services/deviceLifecycleClient';
import { LoginDeviceCheck } from '../../../../src/components/LoginDeviceCheck';
import { DeviceLifecyclePanel } from '../../../../src/components/DeviceLifecyclePanel';
import { managedUser, setTestAccount, vaultNamespace } from './generatedLifecycleFixture';

const generated = new URLSearchParams(location.search).has('generated');
const uid = generated ? managedUser.uid : 'browser-test-user';
const testPassphrase = 'violet harbor green pebble orchard';
const store = openDeviceVaultStore(vaultNamespace);
const remoteTestKey = 'browser-test-public-directory-' + uid;
const enrollment = createDeviceEnrollment(uid, store, {
  async read() {
    const holdKey = 'covo-test-hold-directory';
    if (sessionStorage.getItem(holdKey)) {
      sessionStorage.removeItem(holdKey);
      await new Promise<never>(() => {});
    }
    return JSON.parse(sessionStorage.getItem(remoteTestKey) || 'null');
  },
  async registerFirst(keys) {
    if (sessionStorage.getItem(remoteTestKey)) throw new Error('Already registered');
    // This test-only directory retains public fields across a page reload.
    sessionStorage.setItem(remoteTestKey, JSON.stringify(keys));
  },
}, vaultNamespace);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function browserVaultCheck() {
  check(isSecureContext, 'Expected a secure context');
  const vault = await store.read(uid);
  check(vault?.registered, 'Expected registered durable vault');
  check(await verifyDevicePublicKeys(vault.publicKeys), 'Expected valid signature binding');
  const keys = await unlockDeviceVault(vault, testPassphrase);
  check(Object.values(keys).every((key) => !key.extractable), 'Expected non-extractable keys');
  check(!JSON.stringify(vault).includes(testPassphrase), 'Passphrase must not be persisted');
  for (const storedKey of [vault.accountRootKey, vault.accountSigningKey, vault.deviceSigningKey, vault.agreementKey]) {
    check(storedKey.ciphertext instanceof ArrayBuffer && storedKey.iv.byteLength === 12, 'IndexedDB must hold wrapped keys');
  }
  check(localStorage.length === 0, 'No private material may be placed in localStorage');
  const publicKeys: DevicePublicKeys = JSON.parse(sessionStorage.getItem(remoteTestKey)!);
  check(Object.keys(publicKeys).length === 8 && publicKeys.deviceId === vault.publicKeys.deviceId, 'Only public records may be sent');
  const algorithm = { name: 'ECDH', namedCurve: 'P-256' };
  const peer = await crypto.subtle.generateKey(algorithm, false, ['deriveBits']);
  const spki = publicKeys.agreementPublicKey.replace(/-/g, '+').replace(/_/g, '/') + '==';
  const publicKey = await crypto.subtle.importKey(
    'spki', Uint8Array.from(atob(spki), (character) => character.charCodeAt(0)), algorithm, false, [],
  );
  const [left, right] = await Promise.all([
    crypto.subtle.deriveBits({ name: 'ECDH', public: peer.publicKey }, keys.agreementKey, 256),
    crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, peer.privateKey, 256),
  ]);
  check(new Uint8Array(left).every((byte, index) => byte === new Uint8Array(right)[index]), 'Agreement keys did not match');
  new Uint8Array(left).fill(0);
  new Uint8Array(right).fill(0);

  const duplicate = await createDeviceVault(uid, testPassphrase);
  let duplicateRejected = false;
  try {
    await store.add(duplicate);
  } catch (error) {
    duplicateRejected = error instanceof DOMException && error.name === 'ConstraintError';
  }
  check(duplicateRejected, 'A duplicate vault must not replace a registered key');
  check((await store.read(uid))?.publicKeys.deviceId === vault.publicKeys.deviceId, 'Persisted device ID changed');
  const purpose = 'ConcurrentInitialization';
  const sessions = await Promise.all([
    openEncryptedStore<number>(purpose, uid, uid, testPassphrase),
    openEncryptedStore<number>(purpose, uid, uid, testPassphrase),
  ]);
  try {
    const counts = await Promise.all(sessions.map((session) => session.update(async (value) => {
      const count = (value ?? 0) + 1;
      return { state: count, result: count };
    })));
    check(counts.slice().sort().join(',') === '1,2', 'Concurrent first updates used different storage keys');
  } finally { sessions.forEach((session) => session.close()); }
  return 'IndexedDB vault verified';
}

async function mlsBrowserCheck() {
  const encoder = new TextEncoder();
  const suite = await getMlsCiphersuite();
  // Synthetic test credentials only. The library is excluded from the app build.
  const context = { cipherSuite: suite, authService: unsafeTestingAuthenticationService };
  async function testKeyPackage(identity: string) {
    return generateKeyPackage({
      credential: { credentialType: defaultCredentialTypes.basic, identity: encoder.encode(identity) },
      cipherSuite: suite,
    });
  }
  const [alice, bob] = await Promise.all([testKeyPackage('alice'), testKeyPackage('bob')]);
  const state = await createGroup({
    context, groupId: encoder.encode('covo-browser-test'),
    keyPackage: alice.publicPackage, privateKeyPackage: alice.privatePackage,
  });
  const proposal = await processKeyPackage({ context, state, keyPackage: bob.publicPackage });
  const commit = await createCommit({ context, state, extraProposals: [proposal] });
  check(commit.welcome, 'MLS welcome was missing');
  const welcome = decode(mlsMessageDecoder, encode(mlsMessageEncoder, commit.welcome));
  check(welcome?.wireformat === wireformats.mls_welcome, 'MLS welcome wire format was invalid');
  const bobState = await joinGroup({
    context, welcome: welcome.welcome, keyPackage: bob.publicPackage,
    privateKeys: bob.privatePackage, ratchetTree: commit.newState.ratchetTree,
  });
  const text = 'Covo MLS browser smoke test';
  const result = await createApplicationMessage({ context, state: commit.newState, message: encoder.encode(text) });
  const encoded = encode(mlsMessageEncoder, result.message);
  const message = decode(mlsMessageDecoder, encoded);
  check(message?.wireformat === wireformats.mls_private_message, 'Expected an MLS private message');
  check(!new TextDecoder().decode(encoded).includes(text), 'MLS encoded message contained plaintext');

  const modified = encoded.slice();
  modified[modified.length - 1] ^= 1;
  const tampered = decode(mlsMessageDecoder, modified);
  if (tampered?.wireformat === wireformats.mls_private_message) {
    let rejected = false;
    try {
      await processMessage({ context, state: bobState, message: tampered });
    } catch {
      rejected = true;
    }
    check(rejected, 'MLS accepted a corrupted ciphertext');
  }

  const decrypted = await processMessage({ context, state: bobState, message });
  check(decrypted.kind !== 'newState' && new TextDecoder().decode(decrypted.message) === text, 'MLS did not recover the message');
  return 'ts-mls 2.0.0 round trip verified';
}

async function olmBrowserCheck() {
  const pass = 'starlight violet curtain mountain ember';
  const namespace = 'olm-browser-test';
  async function device(uid: string) {
    const vault = await createDeviceVault(uid, pass);
    const keys = await unlockDeviceVault(vault, pass);
    const identity = await createOlmIdentity(vault.publicKeys, keys.deviceSigningKey);
    const local = await openOlmStore(namespace, uid, pass);
    await local.update(async () => ({ state: identity, result: undefined }));
    await verifyOlmBundle(identity.bundle, uid);
    return { ...identity, uid, local, signingKey: keys.deviceSigningKey };
  }
  const alice = await device('OlmBrowserAlice');
  const bob = await device('OlmBrowserBob');
  const remembered = rememberedDeviceStore(namespace, alice.uid, alice.bundle.device.deviceId);
  check(await remembered.read() === undefined, 'Browser unlock unexpectedly enabled itself');
  await remembered.save(pass);
  const restoredSecret = await rememberedDeviceStore(namespace, alice.uid, alice.bundle.device.deviceId).read();
  check(restoredSecret === pass, 'Non-exportable key did not survive IndexedDB reopen');
  check(await rememberedDeviceStore(namespace, bob.uid, alice.bundle.device.deviceId).read() === undefined,
    'Browser unlock crossed account boundaries');
  check(await rememberedDeviceStore(namespace, alice.uid, bob.bundle.device.deviceId).read() === undefined,
    'Browser unlock crossed device boundaries');
  await remembered.remove();
  check(await remembered.read() === undefined, 'Browser unlock remained enabled after removal');
  const envelopes: DmEnvelope[] = [];
  let offline = false;
  let loseReceipt = false;
  const attempts: DmEnvelope[] = [];
  const thread = alice.uid + '__' + bob.uid;
  function conversation(local: typeof alice.local, peer: typeof bob.bundle) {
    return createOlmConversation(local, {
      async reserve() { return prekeysOf(peer)[0]; },
      async send(message) {
        attempts.push(message);
        if (offline) throw new Error('Offline');
        if (!envelopes.some((entry) => entry.id === message.id)) envelopes.push(message);
        if (loseReceipt) {
          loseReceipt = false;
          throw new Error('Receipt was lost');
        }
      },
    }, thread, peer);
  }
  const a = conversation(alice.local, bob.bundle);
  const b = conversation(bob.local, alice.bundle);
  await Promise.all([a.confirm(), b.confirm()]);
  const text = 'ブラウザーで Olm の鍵を確認 🔐';
  await a.send(text);
  check(!JSON.stringify(envelopes[0]).includes(text), 'Olm payload exposed the body');
  const packet = envelopes[0];
  let rejected = false;
  try {
    await b.receive({ ...packet, ciphertext: (packet.ciphertext[0] === 'A' ? 'B' : 'A') + packet.ciphertext.slice(1) });
  } catch { rejected = true; }
  check(rejected && (await b.lines()).length === 0, 'Corrupted ciphertext was accepted');
  await b.receive(packet);
  await b.receive(packet);
  check((await b.lines()).length === 1 && (await b.lines())[0].text === text, 'Olm receive or deduplication failed');
  await b.send('返信');
  offline = true;
  const retraction = encodeSecureMessageAction({ type: 'retract', target: packet.id });
  const retractionId = crypto.randomUUID();
  let queued = false;
  try { await a.send(retraction, retractionId); }
  catch { queued = true; }
  const pendingLines = await a.lines();
  check(queued && pendingLines.find((line) => line.id === retractionId)?.delivery === 'pending'
    && readSecureMessageActions(pendingLines, (line) => line.sender).messages.some((line) => line.id === packet.id),
  'Pending deletion lost its retry state or was applied to the visible message');
  alice.local.close();
  const reopened = await openOlmStore(namespace, alice.uid, pass);
  try {
    const restored = conversation(reopened, bob.bundle);
    await restored.receive(envelopes[1]);
    const replyId = envelopes[1].id;
    const restoredLines = await restored.lines();
    check(restoredLines.find((line) => line.id === replyId)?.text === '返信', 'Restored Olm session failed');
    check(restoredLines.find((line) => line.id === retractionId)?.delivery === 'pending',
      'Pending retraction could not be found after reopening');
    await restored.hide(replyId);
    check(!(await restored.lines()).some((line) => line.id === replyId), 'Local delete did not hide the target');
    check((await b.lines()).some((line) => line.id === replyId), 'Local delete affected the other participant');
    offline = false;
    check(await restored.flush(), 'Pending delete was not retried');
    await b.receive(envelopes[2]);
    const visible = readSecureMessageActions(await b.lines(), (line) => line.sender).messages;
    check(visible.length === 1 && visible[0].id === replyId, 'Recipient still displays the retracted message');
    const otherTab = await openOlmStore(namespace, alice.uid, pass);
    try {
      await conversation(otherTab, bob.bundle).receive(envelopes[1]);
      check(!(await conversation(otherTab, bob.bundle).lines()).some((line) => line.id === replyId),
        'Local delete did not survive a second store opening');
    } finally { otherTab.close(); }
    const id = crypto.randomUUID();
    const followingId = crypto.randomUUID();
    const reply = encodeSecureMessageAction({ type: 'reply', target: replyId, text: 'same saved envelope' });
    const following = 'queued text after restart';
    const beforeEnqueue = attempts.length;
    await restored.enqueue(reply, id);
    await restored.enqueue(following, followingId);
    check(attempts.length === beforeEnqueue && !await restored.deliverNext(() => false),
      'Saving to the queue or suspending the sender invoked the transport');
    loseReceipt = true;
    await restored.deliverNext(() => true).then(() => { throw new Error('Expected lost receipt'); }, () => {});
    check((await restored.lines()).find((line) => line.id === id)?.delivery === 'pending', 'Local history marked an unconfirmed send complete');
    check(attempts.length === beforeEnqueue + 1 && (await restored.lines()).find((line) => line.id === followingId)?.delivery === 'queued',
      'Later entry advanced before first receipt');
    const attempt = JSON.stringify(attempts.at(-1));
    reopened.close();
    const restarted = await openOlmStore(namespace, alice.uid, pass);
    try {
      const afterRestart = conversation(restarted, bob.bundle);
      check((await afterRestart.lines()).find((line) => line.id === id)?.delivery === 'pending', 'Pending reply disappeared on restart');
      check((await afterRestart.lines()).find((line) => line.id === followingId)?.delivery === 'queued', 'Second entry disappeared on restart');
      check(await afterRestart.deliverNext(() => true), 'Pending head was not sent');
      check(attempt === JSON.stringify(attempts.at(-1)), 'Retried Olm envelope changed');
      check(await afterRestart.deliverNext(() => true) && attempts.at(-1)?.id === followingId, 'Queued tail was not sent in order');
      check(!await afterRestart.deliverNext(() => true), 'Empty queue attempted a send');
      check(attempts.length === beforeEnqueue + 3 && envelopes.at(-2)?.id === id && envelopes.at(-1)?.id === followingId,
        'An extra transport call or duplicate message was recorded');
      await b.receive(envelopes.at(-2)!);
      await b.receive(envelopes.at(-1)!);
      check((await b.lines()).find((line) => line.id === followingId)?.text === following, 'Peer could not decrypt the later message');
      const confirmedAttempts = attempts.length;
      await afterRestart.send(reply, id);
      check(attempts.length === confirmedAttempts && envelopes.filter((line) => line.id === id).length === 1,
        'Confirmed Olm message was sent twice');
      check((await afterRestart.lines()).find((line) => line.id === id)?.delivery === undefined, 'Confirmed Olm delivery still shows pending');
      const oldKeyId = crypto.randomUUID();
      await afterRestart.enqueue('queued for the former peer key', oldKeyId);
      const replacement = await createOlmIdentity(bob.bundle.device, bob.signingKey);
      const newKeyRoom = conversation(restarted, replacement.bundle);
      await newKeyRoom.confirm().then(() => { throw new Error('Replaced the peer key without confirmation'); }, () => {});
      await newKeyRoom.confirm(true);
      check((await newKeyRoom.lines()).find((line) => line.id === oldKeyId)?.delivery === 'stopped',
        'Queue state for the old peer key was lost or marked delivered');
      check(!await newKeyRoom.deliverNext(() => true) && attempts.length === confirmedAttempts,
        'A queued message was sent to the replacement key');
    } finally { restarted.close(); }
  } finally { reopened.close(); bob.local.close(); }
  return 'Olm WASM round trip verified';
}

async function recoveryBrowserCheck() {
  const vault = await store.read(uid);
  check(vault, 'Original vault missing');
  const material = await exportAccountMaterial(vault, testPassphrase);
  const words = 'browser recovery words separate from local';
  const backup = await createRecoveryBackup(uid, material, words);
  const codeResult = await openRecoveryBackup(uid, material.publicKey, backup.backup, 'code', backup.recoveryCode);
  const passResult = await openRecoveryBackup(uid, material.publicKey, backup.backup, 'passphrase', words);
  check(codeResult.material.signingKey === material.signingKey && passResult.material.root === material.root,
    'Recovery secrets did not restore the account');

  const pending = await newPairRequest(uid);
  async function scan(value: object) {
    const image = new Image();
    image.src = await QRCode.toDataURL(JSON.stringify(value), { width: 380 });
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const painter = canvas.getContext('2d');
    check(painter, 'Canvas unavailable');
    painter.drawImage(image, 0, 0);
    const pixels = painter.getImageData(0, 0, canvas.width, canvas.height);
    const result = jsQR(pixels.data, pixels.width, pixels.height);
    check(result, 'QR could not be decoded');
    return JSON.parse(result.data);
  }
  const request = await scan(pending.request);
  const key = (await unlockDeviceVault(vault, testPassphrase)).deviceSigningKey;
  const id = vault.publicKeys.deviceId;
  const approval = await approvePairing(request, uid, id, 2, key, material, await pairingCode(pending.request));
  const transferred = await finishPairing(pending, await scan(approval), {
    activeEpoch: 0, activeDeviceId: id, revision: 2, accountPublicKey: material.publicKey,
    devices: { [id]: { keys: vault.publicKeys, revoked: false } }, backup: backup.backup,
  });
  check(transferred.signingKey === material.signingKey, 'QR did not transfer the account key');
  return 'QR recovery browser check passed';
}

async function groupRemovalBrowserCheck() {
  const group = 'browser-server/browser-channel';
  const device = 'AAAAAAAAAAAAAAAAAAAAAA';
  const owner = await groupMls.newMlsPackage('Alice', device);
  const bob = await groupMls.newMlsPackage('Bob', device);
  const { keyPackage: _key, ...first } = owner.join;
  const room: groupMls.MlsRoom = { epoch: 0, revision: 0, seq: 0, roster: [first], joins: [bob.join], removals: [], bans: [], closed: false };
  let ownerState = await groupMls.newMlsGroup(group, owner);
  const addId = crypto.randomUUID();
  const add = await groupMls.commitMlsChange(group, ownerState, room, addId);
  room.roster = groupMls.nextMlsRoster(room);
  room.joins = [];
  room.epoch++;
  room.seq++;
  ownerState = add.state;
  const bobState = await groupMls.acceptMlsWelcome(group, bob, {
    id: addId, seq: room.seq, epoch: room.epoch, author: 'Alice', kind: 'commit', wire: add.wire,
    roster: room.roster, welcome: add.welcome,
  });
  const previous = [...room.roster];
  room.removals = ['Bob'];
  const removeId = crypto.randomUUID();
  const remove = await groupMls.commitMlsChange(group, ownerState, room, removeId);
  room.roster = groupMls.nextMlsRoster(room);
  room.removals = [];
  room.epoch++;
  room.seq++;
  let refusedCommit = false;
  try {
    await groupMls.receiveMlsEvent(group, bobState, previous, { id: removeId, seq: room.seq, epoch: room.epoch,
      author: 'Alice', kind: 'commit', roster: room.roster, wire: remove.wire });
  } catch { refusedCommit = true; }
  const id = crypto.randomUUID();
  const message = await groupMls.encryptMlsMessage(group, remove.state, room, id, 'Alice', 'post-removal');
  let rejected = false;
  try {
    await groupMls.receiveMlsEvent(group, bobState, previous, { id, seq: room.seq + 1, epoch: room.epoch,
      author: 'Alice', kind: 'message', wire: message.wire });
  } catch { rejected = true; }
  check(refusedCommit && rejected, 'The removed browser still accepted the next epoch');
  return 'MLS removal browser check passed';
}

async function mlsSendRetryCheck() {
  const vault = await createDeviceVault('browser-mls-sender', testPassphrase);
  const { deviceSigningKey } = await unlockDeviceVault(vault, testPassphrase);
  const { uid: sender, deviceId } = vault.publicKeys;
  let room: groupMls.MlsRoom | null = null;
  const events: groupMls.MlsEvent[] = [];
  const attempts: Array<Extract<groupMls.MlsCommand, { op: 'send' }>> = [];
  let permitted = true;
  let reads = 0;
  let drop: 'before' | 'after' | 'quota' | undefined = 'before';
  const group = 'server/channel';
  let moderated: groupMls.MlsRemoval[] = [];
  const transport: Parameters<typeof openMlsRoom>[5] = {
    async read(after) {
      reads++;
      return { room: structuredClone(room), moderated, events: events.filter((entry) => entry.seq > after), canBan: false, canSend: permitted };
    },
    async execute(command) {
      if (command.op === 'init') {
        const { keyPackage: _package, ...member } = groupMls.readMlsPackage(command.keyPackage, {
          uid: sender, device: deviceId, packageId: command.id,
        });
        room = { roster: [member], joins: [], removals: [], bans: [], epoch: 0, revision: 0, seq: 0, closed: false };
        return;
      }
      if (command.op === 'commit' && room) {
        const roster = groupMls.nextMlsRoster(room);
        events.push({ id: command.id, seq: ++room.seq, epoch: ++room.epoch, author: sender, kind: 'commit',
          wire: command.wire, welcome: command.welcome, roster });
        room = { ...room, roster, joins: [], removals: [], revision: room.revision + 1 };
        return;
      }
      if (command.op !== 'send' || !room || command.seq !== room.seq) throw new Error('Unexpected MLS request');
      check(permitted && !room.removals.length && !room.joins.length && room.epoch === command.epoch, 'Posted against stale authorization or epoch');
      attempts.push(command);
      if (drop === 'quota') { drop = undefined; throw Object.assign(new Error('Rate limited'), { status: 429 }); }
      if (drop === 'before') { drop = undefined; throw new Error('Request never arrived'); }
      events.push({ id: command.id, seq: ++room.seq, epoch: room.epoch, author: sender, kind: 'message', wire: command.wire });
      if (drop === 'after') { drop = undefined; throw new Error('Receipt was lost'); }
    },
  };
  const open = () => openMlsRoom('test-mls-retry', group, sender, deviceId, testPassphrase, transport, deviceSigningKey);
  const session = await open();
  try {
    await session.join();
    const first = crypto.randomUUID();
    await session.send('same ciphertext on retry', first).then(() => { throw new Error('Expected missing write'); }, () => {});
    await session.send('same ciphertext on retry', first);
    check(attempts.length === 2 && JSON.stringify(attempts[0]) === JSON.stringify(attempts[1]), 'Pending send was reencrypted');
    const bob = await groupMls.newMlsPackage('browser-mls-recipient', deviceId);
    room = { ...((await session.sync(false)).view.room!), joins: [bob.join] };
    const joined = await session.sync();
    const previousRoster = joined.view.room!.roster;
    const bobState = await groupMls.acceptMlsWelcome(group, bob, events.at(-1)!);
    const second = crypto.randomUUID(), third = crypto.randomUUID();
    const readsBeforeQueue = reads;
    await session.enqueue('same ID after lost receipt', second);
    await session.enqueue('queued before membership changed', third);
    check(reads === readsBeforeQueue, 'Locally queuing messages contacted the server');
    drop = 'after';
    await session.deliverNext(() => true).then(() => { throw new Error('Expected missing receipt'); }, () => {});
    session.close();
    const restored = await open();
    try {
      check((await restored.outgoing()).waiting.map((line) => line.id).join() === [second, third].join(), 'Local queue did not survive reopening');
      permitted = false;
      const held = await restored.deliverNext(() => true);
      check(held?.held && held.local.lines.at(-1)?.id === second && Number(attempts.length) === 3,
        'Already accepted message was sent twice or denied permission let a message through');
      permitted = true;
      room = { ...held.view.room!, removals: [bob.join.uid] };
      check((await restored.deliverNext(() => true))?.held && Number(attempts.length) === 3, 'Queued send went out before removal commit');
      await restored.sync();
      const beforeSend = reads;
      const delivered = await restored.deliverNext(() => true);
      check(delivered?.local.lines.at(-1)?.id === third && Number(attempts.length) === 4
        && !await restored.deliverNext(() => true) && reads - beforeSend === 1, 'Legacy receipt path should only read for confirmation');
      let removedPeerRead = false;
      try {
        const result = await groupMls.receiveMlsEvent(group, bobState, previousRoster, events.at(-1)!);
        removedPeerRead = 'line' in result && Boolean(result.line);
      } catch { /* The removed member has no keys for this epoch. */ }
      check(!removedPeerRead, 'Removed member could decrypt the queued message');
      const retried = crypto.randomUUID();
      await restored.enqueue('rate limited draft', retried);
      drop = 'quota';
      await restored.deliverNext(() => true).then(() => { throw new Error('Expected rate limit'); }, () => {});
      check((await restored.outgoing()).waiting[0]?.id === retried, 'Rate limit discarded the draft');
      await restored.deliverNext(() => true);
      check(JSON.stringify(attempts.at(-2)) === JSON.stringify(attempts.at(-1)), 'Rate limit retry changed the MLS ciphertext');
      moderated = [{ seq: 1, id: first }, { seq: 2, id: third }];
      const removed = await restored.sync(false);
      moderated = [{ seq: 1, id: first }];
      const replay = await restored.sync(false);
      check(removed.local.moderationCursor === 2 && replay.local.moderationCursor === 2
        && replay.local.removedIds?.length === 2, 'Replayed deletion changed the moderation cursor');
      const visible = readSecureMessageActions(replay.local.lines, (line) => line.author, replay.local.removedIds);
      check(!visible.messages.some((line) => line.id === first || line.id === third), 'Removed message returned after sync');
    } finally { restored.close(); }
    return 'MLS send retry verified';
  } finally { session.close(); }
}

async function encryptedStoreBudgetCheck() {
  const passphrase = 'benchmark amber ocean dawn forest';
  const namespace = 'store-budget-' + crypto.randomUUID();
  async function identity(uid: string) {
    const vault = await createDeviceVault(uid, passphrase);
    return createOlmIdentity(vault.publicKeys, (await unlockDeviceVault(vault, passphrase)).deviceSigningKey);
  }
  const [alice, bob] = await Promise.all([identity('StorageAlice'), identity('StorageBob')]);
  const local = await openOlmStore(namespace, alice.bundle.device.uid, passphrase);
  const thread = 'StorageAlice__StorageBob';
  let updates = 0;
  const store: Pick<typeof local, 'update'> = { update: (callback) => { updates++; return local.update(callback); } };
  let reserveStarted!: () => void;
  let resumeReservation!: () => void;
  const started = new Promise<void>((resolve) => { reserveStarted = resolve; });
  const release = new Promise<void>((resolve) => { resumeReservation = resolve; });
  const sendAttempts: string[] = [];
  const conversation = createOlmConversation(store, {
    async reserve() { reserveStarted(); await release; return prekeysOf(bob.bundle)[0]; },
    async send(message) { sendAttempts.push(message.id); },
  }, thread, bob.bundle);
  try {
    await local.update(async () => ({ state: alice, result: undefined }));
    await conversation.confirm();
    const first = conversation.send('prepare the first cipher');
    await started;
    try {
      const stillReadable = await Promise.race([conversation.lines().then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))]);
      check(stillReadable, 'Local history read was blocked by a remote prekey reservation');
    } finally { resumeReservation(); await first; }

    function sample(values: number[]) {
      const sorted = values.sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return Number(((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[mid]) / 2).toFixed(2));
    }
    const comparisons = [];
    for (const otherConversations of [0, 20]) {
      const text = '履歴の計測用データ'.repeat(60);
      const lines = Array.from({ length: 200 }, (_, index) => ({ id: 'fixture-' + index, sender: 'StorageBob', text }));
      const bytes = await local.update(async (state) => {
        check(state, 'No DM identity');
        const current = state.rooms[thread];
        const rooms: typeof state.rooms = { [thread]: { ...current, lines: [...lines] } };
        for (let index = 0; index < otherConversations; index++) rooms['existing-room-' + index] = { ...current, lines };
        const next = { ...state, rooms };
        return { state: next, result: new TextEncoder().encode(JSON.stringify(next)).byteLength };
      });
      const baseline: number[] = [], optimized: number[] = [], extraRead: number[] = [];
      for (let index = 0; index < 12; index++) {
        const withRefresh = index % 2 === 0;
        const id = crypto.randomUUID();
        const start = performance.now();
        const calls = updates;
        await conversation.enqueue('benchmark send ' + index, id);
        const lines = await conversation.deliverNext(() => true);
        check(lines?.at(-1)?.id === id && !lines.at(-1)?.delivery, 'The receipt did not return the committed history');
        if (withRefresh) {
          const reload = performance.now();
          check((await conversation.lines()).at(-1)?.id === id, 'The former refresh did not find the confirmed message');
          extraRead.push(performance.now() - reload);
          check(!await conversation.deliverNext(() => true), 'Confirmed drafts remained queued');
        }
        check(!lines.some((line) => line.delivery === 'pending' || line.delivery === 'queued'), 'The receipt still reported queued drafts');
        (withRefresh ? baseline : optimized).push(performance.now() - start);
        check(updates - calls === (withRefresh ? 5 : 3), 'Unexpected full encrypted-record access count');
      }
      comparisons.push({ otherConversations, bytes, baselineMs: sample(baseline), optimizedMs: sample(optimized), extraReadMs: sample(extraRead) });
    }
    check(sendAttempts.length === 25 && new Set(sendAttempts).size === sendAttempts.length, 'The warm sends duplicated an envelope');
    const mls = await openEncryptedStore<{ lines: string[]; cursor: number }>('MLS', namespace, 'fixture', passphrase);
    try {
      const mlsReads = [];
      for (const length of [1, 200]) {
        await mls.update(async () => ({ state: { lines: Array(length).fill('履歴の計測用データ'.repeat(60)), cursor: length }, result: undefined }));
        const timings = [];
        for (let index = 0; index < 12; index++) {
          const start = performance.now();
          await mls.update(async (state) => ({ state: state!, result: state!.cursor }));
          timings.push(performance.now() - start);
        }
        mlsReads.push({ length, readMs: sample(timings) });
      }
      return { comparisons, mlsReads };
    } finally { mls.close(); }
  } finally { local.close(); }
}

declare global {
  interface Window {
    covoBrowserCheck: { browserVaultCheck: typeof browserVaultCheck; mlsBrowserCheck: typeof mlsBrowserCheck; olmBrowserCheck: typeof olmBrowserCheck; recoveryBrowserCheck: typeof recoveryBrowserCheck; groupRemovalBrowserCheck: typeof groupRemovalBrowserCheck; mlsSendRetryCheck: typeof mlsSendRetryCheck; encryptedStoreBudgetCheck: typeof encryptedStoreBudgetCheck };
  }
}

window.covoBrowserCheck = { browserVaultCheck, mlsBrowserCheck, olmBrowserCheck, recoveryBrowserCheck, groupRemovalBrowserCheck, mlsSendRetryCheck, encryptedStoreBudgetCheck };

function GeneratedUnlockProbe() {
  const [opened, setOpened] = React.useState(false);
  useRememberedDeviceUnlock(vaultNamespace, uid, (secret) => {
    void (async () => {
      const vault = await store.read(uid);
      check(vault?.registered && vault.localUnlock && !vault.localUnlock.key.extractable, 'Expected an atomically saved device');
      check(secret === await openGeneratedDeviceSecret(vaultNamespace, vault), 'The chat hook did not restore the stored key');
      const keys = await openSessionDeviceKeys(managedUser, vault, secret);
      check(await openSessionDeviceKeys(managedUser, vault, secret) === keys, 'Chat screens did not reuse the same in-memory keys');
      setTestAccount(null);
      try {
        let refused = false;
        try { await openSessionDeviceKeys(managedUser, vault, secret); } catch { refused = true; }
        check(refused, 'A signed-out account could still open device keys');
      } finally { setTestAccount(managedUser); }
      check(await openSessionDeviceKeys(managedUser, vault, secret) !== keys, 'Logout did not purge the in-memory keys');
      clearSessionDeviceKeys(managedUser);
      const material = await exportAccountMaterial(vault, secret);
      const phrase = 'a separate generated-device recovery phrase';
      const recovery = await createRecoveryBackup(uid, material, phrase);
      await openRecoveryBackup(uid, material.publicKey, recovery.backup, 'code', recovery.recoveryCode);
      check(!keys.deviceSigningKey.extractable, 'Expected non-exportable signing key');
      const published = JSON.parse(sessionStorage.getItem(remoteTestKey)!);
      check(Object.keys(published).length === 8 && !JSON.stringify(published).includes(secret), 'Only public keys may be published');
      setOpened(true);
    })().catch((error) => { document.body.dataset.generatedCheck = String(error); });
  });
  return opened ? <>
    <output>生成した端末鍵で自動アンロックしました</output>
    <DeviceLifecyclePanel user={managedUser} onManaged={() => undefined} />
  </> : <output>端末鍵を待機中</output>;
}

function LoginProbe(){
  const [ready,setReady]=React.useState(false);
  return ready ? <output>確認完了</output> : <LoginDeviceCheck user={managedUser} onReady={()=>setReady(true)} />;
}

function GateProbe() {
  const [id, setId] = React.useState('');
  const namespace = vaultNamespace + location.search;
  return <><ChatDeviceGate namespace={namespace} user={managedUser} busy={false} opened={!!id} unlock={async secret => {
    const vault = await openDeviceVaultStore(namespace).read(managedUser.uid);
    if (!vault?.registered) throw new Error('Missing vault');
    await openSessionDeviceKeys(managedUser, vault, secret);
    setId(vault.publicKeys.deviceId);
  }} />{id && <output>{id}</output>}</>;
}

createRoot(document.getElementById('root')!).render(location.search.startsWith('?login') ? <LoginProbe/> : location.search.startsWith('?gate') ? <GateProbe /> : new URLSearchParams(location.search).has('restore')
  ? <DeviceLifecyclePanel user={managedUser} onManaged={() => undefined} />
  : <><DeviceSecurityPanel enrollment={enrollment} onDirectoryKnown={() => { document.body.dataset.directoryKnown = 'true'; }} />
  <SecureMessageSearch messages={[{ id: 'a', text: '端末内 Ｃｏｖｏ の検索' }, { id: 'b', text: '別の本文' }]}
    author={() => '確認用'} jump={(id) => { document.getElementById('search-' + id)?.focus(); }} />
  <p id="search-a" tabIndex={-1}>該当メッセージ</p>
  {generated && <GeneratedUnlockProbe />}
</>);
