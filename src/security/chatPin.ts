import { openDB, type DBSchema } from 'idb';
import { firebaseConfig } from '../firebase';
import { finishChatUnlock, readChatLock } from './chatLock';

interface PinRecord {
  key: CryptoKey;
  signature: ArrayBuffer;
  failures: number;
}

interface PinDatabase extends DBSchema {
  pins: { key: string; value: PinRecord };
}

const namespace = JSON.stringify([firebaseConfig.projectId, firebaseConfig.firestoreDatabaseId ?? '(default)']);
const maxFailures = 5;
const encoder = new TextEncoder();
export const isChatPin = (value: string) => /^(?:[0-9]{4}|[0-9]{6})$/.test(value);

export function chatPinStore(uid: string) {
  const open = () => openDB<PinDatabase>('covo-chat-pin:' + namespace, 1, {
    upgrade(database) { database.createObjectStore('pins'); },
  });
  const exclusive = <T,>(operation: () => Promise<T>) => navigator.locks.request('covo-chat-pin:' + namespace + ':' + uid, operation);
  const bytes = (pin: string) => encoder.encode(JSON.stringify(['Covo chat PIN v1', namespace, uid, pin]));
  async function verify(record: PinRecord, pin: string) {
    const input = bytes(pin);
    try { return await crypto.subtle.verify('HMAC', record.key, record.signature, input); }
    finally { input.fill(0); }
  }

  return {
    async status() {
      const db = await open();
      try {
        const record = await db.get('pins', uid);
        return !record ? 'unset' : record.failures >= maxFailures ? 'blocked' : 'ready';
      } finally { db.close(); }
    },
    configure(pin: string | null, allowed: () => boolean) {
      return exclusive(async () => {
        if (!allowed() || readChatLock(uid)) throw new Error('PIN settings are locked');
        if (pin !== null && !isChatPin(pin)) throw new Error('Invalid PIN');
        const db = await open();
        try {
          if (pin === null) {
            await db.delete('pins', uid);
            return;
          }
          const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
          const input = bytes(pin);
          const signature = await crypto.subtle.sign('HMAC', key, input).finally(() => input.fill(0));
          // Verify a clone before it replaces an earlier PIN.
          const record = structuredClone({ key, signature, failures: 0 });
          if (!await verify(record, pin) || !allowed() || readChatLock(uid)) throw new Error('Cannot save PIN');
          await db.put('pins', record, uid);
        } finally { db.close(); }
      });
    },
    unlock(pin: string, marker: string, allowed: () => boolean) {
      return exclusive(async () => {
        if (!isChatPin(pin) || !allowed() || readChatLock(uid) !== marker) return 'unavailable';
        const db = await open();
        try {
          const record = await db.get('pins', uid);
          if (!record) return 'unavailable';
          if (record.failures >= maxFailures) return 'blocked';
          const matches = await verify(record, pin);
          if (!allowed() || readChatLock(uid) !== marker) return 'unavailable';
          if (!matches) {
            record.failures++;
            await db.put('pins', record, uid);
            return record.failures >= maxFailures ? 'blocked' : 'incorrect';
          }
          if (record.failures) await db.put('pins', { ...record, failures: 0 }, uid);
          await finishChatUnlock(uid, marker, allowed);
          return 'opened';
        } finally { db.close(); }
      });
    },
    resetFailures(marker: string, allowed: () => boolean) {
      return exclusive(async () => {
        if (!allowed() || readChatLock(uid) !== marker) return;
        const db = await open();
        try {
          const record = await db.get('pins', uid);
          if (record?.failures && allowed() && readChatLock(uid) === marker) {
            await db.put('pins', { ...record, failures: 0 }, uid);
          }
        } finally { db.close(); }
      });
    },
  };
}
