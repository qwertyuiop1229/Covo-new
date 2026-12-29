import { initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, initializeFirestore } from 'firebase/firestore';
import { connectFirestoreEmulator as connectLiteEmulator, getFirestore as getLiteFirestore } from 'firebase/firestore/lite';
import { createFirestoreDeviceDirectory } from '../../../../src/services/firestoreDeviceDirectory';
import { createDeviceEnrollment } from '../../../../src/crypto/deviceEnrollment';
import { openDeviceVaultStore } from '../../../../src/crypto/deviceStore';
import { openGeneratedDeviceSecret } from '../../../../src/crypto/generatedDeviceVault';
import { exportAccountMaterial, unlockDeviceVault } from '../../../../src/crypto/deviceKeys';
import { approvePairing, finishPairing, newPairRequest, pairingCode, type PairRequest, type PairApproval } from '../../../../src/crypto/deviceLifecycle';
import { stageDeviceVault } from '../../../../src/crypto/stageDeviceVault';

const port = Number(new URLSearchParams(location.search).get('racePort'));
if (location.hostname !== '127.0.0.1' || !port) throw new Error('Emulator only');
const uid = 'race-account';
const namespace = 'race-emulator';
const store = openDeviceVaultStore(namespace);
const app = initializeApp({projectId:'demo-covo-race'}, 'race');
const db = initializeFirestore(app, { experimentalForceLongPolling: true });
const lite = getLiteFirestore(app);
const options = { mockUserToken: { sub: uid, email_verified: true } };
connectFirestoreEmulator(db, '127.0.0.1', port, options);
connectLiteEmulator(lite, '127.0.0.1', port, options);
const directory = createFirestoreDeviceDirectory(db, uid, () => true, lite);
let pending: Awaited<ReturnType<typeof newPairRequest>>;
const counts = { reads: 0, attempts: 0, committed: 0 };
export const race = {
  async enroll() {
    const enrollment = createDeviceEnrollment(uid, store, {
      read() { counts.reads++; return directory.read(); },
      async registerFirst(keys) {
        counts.attempts++;
        await (window as unknown as { barrier(): Promise<void> }).barrier();
        await directory.registerFirst(keys);
        counts.committed++;
      },
    }, namespace);
    const {kind} = await enrollment.registerGenerated();
    const local = (await store.read(uid))!;
    return {kind, counts, registered:local.registered, id:local.publicKeys.deviceId};
  },
  async protectedWinner() {
    const saved = (await store.read(uid))!;
    const rejected = await store.replacePendingFirst!(saved, {
      ...saved, registered: false, publicKeys: {...saved.publicKeys, accountSigningPublicKey: 'wrong'},
    }).then(() => false, () => true);
    const current = (await store.read(uid))!;
    return rejected && current.registered && current.publicKeys.deviceId === saved.publicKeys.deviceId;
  },
  async request() {
    pending = await newPairRequest(uid);
    return { request: pending.request, code: await pairingCode(pending.request) };
  },
  async approve({request, code}: {request: PairRequest; code: string}) {
    const local = (await store.read(uid))!;
    const secret = await openGeneratedDeviceSecret(namespace, local);
    const keys = await unlockDeviceVault(local, secret);
    return approvePairing(request, uid, local.publicKeys.deviceId, 1, keys.deviceSigningKey,
      await exportAccountMaterial(local, secret), code);
  },
  async pair(approval: PairApproval) {
    const first = (await directory.read())!;
    const material = await finishPairing(pending, approval, {
      revision:1, activeDeviceId:first.deviceId, activeEpoch:0, accountPublicKey:first.accountSigningPublicKey,
      devices:{[first.deviceId]:{keys:first,revoked:false}}, backup:null,
    });
    const old = (await store.read(uid))!;
    const stage = () => stageDeviceVault(namespace, uid, store, material, undefined, id => id === first.deviceId);
    const {vault} = await stage();
    const retry = await stage();
    const stale = await store.replacePendingFirst!(old, vault).then(() => false, () => true);
    return {first:first.deviceId, id:vault.publicKeys.deviceId, stale, same:retry.vault.publicKeys.deviceId === vault.publicKeys.deviceId,
      matches:vault.publicKeys.accountSigningPublicKey === first.accountSigningPublicKey, registered:vault.registered};
  },
};
