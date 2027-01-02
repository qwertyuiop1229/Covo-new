import { openDB, type DBSchema } from 'idb';
import { firebaseConfig } from '../firebase';
import { finishChatUnlock, lockChat, readChatLock } from './chatLock';

interface PinRecord {
  key: CryptoKey;
  signature: ArrayBuffer;
  failures: number;
  retryAt?: number;
  salt?: Uint8Array<ArrayBuffer>;
}

interface PinDatabase extends DBSchema {
  pins: { key: string; value: PinRecord };
}

const namespace = JSON.stringify([firebaseConfig.projectId, firebaseConfig.firestoreDatabaseId ?? '(default)']);
const maxFailures = 5;
const encoder = new TextEncoder();
export const isChatPin = (value: string) => /^[0-9]{4,8}$/.test(value);

export function chatPinStore(uid: string) {
  const open = () => openDB<PinDatabase>('covo-chat-pin:' + namespace, 1, {
    upgrade(database) { database.createObjectStore('pins'); },
  });
  const exclusive = <T,>(operation: () => Promise<T>) => navigator.locks.request('covo-chat-pin:' + namespace + ':' + uid, operation);
  const bytes = (pin: string) => encoder.encode(JSON.stringify(['Covo chat PIN v1', namespace, uid, pin]));
  // Older records have no salt. Keep them readable until the owner changes the PIN.
  async function proof(pin: string, salt?: Uint8Array<ArrayBuffer>) {
    const raw = bytes(pin);
    if (!salt) return raw;
    try {
      const key = await crypto.subtle.importKey('raw', raw, 'PBKDF2', false, ['deriveBits']);
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt }, key, 256));
    } finally { raw.fill(0); }
  }

  async function verify(record: PinRecord, pin: string) {
    const input = await proof(pin, record.salt);
    try { return await crypto.subtle.verify('HMAC', record.key, record.signature, input); }
    finally { input.fill(0); }
  }

  async function check(db: Awaited<ReturnType<typeof open>>, record: PinRecord, pin: string) {
    if (record.retryAt && record.retryAt > Date.now()) return record.retryAt;
    if (!isChatPin(pin) || !await verify(record, pin)) {
      record.failures++;
      if (record.failures >= maxFailures) {
        record.retryAt = Date.now() + Math.min(3600000, 30000 * 2 ** (record.failures - maxFailures));
      }
      await db.put('pins', record, uid);
      return record.retryAt || -1;
    }
    return 0;
  }

  async function configured() {
    const db = await open();
    try { return !!await db.get('pins', uid); }
    finally { db.close(); }
  }

  return {
    configured,
    lock(allowed: () => boolean) {
      return exclusive(async () => {
        if (allowed() && await configured()) await lockChat(uid, allowed);
      });
    },
    configure(pin: string | null, current: string, allowed: () => boolean) {
      return exclusive(async () => {
        const valid = () => allowed() && !readChatLock(uid);
        if (!valid() || (pin !== null && !isChatPin(pin))) throw new Error('Invalid PIN settings');
        const db = await open();
        try {
          const previous = await db.get('pins', uid);
          if (previous) {
            const failure = await check(db, previous, current);
            if (failure) return failure;
          } else if (current || !pin) throw new Error('PIN changed');
          if (!valid()) throw new Error('PIN settings locked');
          if (pin === null) {
            await db.delete('pins', uid);
            return 0;
          }
          const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const input = await proof(pin, salt);
          const signature = await crypto.subtle.sign('HMAC', key, input).finally(() => input.fill(0));
          const record = structuredClone({ key, signature, salt, failures: 0 });
          if (!await verify(record, pin) || !valid()) throw new Error('Cannot save PIN');
          await db.put('pins', record, uid);
          return 0;
        } finally { db.close(); }
      });
    },
    unlock(pin: string, marker: string, allowed: () => boolean) {
      return exclusive(async () => {
        const db = await open();
        try {
          const record = await db.get('pins', uid);
          if (!record || !allowed() || readChatLock(uid) !== marker) throw new Error('Lock changed');
          const failure = await check(db, record, pin);
          if (failure) return failure;
          if (record.failures) await db.put('pins', { ...record, failures: 0, retryAt: 0 }, uid);
          await finishChatUnlock(uid, marker, allowed);
          return 0;
        } finally { db.close(); }
      });
    },
    async finishLegacy(marker: string, allowed: () => boolean) {
      return exclusive(async () => {
        if (marker.startsWith('pin:') || await configured()) throw new Error('PIN required');
        await finishChatUnlock(uid, marker, allowed);
      });
    },
  };
}
