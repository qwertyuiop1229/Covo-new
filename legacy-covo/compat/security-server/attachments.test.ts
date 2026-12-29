import assert from 'node:assert/strict';
import test from 'node:test';
import { storeAttachmentStream, createAttachmentHandler, type AttachmentStorage } from './attachments';
import { restSecurityStore } from './restStore';
import type { SecurityStore } from './store';
import { DM_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_TTL_SECONDS } from '../../../src/security/attachmentLimits';
import type { Auth } from 'firebase-admin/auth';
import { createSecurityHandler } from './http';

test('group attachments require current channel access and use isolated KV keys', async () => {
  const alice = 'a'.repeat(22), bob = 'b'.repeat(22), phone = 'c'.repeat(22);
  const rows: Record<string, Record<string, any>> = {
    'servers/team': { ownerId: 'Alice' },
    'servers/team/channels/text': { type: 'text', accessRoleId: 'reader' },
    'servers/team/members/Alice': {},
    'servers/team/members/Bob': { roleIds: ['reader'], permissions: { sendMessages: true } },
    'servers/team/channels/text/mls/state': { roster: [
      { uid: 'Alice', device: alice }, { uid: 'Bob', device: bob }, { uid: 'Bob', device: phone },
    ], joins: [], removals: [], bans: [], closed: false },
    'deviceLifecycle/Alice': { activeDeviceId: alice, devices: { [alice]: { revoked: false } } },
    'deviceLifecycle/Bob': { deliveryDevices: [bob, phone], devices: { [bob]: { revoked: false }, [phone]: { revoked: false } } },
    'registrationAdmissions/Alice': { passwordAddress: 'alice@example.test' },
    'registrationAdmissions/Bob': { at: 1 },
  };
  const unexpected = () => { throw new Error('Unexpected attachment transaction operation'); };
  const store: SecurityStore = {
    async transaction(work) {
      return work({
        async read(path: string) { return rows[path] && structuredClone(rows[path]); },
        list: unexpected, delete: unexpected, readEvents: unexpected, readPlatformAudit: unexpected,
        listDeletionChannels: unexpected, listServerReferences: unexpected, set: unexpected, create: unexpected,
      });
    },
  };
  const objects = new Map<string, ArrayBuffer>();
  const metadata = new Map<string, unknown>();
  const reads: string[] = [];
  const storage: AttachmentStorage = {
    async put(key, value, options) {
      assert.equal(options.expiration * 1000, options.metadata.storedAt + DM_ATTACHMENT_TTL_SECONDS * 1000);
      objects.set(key, await new Response(value).arrayBuffer());
      metadata.set(key, options.metadata);
    },
    async get(key) {
      reads.push(key);
      const value = objects.get(key);
      return value ? new Blob([value]).stream() : null;
    },
    async getWithMetadata(key) {
      const value = objects.get(key);
      return { value: value ? new Blob([value]).stream() : null, metadata: metadata.get(key) };
    },
    async delete(key) { objects.delete(key); metadata.delete(key); },
  };
  const auth = { async verifyIdToken(token: string) {
    if (token === 'account') return { uid: 'Bob', email_verified: true };
    if (token === alice) return { uid: 'Alice', covoDevice: alice, email: 'alice@example.test',
      email_verified: false, firebase: { sign_in_provider: 'custom' } };
    if (token === bob || token === phone) return { uid: 'Bob', covoDevice: token, email_verified: true };
    return null;
  } } as unknown as Auth;
  const origin = 'https://covo.test';
  const handler = createSecurityHandler(auth, store, origin, storage);
  const url = origin + '/security/v1/group-attachments/team/text';
  const data = crypto.getRandomValues(new Uint8Array(48));
  const put = (device: string) => handler(new Request(url, {
    method: 'POST', body: data, headers: { Authorization: 'Bearer ' + device,
      'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) },
  }));
  assert.equal((await put('account')).status, 403);
  const posted = await put(alice);
  assert.equal(posted.status, 201);
  const { id, erasable } = await posted.json();
  assert.equal(erasable, true);
  const key = 'mls/team/text/' + id;
  assert.deepEqual([...objects.keys()], [key]);
  const get = (device: string, address = url) => handler(new Request(address + '/' + id, {
    headers: { Authorization: 'Bearer ' + device },
  }));
  assert.deepEqual(new Uint8Array(await (await get(bob)).arrayBuffer()), data);
  assert.equal((await get(phone)).status, 200);
  const remove = (device: string) => handler(new Request(url + '/' + id, {
    method: 'DELETE', headers: { Authorization: 'Bearer ' + device },
  }));
  assert.equal((await remove(bob)).status, 403);
  assert.equal((await get('account')).status, 403);
  assert.equal((await get(bob, url.replace('/text', '/other'))).status, 403);
  rows['deviceLifecycle/Bob'].devices[phone].revoked = true;
  assert.equal((await get(phone)).status, 403);
  rows['deviceLifecycle/Bob'].devices[phone].revoked = false;
  rows['servers/team/members/Bob'].roleIds = [];
  assert.equal((await get(bob)).status, 403);
  assert.equal((await put(bob)).status, 403);
  rows['servers/team/members/Bob'].roleIds = ['reader'];
  rows['servers/team/members/Bob'].timeoutUntil = Date.now() + 60_000;
  assert.equal((await put(bob)).status, 403);
  rows['servers/team/channels/text/mls/state'].bans = ['Bob'];
  assert.equal((await get(bob)).status, 403);
  assert.deepEqual(reads, [key, key]);
  assert.equal(objects.size, 1);
  assert.equal((await remove(alice)).status, 204);
  assert.equal(objects.size, 0);
  assert.equal((await get(alice)).status, 404);
  assert.equal((await remove(alice)).status, 204);
});

test('the DM attachment endpoint respects participants, blocks, device changes and KV retention', async () => {
  const rows: Record<string, Record<string, unknown>> = { 'dmThreads/Alice__Bob': { participantIds: ['Alice', 'Bob'] } };
  const store: SecurityStore = { transaction: async (work) => work({
    list: async () => [], delete: () => undefined,
    read: async (key) => rows[key],
    readEvents: async () => { throw new Error('Unexpected read'); },
    readPlatformAudit: async () => { throw new Error('Unexpected audit read'); },
    listDeletionChannels: async () => { throw new Error('Unexpected channel listing'); },
    listServerReferences: async () => { throw new Error('Unexpected reference listing'); },
    set() { throw new Error('Unexpected Firestore write'); },
    create() { throw new Error('Unexpected Firestore write'); },
  }) };
  const objects = new Map<string, ArrayBuffer>();
  let reads = 0;
  let writes = 0;
  let deleteDuringUpload=false;
  const kv: AttachmentStorage = {
    async put(key, value, options) {
      assert.equal(options.expiration * 1000, options.metadata.storedAt + DM_ATTACHMENT_TTL_SECONDS * 1000);
      const bytes = value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer();
      assert.equal(options.metadata.bytes, bytes.byteLength);
      assert.equal(options.metadata.v, 1);
      objects.set(key, bytes);
      if(deleteDuringUpload)rows['dmThreads/Alice__Bob'].deleting=true;
      writes++;
    },
    async delete(key){objects.delete(key);},
    async get(key) {
      reads++;
      const value = objects.get(key);
      return value ? new Blob([value]).stream() : null;
    },
  };
  const handle = createAttachmentHandler(store, kv);
  const url = 'http://local.test/';
  const thread = 'Alice__Bob';
  const payload = crypto.getRandomValues(new Uint8Array(96));
  const upload = (uid: string, bytes = payload, device?: string) => handle(
    new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) }, body: bytes }),
    new Headers({ 'Cache-Control': 'no-store' }), uid, device, thread,
  );
  const download = (uid: string, id: string, device?: string, room = thread, revision?:number) => handle(
    new Request(url), new Headers({ 'Cache-Control': 'no-store' }), uid, device, room, id, revision,
  );
  assert.equal((await upload('Mallory')).status, 403);
  assert.equal((await upload('Alice', new Uint8Array(DM_ATTACHMENT_MAX_BYTES + 17))).status, 413);
  const created = await upload('Alice');
  assert.equal(created.status, 201);
  const { id, expiresAt } = await created.json();
  assert.ok(Math.abs(expiresAt - Date.now() - DM_ATTACHMENT_TTL_SECONDS * 1000) < 1500);
  assert.equal(writes, 1);
  assert.equal((await download('Mallory', id)).status, 403);
  assert.equal((await download('Bob', id, undefined, 'Bob__Mallory')).status, 403);
  assert.equal(reads, 0);
  const received = await download('Bob', id);
  assert.equal(received.status, 200);
  assert.equal(received.headers.get('Content-Disposition'), 'attachment');
  assert.deepEqual(new Uint8Array(await received.arrayBuffer()), payload);
  rows['deviceLifecycle/Bob'] = { revision: 0, activeEpoch: 0, mlsOriginalDevice: true, activeDeviceId: 'first', devices: { first: { revoked: false } } };
  assert.equal((await download('Bob', id)).status, 200);
  rows['deviceLifecycle/Bob'].revision = 1;
  assert.equal((await download('Bob', id)).status, 403);
  rows['users_private/Bob/blocked/Alice'] = { uid: 'Alice' };
  assert.equal((await upload('Alice')).status, 403);
  assert.equal((await upload('Bob')).status, 403);
  rows['deviceLifecycle/Bob'] = { activeDeviceId: 'new', devices: { new: { revoked: false }, old: { revoked: true } } };
  assert.equal((await download('Bob', id, 'old')).status, 403);
  assert.equal((await download('Bob', id, 'new')).status, 200);
  rows['dmThreads/Alice__Bob'].linkedDelivery=true;
  const roster=rows['deviceLifecycle/Bob'] as {devices:Record<string,{revoked:boolean}>};
  Object.assign(roster,{revision:5,deliveryDevices:['new','phone']});
  roster.devices.phone={revoked:false};
  assert.equal((await download('Bob',id,'phone',thread,5)).status,200);
  assert.equal((await download('Bob',id,'phone',thread,4)).status,403);
  roster.devices.phone.revoked=true;
  assert.equal((await download('Bob',id,'phone',thread,5)).status,403);
  objects.clear();
  assert.equal((await download('Alice', id)).status, 404);
  assert.equal(writes, 1);
  const max = new Uint8Array(DM_ATTACHMENT_MAX_BYTES + 16);
  const exact = await upload('Alice', max);
  assert.equal(exact.status, 403);
  delete rows['users_private/Bob/blocked/Alice'];
  const accepted = await upload('Alice', max);
  assert.equal(accepted.status, 201);
  assert.equal(objects.values().next().value?.byteLength, 25 * 1024 * 1024);
  const shortBody = new Request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '100' }, body: payload,
  });
  assert.equal((await handle(shortBody, new Headers(), 'Alice', undefined, thread)).status, 400);
  assert.equal(writes, 2);
  const before=objects.size;
  deleteDuringUpload=true;
  assert.equal((await upload('Alice')).status,403);
  assert.equal(objects.size,before);
});

