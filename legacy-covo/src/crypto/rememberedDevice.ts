import { openDB } from 'idb';
import { openBrowserSecret, sealBrowserSecret, type SealedBrowserSecret } from './browserSecret';

export function rememberedDeviceStore(namespace: string, uid: string, deviceId: string) {
  const context = ['Covo trusted browser v1', namespace, uid, deviceId];
  const id = JSON.stringify([uid, deviceId]);
  const open = () => openDB('covo-trusted-device-' + namespace, 1, {
    upgrade(database) { database.createObjectStore('unlocks'); },
  });
  return {
    async read() {
      const database = await open();
      try {
        const saved = await database.get('unlocks', id) as SealedBrowserSecret | undefined;
        return saved ? await openBrowserSecret(saved, context) : undefined;
      } finally { database.close(); }
    },
    async save(secret: string) {
      const sealed = await sealBrowserSecret(secret, context);
      const database = await open();
      try {
        await database.put('unlocks', sealed, id);
        const saved = await database.get('unlocks', id) as SealedBrowserSecret;
        if (await openBrowserSecret(saved, context) !== secret) throw new Error('Trusted browser round trip failed');
      } finally { database.close(); }
    },
    async remove() {
      const database = await open();
      try { await database.delete('unlocks', id); }
      finally { database.close(); }
    },
  };
}
