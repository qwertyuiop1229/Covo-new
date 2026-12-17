import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import {
  accountKeyFingerprint,
  createDeviceVault,
  DeviceKeyError,
  unlockDeviceVault,
  validateDevicePassphrase,
  verifyDevicePublicKeys,
  type DevicePublicKeys,
  type DeviceVault,
} from './deviceKeys';
import { createDeviceEnrollment, type DeviceDirectory } from './deviceEnrollment';
import type { DeviceVaultStore } from './deviceStore';
import { openGeneratedDeviceSecret } from './generatedDeviceVault';

const passphrase = 'orchid harbor maple velvet cabin';
let vault: DeviceVault;

before(async () => {
  vault = await createDeviceVault('test-user', passphrase);
});

test('creates separate account, device signing and agreement keys with a valid certificate', async () => {
  assert.equal(vault.publicKeys.version, 1);
  assert.match(vault.publicKeys.deviceId, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(await verifyDevicePublicKeys(vault.publicKeys), true);
  assert.equal(await verifyDevicePublicKeys({ ...vault.publicKeys, uid: 'different-user' }), false);
  assert.equal(await verifyDevicePublicKeys({
    ...vault.publicKeys, agreementPublicKey: vault.publicKeys.deviceSigningPublicKey,
  }), false);
  assert.match(await accountKeyFingerprint(vault.publicKeys), /^[0-9A-F]{8}( [0-9A-F]{8}){7}$/);
  assert.equal(vault.salt.byteLength, 16);
  assert.equal(vault.accountRootKey.ciphertext.byteLength, 48);
  const ivs = [vault.accountRootKey.iv, vault.accountSigningKey.iv, vault.deviceSigningKey.iv, vault.agreementKey.iv];
  assert.ok(ivs.every((iv) => iv.byteLength === 12));
  assert.equal(new Set(ivs.map((iv) => Buffer.from(iv).toString('hex'))).size, 4);
});

test('unwrapped keys are non-extractable and the signing key matches the directory public key', async () => {
  const keys = await unlockDeviceVault(vault, passphrase);
  assert.ok(Object.values(keys).every((key) => key.extractable === false));
  assert.deepEqual(keys.agreementKey.usages, ['deriveBits']);
  await assert.rejects(crypto.subtle.exportKey('pkcs8', keys.accountSigningKey));
  const data = new TextEncoder().encode('device verification test');
  const publicKey = await crypto.subtle.importKey(
    'spki', Buffer.from(vault.publicKeys.deviceSigningPublicKey, 'base64url'),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
  );
  const algorithm = { name: 'ECDSA', hash: 'SHA-256' };
  const signature = await crypto.subtle.sign(algorithm, keys.deviceSigningKey, data);
  assert.equal(await crypto.subtle.verify(algorithm, publicKey, signature, data), true);
});

test('rejects the wrong passphrase, tampered ciphertext and swapped key purposes', async () => {
  assert.throws(() => validateDevicePassphrase('too short'), DeviceKeyError);
  await assert.rejects(unlockDeviceVault(vault, 'wrong passphrase for this test'), { message: 'unlock' });

  const damaged = structuredClone(vault);
  new Uint8Array(damaged.accountSigningKey.ciphertext)[0] ^= 1;
  await assert.rejects(unlockDeviceVault(damaged, passphrase), { message: 'unlock' });

  const swapped = { ...vault, deviceSigningKey: vault.agreementKey };
  await assert.rejects(unlockDeviceVault(swapped, passphrase), { message: 'unlock' });
});

function fixture(initial?: DeviceVault) {
  let saved = initial;
  let keys: DevicePublicKeys | null = null;
  let online = true;
  let publications = 0;
  const store: DeviceVaultStore = {
    async read() { return saved; },
    async add(next) {
      if (saved) throw new Error('Vault already exists');
      saved = next;
    },
    async markRegistered(_uid, id) {
      if (!saved || saved.publicKeys.deviceId !== id) throw new Error('Device vault unavailable');
      saved = { ...saved, registered: true };
    },
  };
  const directory: DeviceDirectory = {
    async read() {
      if (!online) throw new Error('Offline');
      return keys;
    },
    async registerFirst(next) {
      assert.equal(next, saved?.publicKeys);
      publications++;
      if (keys) throw new Error('Already registered');
      keys = next;
      throw new Error('Simulated lost registration response');
    },
  };
  return {
    store, directory, publications: () => publications,
    goOffline: () => { online = false; },
    setDirectory: (value: DevicePublicKeys | null) => { keys = value; },
  };
}

test('an offline directory cannot cause first-device creation', async () => {
  const f = fixture();
  f.goOffline();
  await assert.rejects(createDeviceEnrollment(vault.uid, f.store, f.directory).register(passphrase), /Offline/);
  assert.equal(await f.store.read(vault.uid), undefined);
  assert.equal(f.publications(), 0);
});

test('reconciles a lost response without republishing or regenerating a stored key', async () => {
  const f = fixture(vault);
  const enrollment = createDeviceEnrollment(vault.uid, f.store, f.directory);
  assert.deepEqual(await enrollment.inspect(), { kind: 'pending' });
  assert.equal((await enrollment.register(passphrase)).kind, 'registered');
  assert.equal((await f.store.read(vault.uid))?.registered, true);
  assert.equal((await enrollment.register(passphrase)).kind, 'registered');
  assert.equal(f.publications(), 1);
});

test('missing local keys require recovery and formerly registered keys cannot silently re-register', async () => {
  const f = fixture();
  f.setDirectory(vault.publicKeys);
  const enrollment = createDeviceEnrollment(vault.uid, f.store, f.directory);
  assert.deepEqual(await enrollment.register(passphrase), { kind: 'recovery' });
  assert.equal(await f.store.read(vault.uid), undefined);

  const registered = fixture({ ...vault, registered: true });
  assert.deepEqual(
    await createDeviceEnrollment(vault.uid, registered.store, registered.directory).register(passphrase),
    { kind: 'conflict' },
  );
  assert.equal(registered.publications(), 0);
});

test('browser-managed enrollment resumes the same sealed vault after publication was interrupted', async () => {
  const f = fixture();
  const namespace = 'managed-enrollment';
  let interrupted = true;
  const directory = { ...f.directory, async registerFirst(keys: DevicePublicKeys) {
    if (interrupted) { interrupted = false; throw new Error('Connection lost before publish'); }
    assert.deepEqual(Object.keys(keys).sort(), Object.keys(vault.publicKeys).sort());
    await f.directory.registerFirst(keys);
  } };
  const enrollment = createDeviceEnrollment(vault.uid, f.store, directory, namespace);
  assert.deepEqual(await enrollment.registerGenerated(), { kind: 'pending', browserManaged: true });
  const pending = (await f.store.read(vault.uid))!;
  assert.equal(pending.registered, false);
  assert.equal(pending.localUnlock?.key.extractable, false);
  const decoded = await openGeneratedDeviceSecret(namespace, pending);
  assert.match(decoded, /^[A-Za-z0-9_-]{43}$/);
  await assert.rejects(openGeneratedDeviceSecret('other-project', pending));
  await assert.rejects(openGeneratedDeviceSecret(namespace, { ...pending, uid: 'other-account' }));
  assert.deepEqual(await enrollment.register(passphrase), { kind: 'pending', browserManaged: true });
  const registered = await createDeviceEnrollment(vault.uid, f.store, directory, namespace).registerGenerated();
  assert.equal(registered.kind, 'registered');
  if (registered.kind !== 'registered') return;
  assert.equal(registered.deviceId, pending.publicKeys.deviceId);
  assert.equal(f.publications(), 1);
  assert.equal((await enrollment.registerGenerated()).kind, 'registered');
  assert.equal(f.publications(), 1);
});

test('unsupported protected storage cannot publish a generated vault and permits manual setup', async () => {
  const f = fixture();
  const store = { ...f.store, async add(next: DeviceVault) {
    if (next.localUnlock) throw new DOMException('Key cannot be stored', 'DataCloneError');
    await f.store.add(next);
  } };
  const enrollment = createDeviceEnrollment(vault.uid, store, f.directory, 'managed-enrollment');
  await assert.rejects(enrollment.registerGenerated(), { name: 'DataCloneError' });
  assert.equal(await store.read(vault.uid), undefined);
  assert.equal(f.publications(), 0);
  assert.equal((await enrollment.register(passphrase)).kind, 'registered');
});

test('browser-managed setup does not replace an account whose local vault was lost', async () => {
  const f = fixture();
  f.setDirectory(vault.publicKeys);
  const enrollment = createDeviceEnrollment(vault.uid, f.store, f.directory, 'managed-enrollment');
  assert.deepEqual(await enrollment.registerGenerated(), { kind: 'recovery' });
  assert.equal(await f.store.read(vault.uid), undefined);
  assert.equal(f.publications(), 0);
});