test('attachment upload and download batch their live authorization without adding storage operations', async (context) => {
  const calls: Array<{ operation: string; documents?: number }> = [];
  const payload = crypto.getRandomValues(new Uint8Array(96));
  const thread = 'Alice__Bob';
  context.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const operation = new URL(url).pathname.split(':').at(-1)!;
    const body = JSON.parse(String(options.body));
    calls.push({ operation, documents: body.documents?.length });
    if (operation === 'commit') {
      assert.equal(body.transaction, 'attachment-test');
      assert.deepEqual(body.writes, []);
      return Response.json({});
    }
    assert.equal(operation, 'batchGet');
    const rows = (body.documents as string[]).map((name) => name.endsWith('/dmThreads/' + thread)
      ? { found: { name, fields: { participantIds: { arrayValue: { values: ['Alice', 'Bob'].map((stringValue) => ({ stringValue })) } } } } }
      : { missing: name });
    return Response.json(body.newTransaction ? [{ transaction: 'attachment-test' }, ...rows] : rows);
  });

  let writes = 0, reads = 0;
  const handle = createAttachmentHandler(restSecurityStore({ project: 'demo-covo', token: async () => 'demo' }), {
    async put() { writes++; },
    async get() { reads++; return new Blob([payload]).stream(); },
  });
  const upload = await handle(new Request('http://local.test/', { method: 'POST', body: payload,
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.length) } }), new Headers(), 'Alice', undefined, thread);
  assert.equal(upload.status, 201);
  const { id } = await upload.json();
  const download = await handle(new Request('http://local.test/'), new Headers(), 'Bob', undefined, thread, id);
  assert.equal(download.status, 200);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), payload);
  assert.deepEqual(calls.map(({ operation, documents }) => [operation, documents ?? 0]), [
    ['batchGet', 2], ['batchGet', 2], ['commit', 0], ['batchGet', 2], ['commit', 0],
  ]);
  assert.deepEqual([writes, reads], [1, 1]);
});

test('a failed stream removes only its own confirmed but unpublished attachment', async () => {
  const path = 'A__B/' + crypto.randomUUID();
  const existing = 'A__B/' + crypto.randomUUID();
  const entries = new Set<string>([existing]);
  const deleted: string[] = [];
  const storage: AttachmentStorage = {
    async get() { return null; },
    async put(key, value) {
      // Simulate a storage adapter that reports a commit despite a failed source stream.
      await new Response(value).arrayBuffer().catch(() => undefined);
      entries.add(key);
    },
    async delete(key) { deleted.push(key); entries.delete(key); },
  };
  const put = { expiration: 5000, metadata: { v: 1 as const, storedAt: 1000, bytes: 32 } };
  const invalid = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error('body interrupted')); } });
  assert.equal(await storeAttachmentStream(storage, path, invalid, new TransformStream(), put), false);
  assert.deepEqual(deleted, [path]);
  assert.deepEqual([...entries], [existing]);
  const valid = new Blob([new Uint8Array(32)]).stream();
  assert.equal(await storeAttachmentStream(storage, path, valid, new TransformStream(), put), true);
  assert.deepEqual([...entries], [existing, path]);
  assert.deepEqual(deleted, [path]);
});
