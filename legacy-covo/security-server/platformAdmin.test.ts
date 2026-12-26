import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlatformAdminReader } from './platformAdmin';
import type { SecurityStore, SecurityTransaction } from './store';

test('console visibility reads only necessary grants and observes revocation on the next check', async () => {
  const paths: string[] = [];
  const grants = new Map<string, object>([
    ['platformAdmins/operator', { active: true, permissions: { 'global.audit.read': true } }],
    ['platformAdmins/owner', { active: true, permissions: {} }],
    ['platformSecurity/owners', { ownerIds: ['owner'] }],
  ]);
  const store: SecurityStore = {
    transaction: async (work) => work({
      async read(path: string) { paths.push(path); return grants.get(path); },
    } as unknown as SecurityTransaction),
  };
  const reader = createPlatformAdminReader(store);
  assert.ok(await reader('operator', '', true, true));
  assert.deepEqual(paths.splice(0), ['platformAdmins/operator']);
  grants.delete('platformAdmins/operator');
  assert.equal(await reader('operator', '', true, true), null);
  assert.deepEqual(paths.splice(0), ['platformAdmins/operator']);
  assert.ok((await reader('owner', '', true, true))?.capabilities?.canManageGrants);
  assert.deepEqual(paths.splice(0), ['platformAdmins/owner', 'platformSecurity/owners']);
  grants.set('platformSecurity/owners', { ownerIds: ['other'] });
  assert.equal(await reader('owner', '', true, true), null);
});
