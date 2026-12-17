import { doc, getDocFromServer, runTransaction, serverTimestamp, Timestamp, type Firestore } from 'firebase/firestore';
import { DEVICE_KEY_VERSION, isDeviceId, verifyDevicePublicKeys, type DevicePublicKeys } from '../crypto/deviceKeys';
import type { DeviceDirectory } from '../crypto/deviceEnrollment';

export function createFirestoreDeviceDirectory(db: Firestore, uid: string, isCurrentUser: () => boolean): DeviceDirectory {
  const identity = doc(db, 'cryptoIdentities', uid);

  function requireCurrentUser() {
    if (!isCurrentUser()) throw new Error('Verified identity required');
  }

  return {
    async read() {
      requireCurrentUser();
      const account = await getDocFromServer(identity);
      if (account.metadata.hasPendingWrites) throw new Error('Device directory unavailable');
      if (!account.exists()) return null;
      const { version, firstDeviceId, accountSigningPublicKey, createdAt } = account.data();
      if (version !== DEVICE_KEY_VERSION || account.data().uid !== uid
        || !isDeviceId(firstDeviceId) || typeof accountSigningPublicKey !== 'string' || !(createdAt instanceof Timestamp)) {
        throw new Error('Invalid device identity');
      }

      requireCurrentUser();
      const device = await getDocFromServer(doc(identity, 'devices', firstDeviceId));
      if (device.metadata.hasPendingWrites) throw new Error('Device directory unavailable');
      const data = device.data();
      if (!data || data.uid !== uid || data.deviceId !== firstDeviceId || data.version !== version
        || !(data.createdAt instanceof Timestamp) || !data.createdAt.isEqual(createdAt)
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
