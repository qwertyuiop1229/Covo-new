import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { encode } from '../../../../src/crypto/deviceKeys';
import { signAction, verifyAction, type SignedAction } from '../../../../src/crypto/deviceLifecycle';

type Proposal = {
  thread: string;
  cutoff: number;
  snapshot: string;
  count: number;
  digest: string;
};

// Synthetic server state for the local comparison. The live inbox has no retention snapshot revision.
type Device = { uid: string; deviceId: string; revision: number; publicKey: string };
const operation = 'retention-preview';
const now = Date.parse('2026-12-14T00:00:00+09:00');

function propose(snapshot: string, ids: readonly string[]): Proposal {
  return {
    thread: 'RetentionAlice__RetentionBob',
    cutoff: now - 7 * 86_400_000,
    snapshot,
    count: ids.length,
    digest: createHash('sha256').update(JSON.stringify([...ids].sort())).digest('base64url'),
  };
}

async function verifyPreview(proposal: Proposal, devices: readonly Device[], proofs: readonly SignedAction[], time = now) {
  if (!Number.isSafeInteger(proposal.count) || proposal.count <= 0 || devices.length === 0
    || proofs.length !== devices.length
    || new Set(devices.map(({ uid, deviceId }) => JSON.stringify([uid, deviceId]))).size !== devices.length) return false;
  for (const device of devices) {
    const proof = proofs.find(({ uid, deviceId }) => uid === device.uid && deviceId === device.deviceId);
    if (!proof || proof.revision !== device.revision || proof.operation !== operation
      || JSON.stringify(proof.payload) !== JSON.stringify(proposal)
      || !await verifyAction(proof, device.publicKey, time)) return false;
  }
  return true;
}

test('local retention evidence binds proposals to active devices and estimates request bodies', async (t) => {
  async function register(uid: string, deviceId: string, revision: number) {
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const publicKey = encode(await crypto.subtle.exportKey('spki', keys.publicKey));
    return {
      device: { uid, deviceId, revision, publicKey },
      async review(proposal: Proposal, completeLocalState: boolean) {
        if (!completeLocalState || !proposal.count) return undefined;
        return signAction(uid, deviceId, revision, operation, proposal, keys.privateKey, now + 120_000);
      },
    };
  }
  const alice = await register('RetentionAlice', 'A'.repeat(22), 3);
  const bob = await register('RetentionBob', 'B'.repeat(22), 4);
  const devices = [alice.device, bob.device];
  const ids = Array.from({ length: 134 }, (_, i) => 'aa000000-0000-4000-8000-' + String(i).padStart(12, '0'));
  const proposal = propose('snapshot-41', ids);
  assert.deepEqual(propose('snapshot-41', [...ids].reverse()), proposal);
  const [aliceProof, bobProof] = await Promise.all([alice.review(proposal, true), bob.review(proposal, true)]);
  assert.ok(aliceProof && bobProof);
  const proofs = [aliceProof, bobProof];
  assert.equal(await verifyPreview(proposal, devices, proofs), true);
  assert.equal(await verifyPreview(proposal, [], []), false);
  assert.equal(await verifyPreview(proposal, [alice.device, alice.device], proofs), false);
  assert.equal(await verifyPreview(proposal, devices, [aliceProof]), false);
  assert.equal(await verifyPreview(proposal, devices, [aliceProof, aliceProof]), false);
  assert.equal(await verifyPreview(proposal, devices, [aliceProof, { ...bobProof, signature: aliceProof.signature }]), false);
  assert.equal(await verifyPreview(proposal, devices, proofs, now + 120_000), false);
  assert.equal(await verifyPreview(proposal, devices, [aliceProof, { ...bobProof, revision: bobProof.revision + 1 }]), false);
  assert.equal(await verifyPreview(proposal, devices, proofs.map((proof) =>
    ({ ...proof, payload: { ...proposal, cutoff: now } }))), false);

  // A concurrent pin changes the checked snapshot and the approved ID set.
  assert.equal(await verifyPreview(propose('snapshot-42', ids.slice(1)), devices, proofs), false);
  // Test each binding independently, including unchanged IDs on a newer snapshot.
  assert.equal(await verifyPreview(propose('snapshot-42', ids), devices, proofs), false);
  assert.equal(await verifyPreview(propose('snapshot-41', ids.slice(1)), devices, proofs), false);

  const replacement = await register(bob.device.uid, 'C'.repeat(22), bob.device.revision + 1);
  assert.equal(await verifyPreview(proposal, [alice.device, replacement.device], proofs), false);
  assert.equal(await replacement.review(proposal, false), undefined);
  assert.equal(await bob.review(proposal, false), undefined);
  // An already uploaded approval survives silent local data loss while its expiry and server roster still match.
  assert.equal(await verifyPreview(proposal, devices, proofs, now + 1), true);

  const bytes = (body: unknown) => Buffer.byteLength(JSON.stringify(body));
  const third = await register(bob.device.uid, 'D'.repeat(22), bob.device.revision);
  const threeDevices = [...devices, third.device];
  const thirdProof = await third.review(proposal, true);
  assert.ok(thirdProof);
  assert.equal(await verifyPreview(proposal, threeDevices, proofs), false);
  assert.equal(await verifyPreview(proposal, threeDevices, [...proofs, thirdProof]), true);
  assert.equal(await third.review(proposal, false), undefined);

  // Application bodies for a hypothetical on-demand check, with a roster available to the coordinator.
  // A device marked unavailable locally can avoid starting the workflow entirely.
  const preflight = { thread: proposal.thread };
  const response = { snapshot: proposal.snapshot, devices: threeDevices.map(({ uid, deviceId, revision }) =>
    ({ uid, deviceId, revision })) };
  t.diagnostic(JSON.stringify({
    participants: 3, candidateCount: ids.length, applicationRequests: 1 + threeDevices.length,
    preflightRequestBytes: bytes(preflight), preflightResponseBytes: bytes(response),
    proofUploadBytes: bytes({ proof: aliceProof }) + bytes({ proof: bobProof }) + bytes({ proof: thirdProof, ids }),
  }));
  for (const count of [25, ids.length]) {
    const candidates = ids.slice(0, count);
    const sample = propose('snapshot-41', candidates);
    const signed = await Promise.all([alice.review(sample, true), bob.review(sample, true)]);
    const [first, second] = signed;
    assert.ok(first && second);
    t.diagnostic(JSON.stringify({
      candidates: count,
      // Each participant submits once. With digests the final submission includes the one ID list.
      twoListsBytes: bytes({ proof: first, ids: candidates }) + bytes({ proof: second, ids: candidates }),
      digestAndOneListBytes: bytes({ proof: first }) + bytes({ proof: second, ids: candidates }),
      digestOnlyBytes: bytes({ proof: first }) + bytes({ proof: second }),
    }));
  }
});
