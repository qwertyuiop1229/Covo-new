import assert from 'node:assert/strict';
import test from 'node:test';
import type { Auth } from 'firebase-admin/auth';
import { createSecurityHandler } from './http';
import type { SecurityStore, SecurityTransaction } from './store';
import { recoverySupportPermission } from '../../../src/types/recoverySupport';

test('recovery support audits a narrow projection and rechecks current permissions', async () => {
  const actor = 'SupportAgent';
  const target = 'HelpRequested';
  const rows = new Map<string, Record<string, unknown>>([
    ['platformAdmins/' + actor, { active: true, permissions: { [recoverySupportPermission]: true } }],
    ['users_public/' + target, { displayName: 'PRIVATE_NAME' }],
    ['deviceLifecycle/' + target, {
      backup: { protectedKey: 'PRIVATE_KEY', passphrase: 'PRIVATE_PASSPHRASE' },
      activeDeviceId: 'PRIVATE_DEVICE',
      devices: { privateActive: { revoked: false }, privateRevoked: { revoked: true } },
    }],
  ]);
  const reads: string[] = [];
  const db: SecurityStore = {
    async transaction(work) {
      return work({
        async read(path: string) { reads.push(path); return rows.get(path); },
        create(path: string, value: Record<string, unknown>) { rows.set(path, value); },
      } as unknown as SecurityTransaction);
    },
  };
  const auth = {
    async verifyIdToken(token: string, checkRevoked: boolean) {
      assert.equal(checkRevoked, true);
      const [uid, type] = token.split(':');
      return { uid, email_verified: true, auth_time: Math.floor(Date.now() / 1000) - (type === 'old' ? 360 : 0),
        ...(type === 'device' && { covoDevice: 'device' }) };
    },
  } as unknown as Auth;
  const origin = 'https://test.example';
  const handle = createSecurityHandler(auth, db, origin);
  const request = (token: string, body: object, receiver = handle) => receiver(new Request(origin + '/security/v1/platform/recovery', {
    method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const payload = { uid: target, reason: 'Support request', requestId: crypto.randomUUID() };
  assert.equal((await request(actor + ':old', payload)).status, 403);
  assert.equal((await request(actor + ':device', payload)).status, 403);
  assert.equal((await request('OtherAgent', payload)).status, 403);
  assert.deepEqual(reads, ['platformAdmins/OtherAgent']);
  const response = await request(actor, payload);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { account: 'registered', devices: 'managed', activeDevices: 1, revokedDevices: 1, backup: 'configured' });
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|privateActive/);
  const audit = rows.get('platformAudit/' + payload.requestId);
  assert.equal(audit?.action, 'recoverySupportViewed');
  assert.equal(audit?.targetId, target);
  assert.equal((await request(actor, payload)).status, 409);
  rows.set('accountDeletionJobs/' + target, { stage: 'data' });
  reads.length = 0;
  const deleting = await (await request(actor, { ...payload, requestId: crypto.randomUUID() })).json();
  assert.equal(deleting.account, 'deleting');
  assert.ok(!reads.includes('deviceLifecycle/' + target));
  rows.set('platformAdmins/' + actor, { active: false, permissions: { [recoverySupportPermission]: true } });
  assert.equal((await request(actor, { ...payload, requestId: crypto.randomUUID() }, createSecurityHandler(auth, db, origin))).status, 403);
});
