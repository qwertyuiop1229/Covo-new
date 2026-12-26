import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import { createDeviceVault, exportAccountMaterial, unlockDeviceVault, type AccountMaterial, type DeviceVault } from './deviceKeys';
import { approvePairing, createRecoveryBackup, finishPairing, newPairRequest, openRecoveryBackup, pairingCode,
  signAction, verifyAction, type DeviceLifecycle } from './deviceLifecycle';

const devicePass = 'olive drift cedar pepper violet';
const recoveryPass = 'spare library mother meadow pocket';
const uid = 'recovery-test';
let vault: DeviceVault;
let material: AccountMaterial;

before(async () => {
  vault = await createDeviceVault(uid, devicePass);
  material = await exportAccountMaterial(vault, devicePass);
});

test('a code or a separate recovery passphrase restores the same account with fresh device keys', async () => {
  const { backup, recoveryCode } = await createRecoveryBackup(uid, material, recoveryPass);
  assert.match(recoveryCode, /^COVO1\.[A-Za-z0-9_-]{43}$/);
  for (const secret of [recoveryCode, recoveryPass, material.root, material.signingKey]) {
    assert.equal(JSON.stringify(backup).includes(secret), false);
  }
  const [fromCode, fromPassphrase] = await Promise.all([
    openRecoveryBackup(uid, material.publicKey, backup, 'code', recoveryCode),
    openRecoveryBackup(uid, material.publicKey, backup, 'passphrase', recoveryPass),
  ]);
  assert.deepEqual(fromCode.material, material);
  assert.deepEqual(fromPassphrase.material, material);
  assert.equal(fromCode.proof.extractable, false);
  const restored = await createDeviceVault(uid, 'new browser protects keys at rest', fromPassphrase.material);
  assert.equal(restored.publicKeys.accountSigningPublicKey, vault.publicKeys.accountSigningPublicKey);
  assert.notEqual(restored.publicKeys.deviceSigningPublicKey, vault.publicKeys.deviceSigningPublicKey);
  assert.notEqual(restored.publicKeys.deviceId, vault.publicKeys.deviceId);
});

test('backup decryption rejects wrong secrets, another UID and tampered data', async () => {
  const { backup, recoveryCode } = await createRecoveryBackup(uid, material, recoveryPass);
  const { recoveryCode: anotherCode } = await createRecoveryBackup(uid, material, recoveryPass);
  await assert.rejects(openRecoveryBackup(uid, material.publicKey, backup, 'code', anotherCode));
  await assert.rejects(openRecoveryBackup(uid, material.publicKey, backup, 'passphrase', devicePass));
  await assert.rejects(openRecoveryBackup('another-user', material.publicKey, backup, 'code', recoveryCode));
  const tampered = structuredClone(backup);
  tampered.code.ciphertext = (backup.code.ciphertext[0] === 'A' ? 'B' : 'A') + backup.code.ciphertext.slice(1);
  await assert.rejects(openRecoveryBackup(uid, material.publicKey, tampered, 'code', recoveryCode));
});

test('QR pairing transfers the root only to the intended device with explicit confirmation', async () => {
  const pending = await newPairRequest(uid);
  const different = await newPairRequest(uid);
  const key = (await unlockDeviceVault(vault, devicePass)).deviceSigningKey;
  const id = vault.publicKeys.deviceId;
  const lifecycle: DeviceLifecycle = {
    revision: 4, activeEpoch: 0, activeDeviceId: id, accountPublicKey: material.publicKey,
    devices: { [id]: { keys: vault.publicKeys, revoked: false } }, backup: null,
  };
  await assert.rejects(approvePairing(pending.request, uid, id, 4, key, material, 'BADCODE'));
  const approval = await approvePairing(pending.request, uid, id, 4, key, material, await pairingCode(pending.request));
  assert.equal(JSON.stringify(approval).includes(material.signingKey), false);
  assert.deepEqual(await finishPairing(pending, approval, lifecycle), material);
  await assert.rejects(finishPairing(different, approval, lifecycle));
  await assert.rejects(finishPairing(pending, approval, { ...lifecycle, revision: 5 }));
  await assert.rejects(finishPairing(pending, approval, { ...lifecycle, devices: { [id]: { keys: vault.publicKeys, revoked: true } } }));
  const proof = await signAction(uid, id, 4, 'session', null, key, Date.now() - 1);
  assert.equal(await verifyAction(proof, vault.publicKeys.deviceSigningPublicKey), false);
});
