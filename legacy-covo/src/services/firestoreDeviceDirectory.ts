import { doc, getDocFromServer, runTransaction, serverTimestamp, Timestamp, type Firestore } from 'firebase/firestore';
import { DEVICE_KEY_VERSION, isDeviceId, verifyDevicePublicKeys, type DevicePublicKeys } from '../crypto/deviceKeys';
import { doc as liteDoc, getDoc as getLiteDoc, Timestamp as LiteTimestamp, type Firestore as LiteFirestore } from 'firebase/firestore/lite';
import { withRequestDeadline } from './requestDeadline';
import type { DeviceDirectory } from '../crypto/deviceEnrollment';

export function createFirestoreDeviceDirectory(db: Firestore, uid: string, isCurrentUser: () => boolean, singleReads?: LiteFirestore): DeviceDirectory {
  const identity = doc(db, 'cryptoIdentities', uid);

  function requireCurrentUser() {
    if (!isCurrentUser()) throw new Error('Verified identity required');
  }

  async function readServer(path: string) {
    requireCurrentUser();
    const data = await withRequestDeadline(new AbortController().signal, async () => {
      if (singleReads) return (await getLiteDoc(liteDoc(singleReads, path))).data();
      const snapshot = await getDocFromServer(doc(db, path));
      if (snapshot.metadata.hasPendingWrites) throw new Error('Device directory unavailable');
      return snapshot.data();
    });
    requireCurrentUser();
    return data;
  }

  const isTimestamp = (value: unknown): value is Timestamp | LiteTimestamp =>
    value instanceof Timestamp || value instanceof LiteTimestamp;

  return {
    async read() {
      const account = await readServer(identity.path);
      if (!account) return null;
      const { version, firstDeviceId, accountSigningPublicKey, createdAt } = account;
      if (version !== DEVICE_KEY_VERSION || account.uid !== uid
        || !isDeviceId(firstDeviceId) || typeof accountSigningPublicKey !== 'string' || !isTimestamp(createdAt)) {
        throw new Error('Invalid device identity');
      }

      const data = await readServer(doc(identity, 'devices', firstDeviceId).path);
      if (!data || data.uid !== uid || data.deviceId !== firstDeviceId || data.version !== version
        || !isTimestamp(data.createdAt) || data.createdAt.seconds !== createdAt.seconds || data.createdAt.nanoseconds !== createdAt.nanoseconds
        || typeof data.deviceSigningPublicKey !== 'string' || typeof data.agreementPublicKey !== 'string'
        || typeof data.accountSignature !== 'string' || typeof data.deviceSignature !== 'string') {
        throw new Error('Invalid device identity');
      }
      requireCurrentUser();
      return {
        version, uid, deviceId: firstDeviceId, accountSigningPublicKey,
        deviceSigningPublicKey: data.deviceSigningPublicKey,
        agreementPublicKey: data.agreementPublicKey,
        accountSignature: data.accountSignature,
        deviceSignature: data.deviceSignature,
      };
    },

    async registerFirst(keys) {
      requireCurrentUser();
      const {
        version, uid: keyUid, deviceId, accountSigningPublicKey,
        deviceSigningPublicKey, agreementPublicKey, accountSignature, deviceSignature,
      } = keys;
      if (keyUid !== uid || !await verifyDevicePublicKeys(keys)) throw new Error('Invalid device identity');

      await runTransaction(db, async (transaction) => {
        requireCurrentUser();
        const current = await transaction.get(identity);
        requireCurrentUser();
        if (current.exists()) throw new Error('Device registration already exists');
        transaction.set(identity, {
          version, uid, firstDeviceId: deviceId, accountSigningPublicKey, createdAt: serverTimestamp(),
        });
        transaction.set(doc(identity, 'devices', deviceId), {
          version, uid, deviceId, deviceSigningPublicKey, agreementPublicKey,
          accountSignature, deviceSignature, createdAt: serverTimestamp(),
        });
      });
    },
  };
}
