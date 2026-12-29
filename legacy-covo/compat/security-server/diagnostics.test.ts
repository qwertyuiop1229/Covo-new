import assert from 'node:assert/strict';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { createSecurityHandler } from './http';
import { createPlatformAdminReader } from './platformAdmin';
import type { SecurityStore } from './store';
import { diagnosticPermissions } from '../../../src/types/platformDiagnostics';
import { DIAGNOSTIC_MAX_BYTES, DIAGNOSTIC_RETENTION_MS, type DiagnosticReport } from '../../../src/security/diagnosticSchema';

const origin = 'https://app.example.test';
const endpoint = 'https://worker.example.test/security/v1/diagnostics';
const report: DiagnosticReport = {
  schema: 1, appVersion: '0.0.0',
  environment: {
    os: 'windows', browser: 'chrome', display: 'browser', network: 'online',
    indexedDbAvailable: true, serviceWorkerControlled: false,
  },
  errors: [{ source: 'react', code: 'render-failed', firstMinute: '2026-12-13T00:03Z', lastMinute: '2026-12-13T00:06Z', count: 2 }],
};

function request(uid: string, body: string, options: { method?: string; origin?: string; contentType?: string; path?: string } = {}) {
  const method = options.method ?? 'POST';
  return new Request(options.path ? new URL(options.path, endpoint) : endpoint, {
    method,
    headers: {
      Origin: options.origin ?? origin, ...(uid && { Authorization: 'Bearer ' + uid }),
      'Content-Type': options.contentType ?? 'application/json',
    },
    ...(method === 'POST' && { body }),
  });
}

const auth = {
  async verifyIdToken(uid: string, checkRevoked: boolean) {
    assert.equal(checkRevoked, true);
    if (uid === 'revoked') throw new Error('Revoked');
    return { uid, email_verified: uid !== 'unverified', ...(uid === 'device' && { covoDevice: 'test-device' }) };
  },
} as unknown as Auth;
const db = { async transaction() { throw new Error('Diagnostics must not call Firestore'); } };

test('authenticated diagnostic intake rejects unexpected values and caps streamed bytes before storage', async () => {
  let stores = 0;
  const handler = createSecurityHandler(auth, db, origin, undefined, undefined, async (uid, value) => {
    assert.equal(uid, 'sender');
    assert.deepEqual(value.report, report);
    stores++;
    return { status: 201, expiresAt: Date.now() + DIAGNOSTIC_RETENTION_MS };
  });
  const body = JSON.stringify({ id: crypto.randomUUID(), report });
  assert.equal((await handler(request('', body))).status, 401);
  assert.equal((await handler(request('revoked', body))).status, 401);
  assert.equal((await handler(request('unverified', body))).status, 403);
  assert.equal((await handler(request('device', body))).status, 403);
  assert.equal((await handler(request('sender', body, { origin: 'https://elsewhere.example' }))).status, 403);
  assert.equal((await handler(request('sender', body, { method: 'GET' }))).status, 405);
  assert.equal((await handler(request('sender', body, { contentType: 'text/plain' }))).status, 415);
  assert.equal((await handler(request('sender', ' '.repeat(DIAGNOSTIC_MAX_BYTES) + body))).status, 413);
  const bad = [
    { ...report, message: 'PRIVATE' },
    { ...report, environment: { ...report.environment, browser: 'https://user.example/private' } },
    { ...report, errors: [{ ...report.errors[0], code: 'PRIVATE' }] },
    { ...report, errors: [{ ...report.errors[0], lastMinute: '2026-02-31T00:06Z' }] },
    { ...report, errors: [...report.errors, ...report.errors] },
  ];
  for (const [index, invalid] of bad.entries()) {
    assert.equal((await handler(request('invalid-' + index, JSON.stringify({ id: crypto.randomUUID(), report: invalid })))).status, 400);
  }
  assert.equal(stores, 0);
  const accepted = await handler(request('sender', body));
  assert.equal(accepted.status, 201);
  assert.equal(accepted.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(Object.keys(await accepted.json()), ['expiresAt']);
  assert.equal(stores, 1);
  const unavailable = createSecurityHandler(auth, db, origin);
  assert.equal((await unavailable(request('sender', body))).status, 503);
});

test('operational diagnostics checks current grants before every list, export and status change', async () => {
  const target = { uid: 'sender', id: crypto.randomUUID(), expiresAt: Date.now() + 1000 };
  const reads: string[] = [];
  const calls: string[] = [];
  let active = true;
  const permissions: Record<string, boolean> = { [diagnosticPermissions.list]: true };
  const store = {
    async transaction(work) {
      return work({ async read(path: string) { reads.push(path); return { active, permissions }; } } as unknown as Parameters<typeof work>[0]);
    },
  } as SecurityStore;
  const handler = createSecurityHandler(auth, store, origin, undefined, undefined, undefined, async ({ op }) => {
    calls.push(op);
    return op === 'status' ? new Response(null, { status: 204 }) : Response.json({ entries: [] });
  });
  const send = (body: object, user = 'operator', query = '') => handler(request(user, JSON.stringify(body), {
    path: '/security/v1/platform/diagnostics' + query,
  }));
  const list = { op: 'list', filters: { uid: 'sender' } };
  const output = { op: 'export', targets: [target] };
  const status = { op: 'status', target, expected: 'new', status: 'reviewed' };
  assert.equal((await send(list, 'device')).status, 403);
  assert.equal((await send(list, '', '')).status, 401);
  assert.equal((await send(list, 'operator', '?uid=sender')).status, 400);
  assert.equal((await send({ ...list, filters: { source: 'other', private: 'SECRET' } })).status, 400);
  assert.equal(reads.length, 0);
  const page = await send(list);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Cache-Control'), 'no-store');
  assert.equal((await send(output)).status, 403);
  assert.equal((await send(status)).status, 403);
  permissions[diagnosticPermissions.export] = true;
  assert.equal((await send(output)).status, 200);
  permissions[diagnosticPermissions.export] = false;
  permissions[diagnosticPermissions.status] = true;
  assert.equal((await send(status)).status, 204);
  assert.equal((await send(output)).status, 403);
  active = false;
  assert.equal((await send(list)).status, 403);
  permissions[diagnosticPermissions.list] = false;
  active = true;
  assert.equal((await send(status)).status, 403);
  assert.deepEqual(calls, ['list', 'export', 'status']);
  assert.deepEqual(reads, Array(8).fill('platformAdmins/operator'));
  permissions[diagnosticPermissions.list] = true;
  const readConsole = createPlatformAdminReader(store);
  assert.deepEqual((await readConsole('operator', '', true))?.capabilities, {
    canList: false, canManageGrants: false, canReadAudit: false,
    canReadDiagnostics: true, canExportDiagnostics: false, canManageDiagnostics: true,
  });
  permissions[diagnosticPermissions.list] = false;
  assert.equal(await readConsole('operator', '', true), null);
});
