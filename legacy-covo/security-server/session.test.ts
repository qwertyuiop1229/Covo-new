import assert from 'node:assert/strict';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { createSecurityHandler } from './http';
import type { SecurityTransaction } from './store';

test('session checks reject revoked tokens without reading Firestore', async () => {
  const origin = 'https://app.example.test';
  let verificationCount = 0;
  let reads = 0;
  const auth = {
    async verifyIdToken(token: string, checkRevoked: boolean) {
      verificationCount++;
      assert.equal(checkRevoked, true);
      if (token === 'revoked') throw { code: 'auth/id-token-revoked' };
      if (token === 'offline') throw { code: 'app/network-error' };
      return { uid: 'user', ...(token === 'device' && { covoDevice: 'test-device' }) };
    },
  } as unknown as Auth;
  const handler = createSecurityHandler(auth, { async transaction() { reads++; throw Error(); } }, origin);
  const request = (token: string, method = 'GET', site = origin) =>
    handler(new Request('https://worker.example.test/security/v1/session', {
      method, headers: { Origin: site, ...(token && { Authorization: 'Bearer ' + token }) },
    }));

  const preflight = await request('', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Max-Age'), '600');
  assert.equal((await request('valid', 'POST')).status, 405);
  assert.equal((await request('valid', 'GET', 'https://elsewhere.example')).status, 403);
  assert.equal((await request('')).status, 401);
  const valid = await request('valid');
  assert.equal(valid.status, 204);
  assert.equal(valid.headers.get('Cache-Control'), 'no-store');
  assert.equal((await request('revoked')).status, 401);
  assert.equal((await request('offline')).status, 503);
  assert.equal((await request('device')).status, 403);
  assert.equal(verificationCount, 4);
  assert.equal(reads, 0);
});

test('self revocation requires recent login and commits the rules cutoff before revoking refresh tokens', async () => {
  const origin = 'https://app.example.test';
  const now = Math.floor(Date.now() / 1000);
  const uid = 'SessionOwner';
  const path = 'accountRestrictions/' + uid;
  const documents = new Map<string, Record<string, unknown>>([
    [path, { mode: 'active', revision: 2, limits: { send: 1 } }],
    ['registrationAdmissions/' + uid, { at: 1 }],
  ]);
  let revoked = 0;
  const auth = {
    async verifyIdToken(token: string) {
      return {
        uid, email_verified: true, auth_time: token === 'stale' ? now - 400 : token === 'fresh' ? now + 8 : now,
        firebase: { sign_in_provider: 'password' }, ...(token === 'device' && { covoDevice: 'test-device' }),
      };
    },
    async revokeRefreshTokens(target: string) {
      assert.equal(target, uid);
      assert.ok(Number(documents.get(path)?.sessionsRevokedThrough) >= now);
      revoked++;
    },
  } as unknown as Auth;
  const handler = createSecurityHandler(auth, {
    async transaction(work) {
      return work({
        async read(key: string) { return documents.get(key); },
        set(key: string, value: Record<string, unknown>) { documents.set(key, value); },
      } as SecurityTransaction);
    },
  }, origin);
  const post = (token: string, endpoint = 'session/revoke', body = {}) =>
    handler(new Request('https://worker.example.test/security/v1/' + endpoint, {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
  assert.equal((await post('stale')).status, 403);
  assert.equal((await post('device')).status, 403);
  assert.equal((await post('current')).status, 204);
  assert.equal((await post('current')).status, 401);
  assert.equal(revoked, 1);
  assert.deepEqual(documents.get(path)?.limits, { send: 1 });
  assert.equal((await post('current', 'registration', { op: 'status', sessionProtocol: 1 })).status, 401);
  assert.equal((await post('fresh', 'registration', { op: 'status' })).status, 409);
  assert.equal((await post('fresh', 'registration', { op: 'status', sessionProtocol: 1 })).status, 200);
});

test('resuming a DM checks the Covo cutoff even when Firebase still accepts the token', async () => {
  const origin = 'https://app.example.test';
  let reads = 0;
  const auth = {
    async verifyIdToken(token: string, checkRevoked: boolean) {
      assert.equal(checkRevoked, true);
      return { uid: 'resume-user', auth_time: token === 'new' ? 22 : 21, ...(token === 'device' && { covoDevice: 'device' }) };
    },
  } as unknown as Auth;
  const handler = createSecurityHandler(auth, {
    async transaction(work) {
      return work({ async read(path: string) {
        reads++;
        assert.equal(path, 'accountRestrictions/resume-user');
        return { sessionsRevokedThrough: 21 };
      } } as unknown as SecurityTransaction);
    },
  }, origin);
  const get = (token: string, resume = true) => handler(new Request(
    'https://worker.example.test/security/v1/session' + (resume ? '/resume' : ''),
    { headers: { Origin: origin, Authorization: 'Bearer ' + token } },
  ));
  assert.equal((await get('old')).status, 401);
  assert.equal((await get('new')).status, 204);
  assert.equal((await get('device')).status, 403);
  assert.equal((await get('new', false)).status, 204);
  assert.equal(reads, 2);
});
