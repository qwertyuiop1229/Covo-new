import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { DM_ATTACHMENT_TTL_SECONDS } from '../../../../src/security/attachmentLimits';

test('Workers KV keeps upload metadata and removes a key at its absolute expiry', { timeout: 95_000 }, async (t) => {
  const require = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));
  const { Miniflare, convertV4MiniflareOptions } = require('miniflare');
  const { build } = require('esbuild');
  const bundle = await build({
    bundle: true, write: false, format: 'esm', stdin: {
      resolveDir: process.cwd(), contents: `
        import { createAttachmentHandler } from './security-server/attachments.ts';
        const db = { async transaction(work) {
          return work({ async read(path) { return path.startsWith('dmThreads/') ? { participantIds: ['Alice','Bob'] } : undefined; } });
        } };
        export default { fetch(request, env) {
          const handle = createAttachmentHandler(db, env.ATTACHMENTS);
          const url = new URL(request.url);
          const user = url.searchParams.get('user') === 'Bob' ? 'Bob' : 'Alice';
          return handle(request, new Headers(), user, undefined, 'Alice__Bob', url.searchParams.get('id') ?? undefined);
        } };
      `,
    },
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({
    name: 'attachment-storage', host: '127.0.0.1', cf: false, modules: true,
    script: bundle.outputFiles[0].text, kvNamespaces: ['ATTACHMENTS'],
  }));
  t.after(() => runtime.dispose());
  const response = await runtime.dispatchFetch('https://attachment.local/', {
    method: 'POST', body: new Uint8Array(64),
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '64' },
  });
  assert.equal(response.status, 201);
  const { id, expiresAt, erasable } = await response.json();
  assert.equal(erasable, true);
  const kv = await runtime.getKVNamespace('ATTACHMENTS');
  const key = 'Alice__Bob/' + id;
  const { keys: [entry] } = await kv.list();
  assert.equal(entry.name, key);
  assert.equal(entry.expiration * 1000, expiresAt);
  assert.deepEqual(entry.metadata, { v: 1, bytes: 64, storedAt: expiresAt - DM_ATTACHMENT_TTL_SECONDS * 1000, ownerUid: 'Alice' });
  assert.equal((await runtime.dispatchFetch('https://attachment.local/?id=' + id)).status, 200);

  // Local KV enforces the same minimum lifetime, so use a separate short-lived
  // fixture key to observe eventual physical absence without waiting three days.
  const fixtureId = crypto.randomUUID();
  const expiration = Math.floor(Date.now() / 1000) + 62;
  await kv.put('Alice__Bob/' + fixtureId, new Uint8Array(64).buffer, { expiration });
  assert.equal((await runtime.dispatchFetch('https://attachment.local/?id=' + fixtureId)).status, 200);
  await new Promise<void>((resolve) => setTimeout(resolve, expiration * 1000 - Date.now() + 250));
  assert.equal((await runtime.dispatchFetch('https://attachment.local/?id=' + fixtureId)).status, 404);
  assert.deepEqual((await kv.list()).keys.map(({ name }: { name: string }) => name), [key]);
  const savedUrl = 'https://attachment.local/?id=' + id;
  assert.equal((await runtime.dispatchFetch(savedUrl + '&user=Bob', {method:'DELETE'})).status, 403);
  assert.equal((await runtime.dispatchFetch(savedUrl, {method:'DELETE'})).status, 204);
  assert.equal((await runtime.dispatchFetch(savedUrl)).status, 404);
  assert.equal((await kv.list()).keys.length, 0);
});
