import { decode, encode } from '../../../src/crypto/deviceKeys';
import { attachmentIdPattern, ATTACHMENT_TAG_BYTES, DM_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_TTL_SECONDS } from '../../../src/security/attachmentLimits';
import { storageReadPermission, type StorageEntry, type StoragePage } from '../../../src/types/platformStorage';
import type { AttachmentStorage } from './attachments';
import { platformIdPattern } from './platformAdmin';
import type { SecurityStore } from './store';

const pageSize = 50;
const text = new TextEncoder();
const decoder = new TextDecoder();
const cursorLifetime = 15 * 60_000;
const opaqueCursor = /^[A-Za-z0-9_-]{38,5000}$/;
const attachmentKey = /^(?:[A-Za-z0-9_-]{3,260}|mls\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_-]{1,128})\/([a-f0-9-]{36})$/;

export class StorageListError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function deriveStorageCursorKey(secret: string): Promise<CryptoKey> {
  const material = await crypto.subtle.digest('SHA-256', text.encode('Covo storage inventory cursor v1\0' + secret));
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function openCursor(key: CryptoKey, uid: string, token: string, now: number) {
  if (!opaqueCursor.test(token)) throw new StorageListError(400, 'invalid-storage-cursor');
  try {
    const bytes = new Uint8Array(decode(token));
    const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: text.encode(uid) }, key, bytes.slice(12));
    const [cursor, expiresAt] = JSON.parse(decoder.decode(clear)) as [unknown, unknown];
    if (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 2048
      && typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > now) return cursor;
  } catch {
    // Treat invalid credentials and expired cursors alike.
  }
  throw new StorageListError(400, 'invalid-storage-cursor');
}

async function sealCursor(key: CryptoKey, uid: string, cursor: string, now: number) {
  if (!cursor || cursor.length > 2048) throw new StorageListError(503, 'storage-unavailable');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = text.encode(JSON.stringify([cursor, now + cursorLifetime]));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: text.encode(uid) }, key, body));
  const result = new Uint8Array(iv.length + encrypted.length);
  result.set(iv);
  result.set(encrypted, iv.length);
  return encode(result.buffer);
}

export function createPlatformStorageReader(store: SecurityStore, storage?: AttachmentStorage, cursorKey?: Promise<CryptoKey>, now = Date.now) {
  return async (uid: string, input: unknown): Promise<StoragePage> => {
    if (!platformIdPattern.test(uid)) throw new StorageListError(403, 'storage-denied');
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some((field) => field !== 'cursor' && field !== 'op')) throw new StorageListError(400, 'invalid-storage-query');
    const { op, cursor } = input as Record<string, unknown>;
    if (op !== 'list' || (cursor !== undefined && (typeof cursor !== 'string' || !opaqueCursor.test(cursor)))) {
      throw new StorageListError(400, 'invalid-storage-query');
    }
    const allowed = await store.transaction(async (txn) => {
      const grant = await txn.read('platformAdmins/' + uid);
      return grant?.active === true && grant.permissions?.[storageReadPermission] === true;
    });
    if (!allowed) throw new StorageListError(403, 'storage-denied');
    if (!storage?.list || !cursorKey) throw new StorageListError(503, 'storage-unavailable');
    const key = await cursorKey;
    const observedAt = now();
    const offset = typeof cursor === 'string' ? await openCursor(key, uid, cursor, observedAt) : undefined;
    const result = await storage.list({ limit: pageSize, ...(offset && { cursor: offset }) });
    if (!result.list_complete && result.cursor === offset) throw new StorageListError(503, 'storage-unavailable');
    const entries = result.keys.flatMap<StorageEntry>(({ name, expiration, metadata }) => {
      const id = attachmentKey.exec(name)?.[1];
      if (!id || !attachmentIdPattern.test(id)) return [];
      const expiresAt = typeof expiration === 'number' && Number.isSafeInteger(expiration) && expiration > 0
        && expiration * 1000 <= 8_640_000_000_000_000 ? expiration * 1000 : null;
      if (expiresAt !== null && expiresAt <= observedAt) return [];
      const meta = metadata as Record<string, unknown> | null | undefined;
      const storedAt = meta?.storedAt;
      const bytes = meta?.bytes;
      if (meta?.v !== 1 || typeof bytes !== 'number' || !Number.isSafeInteger(bytes)
        || bytes <= ATTACHMENT_TAG_BYTES || bytes > DM_ATTACHMENT_MAX_BYTES + ATTACHMENT_TAG_BYTES
        || typeof storedAt !== 'number' || !Number.isSafeInteger(storedAt) || storedAt <= 0
        || expiresAt !== storedAt + DM_ATTACHMENT_TTL_SECONDS * 1000) {
        return [{ id, bytes: null, storedAt: null, expiresAt, format: 'unknown' }];
      }
      return [{ id, bytes, storedAt, expiresAt, format: 'aes-gcm-v1' }];
    });
    return {
      entries, observedAt,
      next: result.list_complete ? null : await sealCursor(key, uid, result.cursor ?? '', observedAt),
    };
  };
}
