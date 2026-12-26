import { openDB } from 'idb';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { validateDevicePassphrase } from './deviceKeys';
import { recordDiagnostic } from '../security/diagnostics';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
interface Sealed { salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer }
type DerivedKey = { salt: Uint8Array<ArrayBuffer>; key: CryptoKey };
type WarmKey = DerivedKey & { verifier: string; until: number };
type WarmSession = { entries: Map<string, WarmKey>; verifierKey: Promise<CryptoKey> };
let warmKeys = new WeakMap<CryptoKey, WarmSession>();

export function clearEncryptedStoreKeys() { warmKeys = new WeakMap(); }

export async function openEncryptedStore<T>(purpose: string, namespace: string, uid: string, passphrase: string, sessionKey?: CryptoKey) {
  if (!navigator.locks) throw new Error('Secure tab locking unavailable');
  let password: Uint8Array<ArrayBuffer> | undefined = encoder.encode(validateDevicePassphrase(passphrase));
  const clearPassword = () => { password?.fill(0); password = undefined; };
  let db: Awaited<ReturnType<typeof openDB>>;
  try {
    db = await openDB('covo-' + purpose.toLowerCase() + '-' + namespace, 1, { upgrade(database) { database.createObjectStore('accounts'); } });
  } catch (error) {
    recordDiagnostic('storage', 'open-failed');
    clearPassword();
    throw error;
  }
  const lock = 'covo-' + purpose.toLowerCase() + ':' + namespace + ':' + uid;
  const aad = encoder.encode(JSON.stringify(['Covo ' + purpose + ' store v1', namespace, uid]));
  let derived: DerivedKey | undefined;
  const sameSalt = (entry: DerivedKey | undefined, salt: Uint8Array) =>
    entry?.salt.length === salt.length && salt.every((byte, index) => byte === entry.salt[index]);
  let closed = false;
  return {
    close() { closed = true; clearPassword(); derived = undefined; db.close(); },
    async update<R>(change: (state: T | undefined) => Promise<{ state: T; result: R }>, skipMissing?:()=>R): Promise<R> {
      return navigator.locks.request(lock, async () => {
        if (closed) throw new Error('Encrypted store is closed');
        const stored = await db.get('accounts', uid).catch((error) => {
          recordDiagnostic('storage', 'read-failed');
          throw error;
        }) as Sealed | undefined;
        if (closed) throw new Error('Encrypted store is closed');
        if(!stored && skipMissing) return skipMissing();
        let available: Map<string, WarmKey> | undefined;
        let verifier: string | undefined;
        if (!derived && sessionKey && password) {
          const owner = warmKeys;
          let session = owner.get(sessionKey);
          if (!session) {
            session = { entries: new Map(), verifierKey: crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
            owner.set(sessionKey, session);
          }
          const proof = await crypto.subtle.sign('HMAC', await session.verifierKey, password);
          if (closed) throw new Error('Encrypted store is closed');
          verifier = Array.from(new Uint8Array(proof)).join('.');
          if (owner === warmKeys) {
            available = session.entries;
            const warm = available.get(lock);
            if (stored && warm && warm.until > Date.now() && warm.verifier === verifier && sameSalt(warm, stored.salt)) derived = warm;
          }
        }
        if (!derived || (stored && !sameSalt(derived, stored.salt))) {
          if (!password) throw new Error('Encrypted store changed');
          // Pick the salt under the same lock that publishes the new encrypted record.
          const salt = stored?.salt ?? crypto.getRandomValues(new Uint8Array(16));
          const raw = await argon2idAsync(password, salt, { m: 65536, t: 3, p: 1, dkLen: 32 });
          try {
            const key = await crypto.subtle.importKey('raw', raw as Uint8Array<ArrayBuffer>, 'AES-GCM', false, ['encrypt', 'decrypt']);
            if (closed) throw new Error('Encrypted store is closed');
            derived = { salt, key };
            if (stored) clearPassword();
          } finally { raw.fill(0); }
        }
        const { salt, key } = derived;
        const state = stored ? JSON.parse(decoder.decode(await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: stored.iv, additionalData: aad }, key, stored.ciphertext,
        ).catch((error) => {
          recordDiagnostic('crypto', 'decrypt-failed');
          throw error;
        }))) as T : undefined;
        if (closed) throw new Error('Encrypted store is closed');
        const next = await change(state);
        if (closed) throw new Error('Encrypted store is closed');
        if (next.state !== state || !stored) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const bytes = encoder.encode(JSON.stringify(next.state));
          try {
            const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, bytes).catch((error) => {
              recordDiagnostic('crypto', 'encrypt-failed');
              throw error;
            });
            if (closed) throw new Error('Encrypted store is closed');
            await db.put('accounts', { salt, iv, ciphertext }, uid).catch((error) => {
              recordDiagnostic('storage', 'write-failed');
              throw error;
            });
            clearPassword();
          } finally { bytes.fill(0); }
        }
        if (available && verifier) {
          available.delete(lock);
          while (available.size >= 8) available.delete(available.keys().next().value!);
          available.set(lock, { salt, key, verifier, until: Date.now() + 120_000 });
          clearPassword();
        }
        return next.result;
      });
    },
  };
}

