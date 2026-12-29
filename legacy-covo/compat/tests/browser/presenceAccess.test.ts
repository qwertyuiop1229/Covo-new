import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { get, goOffline, goOnline, onDisconnect, onValue, ref, set } from 'firebase/database';
import { getAuth, type Auth } from 'firebase-admin/auth';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { createSecurityHandler } from '../../security-server/http';
import { createPresenceAccess, createPresenceIdToken } from '../../security-server/presenceAccess';
import { restSecurityStore } from '../../security-server/restStore';
import { accountDeletionConfirmation } from '../../../../src/types/accountDeletion';
import type { AccountRestrictions } from '../../../../src/types/accountAccess';

test('registration, suspension and deletion govern existing RTDB identities', { timeout: 45_000 }, async t => {
  const projectId = 'demo-covo-presence-access';
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';
  const databaseHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '';
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  if (authHost) assert.match(authHost,/^127\.0\.0\.1:\d+$/);
  assert.match(firestoreHost, /^127\.0\.0\.1:\d+$/);
  assert.match(databaseHost, /^127\.0\.0\.1:\d+$/);
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) delete process.env[key];
  const env = await initializeTestEnvironment({
    projectId, firestore: { rules: await readFile('config/firebase/compat/firestore.rules', 'utf8') },
    database: { rules: await readFile('config/firebase/compat/database.rules.json', 'utf8') },
  });
  t.after(() => env.cleanup());
  const db = restSecurityStore({ project: projectId, emulatorOrigin: 'http://' + firestoreHost, token: async () => 'owner' });
  const databaseUrl = 'http://' + databaseHost + '/?ns=' + projectId;
  const participant = 'ExampleAccount';
  const path = 'presenceV2/accounts/' + participant;
  const fast = 'F'.repeat(20);
  const slow = 'S'.repeat(20);
  const oldDevice = env.authenticatedContext(participant, { email_verified: true }).database();
  const newDevice = env.authenticatedContext(participant, { email_verified: true }).database();
  let fail = false;
  let failCommit = false;
  let holdGrant = false;
  let reads = 0;
  let writes = 0;
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const firebase = authHost ? initializeApp({ projectId }, 'presence-service-test') : undefined;
  if (firebase) t.after(() => deleteApp(firebase));
  const serviceToken = firebase ? createPresenceIdToken(getAuth(firebase), 'local-testing-key', 'http://' + authHost) : undefined;
  if (serviceToken) {
    const scoped = await serviceToken();
    const outside = new URL(databaseUrl);
    outside.pathname = '/messages.json';
    outside.searchParams.set('auth', scoped);
    assert.equal((await fetch(outside)).status, 401);
  }
  const presence = createPresenceAccess(databaseUrl, serviceToken ?? (async () => 'owner'), true, async (url, init) => {
    if (fail) return new Response(null, {status:503});
    if (init?.method === 'PUT') {
      writes++;
      const {access} = JSON.parse(String(init.body));
      if (holdGrant && access.enabled === true) {
        holdGrant = false;
        held.resolve();
        await release.promise;
      }
    } else reads++;
    return fetch(url, init);
  }, Date.now, Boolean(serviceToken));

  const origin = 'https://covo.example';
  const auth = {
    verifyIdToken: async (uid: string) => {
      if (!['Owner', participant, 'Unapproved', 'EmailAccount'].includes(uid)) throw Error('Unknown fixture token');
      return { uid, email: uid.toLowerCase() + '@example.test', email_verified: uid !== 'EmailAccount',
        firebase: { sign_in_provider: uid === 'EmailAccount' ? 'password' : 'google.com' }, auth_time: Math.floor(Date.now() / 1000) };
    },
    deleteUser: async () => undefined,
  } as unknown as Auth;
  const createHandler = () => createSecurityHandler(auth, {
    transaction: work => db.transaction(async tx => {
      const result = await work(tx);
      if (failCommit) throw new Error('Simulated failure before Firestore commit');
      return result;
    }),
  }, origin, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, false, presence);
  let handler = createHandler();
  const call = (uid: string, action: string, value: object) => handler(new Request(origin + '/security/v1/' + action, {
    method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + uid, 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  }));
  const admin = (value: object) => call('Owner', 'platform/access', value);
  const decision = (fields: object) => ({ reason: 'Presence test', requestId: crypto.randomUUID(), ...fields });
  const policy = (uid: string) => db.transaction(tx => tx.read('accountRestrictions/' + uid));
  const readAccount = async (uid: string) => {
    let result: Record<string, any> | null = null;
    await env.withSecurityRulesDisabled(async context => {
      result = (await get(ref(context.database(), 'presenceV2/accounts/' + uid))).val();
    });
    return result as Record<string, any> | null;
  };

  await db.transaction(async tx => {
    tx.set('platformAdmins/Owner', { active: true, permissions: { 'global.registration.manage': true, 'global.accounts.restrict': true } });
  });
  assert.equal((await call('Unapproved', 'registration', {op:'status'})).status, 200);
  assert.deepEqual([reads,writes],[0,0]);
  await assertFails(set(ref(oldDevice,path + '/mode'),'online'));
  for (const uid of [participant, 'EmailAccount']) {
    const pending = await call(uid,'registration',{op:'apply'});
    assert.equal(pending.status,200);
    const submitted = await db.transaction(tx => tx.read('registrationApplications/' + uid));
    const approve = decision({ op:'resolveApplication', uid, enabled:true, at: submitted!.at, ...(uid === 'EmailAccount' && {identityChecked:true}) });
    assert.equal((await admin(approve)).status,204);
    assert.equal((await readAccount(uid))?.access.enabled,true);
    const writesBefore = writes;
    const readsBefore = reads;
    assert.equal((await call(uid,'registration',{op:'status'})).status,200);
    assert.equal(reads - readsBefore,1);
    assert.equal(writes,writesBefore);
  }
  const legacy = 'AlreadyApproved';
  await db.transaction(async tx => { tx.set('registrationAdmissions/' + legacy, {at:Date.now()}); });
  // The current Pages email-verified login uses prepareRegistration rather than status.
  assert.equal((await readAccount(legacy)),null);
  const {createAccountAccessService}=await import('../../security-server/accountAccess');
  const service=createAccountAccessService(db,undefined,undefined,undefined,undefined,presence);
  assert.equal((await service.enter(legacy,'legacy@example.test',{op:'prepareRegistration'})).admitted,true);
  assert.equal((await readAccount(legacy))?.access.enabled,true);
  const emailDevice = env.authenticatedContext('EmailAccount',{email_verified:false}).database();
  const emailMode = 'presenceV2/accounts/EmailAccount/mode';
  await set(ref(emailDevice,emailMode),'online');
  const initialRead = Promise.withResolvers<void>();
  const updates: unknown[] = [];
  const stopRead = onValue(ref(newDevice,emailMode), snapshot => {
    updates.push(snapshot.val());
    initialRead.resolve();
  }, () => initialRead.resolve());
  t.after(stopRead);
  await initialRead.promise;
  assert.deepEqual(updates,['online']);

  await db.transaction(async tx => { tx.set('users_public/' + participant,{displayName:'Test account'}); });
  await set(ref(oldDevice,path + '/mode'),'dnd');
  await onDisconnect(ref(oldDevice,path + '/sessions/' + fast)).remove();
  await set(ref(oldDevice,path + '/sessions/' + fast),true);
  await set(ref(newDevice,path + '/sessions/' + slow),true);

  const ban = decision({ op:'restrict', uid:participant, revision:0, mode:'banned', hours:0 });
  fail = true;
  assert.equal((await admin(ban)).status,503);
  assert.equal(await policy(participant),undefined);
  fail = false;
  const beforeBan = writes;
  failCommit = true;
  assert.equal((await admin(ban)).status,503);
  failCommit = false;
  assert.equal(await policy(participant),undefined);
  assert.equal((await call(participant,'registration',{op:'status'})).status,200);
  await assertFails(set(ref(newDevice,path + '/sessions/' + slow),true));
  assert.equal((await admin(ban)).status,204);
  assert.equal(writes - beforeBan,1);
  assert.deepEqual((await readAccount(participant))?.access, { revision:1, operation:ban.requestId });
  assert.equal((await readAccount(participant))?.sessions,undefined);
  assert.equal((await readAccount(participant))?.mode,'offline');
  const beforeReconnect = [reads,writes];
  goOffline(oldDevice);
  goOnline(oldDevice);
  await assertFails(set(ref(oldDevice,path + '/sessions/' + fast),true));
  await assertFails(set(ref(newDevice,path + '/mode'),'online'));
  await assertFails(get(ref(oldDevice,emailMode)));
  const seenBefore = updates.length;
  await set(ref(emailDevice,emailMode),'dnd');
  await new Promise(resolve => setTimeout(resolve,100));
  assert.equal(updates.length,seenBefore);
  stopRead();
  assert.deepEqual([reads,writes],beforeReconnect);
  const retry = writes;
  assert.equal((await admin(ban)).status,204);
  assert.equal(writes,retry);
  assert.equal((await call(participant,'registration',{op:'status'})).status,200);
  assert.equal(writes,retry);
  const unban = decision({ op:'restrict', uid:participant, revision:1, mode:'active', hours:0 });
  holdGrant = true;
  const stale = admin(unban);
  const timeout = AbortSignal.timeout(5000);
  await Promise.race([held.promise, new Promise((_, reject) =>
    timeout.addEventListener('abort', () => reject(new Error('Grant did not reach RTDB')), {once:true}))]);
  const suspend = decision({ op:'restrict', uid:participant, revision:2, mode:'suspended', hours:1 });
  try { assert.equal((await admin(suspend)).status,204); }
  finally { release.resolve(); }
  assert.equal((await stale).status,204);
  await assertFails(set(ref(newDevice,path + '/sessions/' + slow),true));
  assert.equal((await readAccount(participant))?.access.revision,3);

  // Use a second Worker instance to verify the policy is shared and to keep
  // the intentionally rapid test below production's per-isolate mutation cap.
  handler = createHandler();
  const unblock = decision({ op:'restrict', uid:participant, revision:3, mode:'active', hours:0 });
  assert.equal((await admin(unblock)).status,204);
  assert.equal((await readAccount(participant))?.mode,'dnd');
  await set(ref(newDevice,path + '/sessions/' + slow),true);
  const deleting = await call(participant,'account/deletion',{ op:'start', confirmation:accountDeletionConfirmation });
  assert.equal(deleting.status,200);
  const active: AccountRestrictions = { revision:4, mode:'active', until:0, warning:'', limits:{} };
  await presence.sync(participant,active,unblock.requestId);
  await assertFails(set(ref(oldDevice,path + '/mode'),'online'));
  await assertFails(set(ref(newDevice,path + '/sessions/' + slow),true));
  const retired = await readAccount(participant);
  assert.deepEqual(Object.keys(retired ?? {}),['access']);
  assert.equal(retired?.access.operation,'deleted');
  let step = await deleting.json() as {stage:string;revision:number};
  for (let i = 0; i < 15 && step.stage !== 'complete'; i++) {
    const response = await call(participant,'account/deletion',{op:'advance',revision:step.revision});
    assert.equal(response.status,200);
    step = await response.json() as typeof step;
  }
  assert.equal(step.stage,'complete');
  await presence.sync(participant,active,unblock.requestId);
  goOffline(newDevice);
  goOnline(newDevice);
  await assertFails(set(ref(newDevice,path + '/mode'),'online'));
  assert.deepEqual(await readAccount(participant),retired);

  await db.transaction(async tx => {
    tx.set('users_public/EmailAccount', {displayName:'Mail account'});
  });
  const timed = decision({ op:'restrict', uid:'EmailAccount', revision:0, mode:'suspended', hours:1 });
  assert.equal((await admin(timed)).status,204);
  await assertFails(set(ref(emailDevice,emailMode),'online'));
  await db.transaction(async tx => {
    const current = await tx.read('accountRestrictions/EmailAccount');
    tx.set('accountRestrictions/EmailAccount', { ...current, until:Date.now()-1 });
  });
  assert.equal((await call('EmailAccount','registration',{op:'status'})).status,200);
  assert.equal((await readAccount('EmailAccount'))?.mode,'dnd');
  await set(ref(emailDevice,emailMode),'online');
});
