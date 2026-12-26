import { deviceKeysEqual, type DeviceVault } from './deviceKeys';

const storeName = 'vaults';

export interface DeviceVaultStore {
  read(uid: string): Promise<DeviceVault | undefined>;
  add(vault: DeviceVault): Promise<void>;
  replacePendingFirst?(previous: DeviceVault, next: DeviceVault): Promise<void>;
  replaceRevoked?(previous: DeviceVault, next: DeviceVault): Promise<void>;
  markRegistered(uid: string, deviceId: string): Promise<void>;
  remove?(uid:string):Promise<void>;
}

export function openDeviceVaultStore(namespace: string): DeviceVaultStore {
  async function transact<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore, result: (value: T) => void) => void,
  ): Promise<T> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`covo-device-vault-${namespace}`, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'uid' });
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Device vault unavailable'));
      };
      request.onsuccess = () => {
        if (blocked) request.result.close();
        else resolve(request.result);
      };
    });

    try {
      return await new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
        let result: T;
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(transaction.error ?? new Error('Device vault transaction aborted'));
        run(transaction.objectStore(storeName), (value) => { result = value; });
      });
    } finally {
      db.close();
    }
  }

  return {
    read: (uid) => transact<DeviceVault | undefined>('readonly', (store, result) => {
      const request = store.get(uid);
      request.onsuccess = () => result(request.result);
    }),
    remove: uid => transact<void>('readwrite', store => {
      store.delete(uid);
      store.delete(IDBKeyRange.bound([uid], [uid, []]));
    }),
    add: (vault) => transact<void>('readwrite', (store) => { store.add(vault); }),
    // Only a losing automatic first registration may be replaced, after verified transfer.
    replacePendingFirst: (previous, next) => transact<void>('readwrite', store => {
      const request = store.get(previous.uid);
      request.onsuccess = () => {
        const current = request.result as DeviceVault | undefined;
        if (!current?.firstRegistrationPending || current.registered || !current.localUnlock
          || current.uid !== next.uid || next.registered || next.firstRegistrationPending
          || current.publicKeys.deviceId !== previous.publicKeys.deviceId
          || current.publicKeys.accountSigningPublicKey !== previous.publicKeys.accountSigningPublicKey
          || current.publicKeys.accountSigningPublicKey === next.publicKeys.accountSigningPublicKey) {
          store.transaction.abort();
          return;
        }
        store.put(next);
      };
    }),
    // Preserve the encrypted vault in the same transaction that installs the new vault.
    replaceRevoked: (previous, next) => transact<void>('readwrite', store => {
      const request = store.get(previous.uid);
      request.onsuccess = () => {
        const current = request.result as DeviceVault | undefined;
        if (!current?.registered || current.uid !== next.uid || next.registered || next.firstRegistrationPending
          || !deviceKeysEqual(current.publicKeys, previous.publicKeys)
          || current.publicKeys.deviceId === next.publicKeys.deviceId) {
          store.transaction.abort();
          return;
        }
        store.add({ ...current, uid: [current.uid, current.publicKeys.deviceId] });
        store.put(next);
      };
    }),
    markRegistered: (uid, deviceId) => transact<void>('readwrite', (store) => {
      const request = store.get(uid);
      request.onsuccess = () => {
        const vault = request.result as DeviceVault | undefined;
        if (vault?.publicKeys.deviceId === deviceId) {
          if (!vault.registered) {
            delete vault.firstRegistrationPending;
            store.put({ ...vault, registered: true });
          }
        } else {
          store.transaction.abort();
        }
      };
    }),
  };
}
