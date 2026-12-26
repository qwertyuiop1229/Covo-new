import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeviceVault, exportAccountMaterial, unlockDeviceVault } from '../src/crypto/deviceKeys';
import { approvePairing, finishPairing, newPairRequest, pairingCode, signAction, type DeviceLifecycle } from '../src/crypto/deviceLifecycle';
import { createLifecycleService, LifecycleRejected } from './lifecycle';
import type { SecurityStore, SecurityTransaction } from './store';

test('pairing relay requires the same account, a live device signature and the originating private keys', async () => {
  const uid = 'pairing-test';
  const secret = 'local fixture for pairing tests only';
  const old = await createDeviceVault(uid, secret);
  const oldKeys = await unlockDeviceVault(old, secret);
  const material = await exportAccountMaterial(old, secret);
  const state: DeviceLifecycle = {
    revision: 0, activeEpoch: 0, activeDeviceId: old.publicKeys.deviceId, accountPublicKey: material.publicKey, backup: null,
    devices: { [old.publicKeys.deviceId]: { keys: old.publicKeys, revoked: false } },
  };
  const relayPath = 'deviceLifecycle/' + uid + '/pairing/current';
  const rows = new Map<string, object>([['deviceLifecycle/' + uid, state]]);
  const db: SecurityStore = {
    async transaction(work) {
      return work({
        async read(path: string) { return structuredClone(rows.get(path)); },
        set(path: string, value: object) { rows.set(path, structuredClone(value)); },
        delete(path: string) { rows.delete(path); },
      } as unknown as SecurityTransaction);
    },
  };
  const service = createLifecycleService(db, async () => '');
  const pair = await newPairRequest(uid);
  const code = await pairingCode(pair.request);
  const call = (pairing: string, data: unknown, actor = uid) => service.pair(actor, { pairing, data });
  await call('start', pair.request);
  assert.deepEqual(await call('finish', pair.request.id), {});
  await assert.rejects(call('lookup', code, 'another-account'), LifecycleRejected);
  await assert.rejects(call('lookup', code === '000000000000' ? '111111111111' : '000000000000'), LifecycleRejected);
  await assert.rejects(call('start', (await newPairRequest(uid)).request), LifecycleRejected);
  const entry = rows.get(relayPath)!;
  rows.set(relayPath, { ...entry, expires: Date.now() - 1 });
  await assert.rejects(call('lookup', code), LifecycleRejected);
  await assert.rejects(call('finish', pair.request.id), LifecycleRejected);
  rows.set(relayPath, entry);
  const { request } = await call('lookup', code);
  assert.deepEqual(request, pair.request);
  const approval = await approvePairing(request!, uid, old.publicKeys.deviceId, 0, oldKeys.deviceSigningKey, material, code);
  const badSignature = approval.grant.signature.replace(/^./, value => value === 'A' ? 'B' : 'A');
  await assert.rejects(call('approve', { ...approval, grant: { ...approval.grant, signature: badSignature } }), LifecycleRejected);
  state.devices[old.publicKeys.deviceId].revoked = true;
  await assert.rejects(call('approve', approval), LifecycleRejected);
  state.devices[old.publicKeys.deviceId].revoked = false;
  await call('approve', approval);
  const result = await call('finish', pair.request.id);
  assert.deepEqual(result.approval, approval);
  const other = await newPairRequest(uid);
  await assert.rejects(finishPairing(other, result.approval!, result.state!));
  const restored = await finishPairing(pair, result.approval!, result.state!);
  const next = await createDeviceVault(uid, secret, restored);
  const newKeys = await unlockDeviceVault(next, secret);
  const id = next.publicKeys.deviceId;
  const claim = await signAction(uid, id, 0, 'pair-device-relay', pair.request.id, pair.claimSigner, pair.request.expires);
  const add = await signAction(uid, id, 0, 'add', { device: next.publicKeys, grant: approval.grant, claim }, newKeys.deviceSigningKey);
  const registered = await service.execute(uid, add);
  assert.equal(registered.state.activeDeviceId, old.publicKeys.deviceId);
  assert.equal(registered.state.devices[id].revoked, false);
  assert.equal(rows.has(relayPath), false);
  await assert.rejects(service.execute(uid, add), LifecycleRejected);
});
