import assert from 'node:assert/strict';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { createSecurityHandler } from './http';
import type { SecurityStore } from './store';
import type { AttachmentStorage } from './attachments';
import { createPlatformStorageReader, deriveStorageCursorKey } from './platformStorage';
import { storageReadPermission, type StoragePage } from '../../../src/types/platformStorage';
import { DM_ATTACHMENT_TTL_SECONDS } from '../../../src/security/attachmentLimits';
import { decode } from '../../../src/crypto/deviceKeys';

test('the storage endpoint checks fresh grants, lists metadata only and seals continuation state', async () => {
  const alice = 'inventory-alice';
  const bob = 'inventory-bob';
  const first = crypto.randomUUID();
  const previous = crypto.randomUUID();
  const expired = crypto.randomUUID();
  const earlier = Math.floor(Date.now() / 1000);
  const upper = earlier + DM_ATTACHMENT_TTL_SECONDS;
  const privatePrefix = 'private-person-A__private-person-B';
  const rawCursor = 'from=' + privatePrefix + '/' + first;
  const calls: { limit: number; cursor?: string }[] = [];
  let enabled = true;
  const db: SecurityStore = {
    async transaction(work) {
      return work({ async read(path: string) {
        assert.match(path, /^platformAdmins\//);
        return { active: enabled, permissions: { [storageReadPermission]: path !== 'platformAdmins/auditor' } };
      } } as unknown as Parameters<typeof work>[0]);
    },
  };
  const storage: AttachmentStorage = {
    async get() { throw new Error('Inventory must not retrieve bodies'); },
    async put() { throw new Error('Inventory must not write'); },
    async delete() { throw new Error('Inventory must not delete'); },
    async list(options) {
      calls.push(options);
      if (options.cursor) {
        assert.equal(options.cursor, rawCursor);
        return { keys: [], list_complete: true };
      }
      return { list_complete: false, cursor: rawCursor, keys: [
        { name: privatePrefix + '/' + first, expiration: upper, metadata: { v: 1, bytes: 2048, storedAt: earlier * 1000, filename: 'secret.pdf' } },
        { name: privatePrefix + '/' + previous, expiration: upper },
        { name: privatePrefix + '/' + expired, expiration: earlier - 1, metadata: { v: 1, bytes: 32 } },
        { name: 'worker-internal/other-key', expiration: upper },
      ] };
    },
  };
  const origin = 'https://app.test';
  const auth = { async verifyIdToken(uid: string, revoked: boolean) {
    assert.ok(revoked);
    return { uid, email_verified: uid !== 'unverified', ...(uid === 'device' && { covoDevice: 'test-device' }) };
  } } as unknown as Auth;
  const cursorKey = deriveStorageCursorKey('inventory-test-fixture-key');
  const handle = createSecurityHandler(auth, db, origin, storage, undefined, undefined, undefined, cursorKey);
  const call = (uid: string, body: object, method = 'POST') => handle(new Request(origin + '/security/v1/platform/storage', {
    method, headers: { Origin: origin, 'Content-Type': 'application/json', ...(uid && { Authorization: 'Bearer ' + uid }) },
    ...(method === 'POST' && { body: JSON.stringify(body) }),
  }));
  assert.equal((await call('', { op: 'list' })).status, 401);
  assert.equal((await call('unverified', { op: 'list' })).status, 403);
  assert.equal((await call('device', { op: 'list' })).status, 403);
  assert.equal((await call('auditor', { op: 'list' })).status, 403);
  assert.equal((await call(alice, {}, 'GET')).status, 405);
  assert.equal((await call(alice, { op: 'delete', id: first })).status, 400);
  assert.equal(calls.length, 0);

  const response = await call(alice, { op: 'list' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const page = await response.json() as StoragePage;
  assert.ok(page.next);
  assert.equal(new TextDecoder().decode(decode(page.next)).includes(privatePrefix), false);
  assert.doesNotMatch(JSON.stringify(page), /private-person|secret[.]pdf/);
  assert.deepEqual(page.entries, [
    { id: first, bytes: 2048, storedAt: earlier * 1000, expiresAt: upper * 1000, format: 'aes-gcm-v1' },
    { id: previous, bytes: null, storedAt: null, expiresAt: upper * 1000, format: 'unknown' },
  ]);
  assert.equal((await call(bob, { op: 'list', cursor: page.next })).status, 400);
  const tampered = (page.next[0] === 'A' ? 'B' : 'A') + page.next.slice(1);
  assert.equal((await call(bob, { op: 'list', cursor: tampered })).status, 400);
  const later = createPlatformStorageReader(db, storage, cursorKey, () => Date.now() + 16 * 60_000);
  await assert.rejects(later(alice, { op: 'list', cursor: page.next }), { code: 'invalid-storage-cursor' });
  assert.equal(calls.length, 1);
  assert.equal((await call(alice, { op: 'list', cursor: page.next })).status, 200);
  assert.deepEqual(calls, [{ limit: 50 }, { limit: 50, cursor: rawCursor }]);
  enabled = false;
  assert.equal((await call(alice, { op: 'list', cursor: page.next })).status, 403);
  assert.equal(calls.length, 2);
});
