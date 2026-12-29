import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { restSecurityStore } from '../../security-server/restStore';
import { DM_ATTACHMENT_TTL_SECONDS } from '../../../../src/security/attachmentLimits';

test('isolated Enterprise Rules and the bundled Worker with real local KV', { timeout: 60_000 }, async (t) => {
  const cfg = JSON.parse(await readFile('security-server/wrangler.local.jsonc', 'utf8'));
  const project = cfg.vars.COVO_FIREBASE_PROJECT_ID;
  const firestore = process.env.FIRESTORE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  assert.equal(project, 'demo-covo-rollout');
  assert.equal(firestore, cfg.vars.FIRESTORE_EMULATOR_HOST);
  assert.equal(authHost, cfg.vars.FIREBASE_AUTH_EMULATOR_HOST);
  const app = initializeApp({ projectId: project }, 'covo-rollout');
  t.after(() => deleteApp(app));
  const auth = getAuth(app);
  const store = restSecurityStore({ project, emulatorOrigin: 'http://' + firestore, token: async () => 'owner' });
  async function signIn(uid: string,emailVerified=true) {
    const email = uid.toLowerCase() + '@covo.example.test';
    const password = 'testing-only-rollout-2026-12';
    await auth.createUser({ uid, email, password, emailVerified });
    return passwordToken(email,password);
  }
  async function passwordToken(email:string,password='testing-only-rollout-2026-12'){
    const response = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).idToken as string;
  }
  const [alice, bob, guest] = await Promise.all(['Alice', 'Bob', 'Guest'].map(uid=>signIn(uid)));
  await store.transaction(async (txn) => {
    for(const id of ['Alice','Bob','Guest','Carol','Dave'])txn.set('registrationAdmissions/'+id,{at:1});
    txn.set('dmThreads/Alice__Bob', { participantIds: ['Alice', 'Bob'] });
    txn.set('platformAdmins/Alice', { active: true, permissions: { 'global.audit.read': true, 'global.registration.manage':true } });
    txn.set('platformAdmins/Guest', { active: true, permissions: {} });
    txn.set('platformSecurity/owners', { ownerIds: ['Guest'] });
    txn.set('platformAudit/earlier', { action: 'recoverySupportViewed', at: 100 });
    txn.set('platformAudit/newer', { action: 'registrationChanged', at: 200 });
  });
  const indexes = JSON.parse(await readFile('config/firebase/compat/firestore.indexes.json', 'utf8'));
  assert.deepEqual(indexes.indexes.filter((index: { collectionGroup: string }) => index.collectionGroup === 'platformAudit')
    .map((index: { fields: { fieldPath: string; order: string }[] }) => index.fields.map((field) => [field.fieldPath, field.order])),
  [[['at', 'DESCENDING'], ['__name__', 'DESCENDING']],
    [['action', 'ASCENDING'], ['at', 'DESCENDING'], ['__name__', 'DESCENDING']]]);

  const requireWorker = createRequire(new URL('../../cloudflare-worker/package.json', import.meta.url));
  const { createTestHarness } = requireWorker('wrangler');
  const current = { workers: [{ configPath: './security-server/wrangler.local.jsonc' }] };
  const runtime = createTestHarness(current);
  t.after(() => runtime.close());
  await runtime.listen();
  const call = (path: string, token: string, options?: RequestInit) => runtime.fetch(
    'http://security.local/security/v1/' + path, {
      ...options, headers: { Authorization: 'Bearer ' + token, Origin: cfg.vars.COVO_APP_ORIGIN, ...options?.headers },
    });

  // No subscription or provider request leaves the local test runtime.
  const push = (data:object) => call('push',alice,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  const pushKey = await push({op:'key'});
  assert.equal(pushKey.status,200);
  assert.equal((await pushKey.json() as {key:string}).key.length,87);
  assert.equal((await push({op:'read',events:[crypto.randomUUID()]})).status,204);
  assert.equal((await push({op:'read',events:['invalid']})).status,400);

  const applicant=await signIn('Applicant');
  const post=(path:string,token:string,body:object)=>call(path,token,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const status=async()=>await (await post('registration',applicant,{op:'status'})).json() as {requested:boolean;admitted:boolean};
  assert.equal((await status()).requested,true);
  assert.equal((await status()).admitted,false);
  const queue=await (await post('platform/access',alice,{op:'settings'})).json() as {applications:{uid:string;at:number}[]};
  assert.equal(queue.applications.length,1);
  assert.equal(queue.applications[0].uid,'Applicant');
  const permit={op:'resolveApplication',enabled:true,uid:'Applicant',at:queue.applications[0].at,requestId:crypto.randomUUID(),reason:'local rollout'};
  assert.equal((await post('platform/access',applicant,permit)).status,403);
  assert.equal((await post('platform/access',alice,permit)).status,204);
  assert.equal((await status()).admitted,true);

  const firestorePath = 'http://' + firestore + '/v1/projects/' + project + '/databases/(default)/documents/';
  assert.equal((await fetch(firestorePath + 'platformAudit/earlier', { headers: { Authorization: 'Bearer ' + alice } })).status, 403);
  const audit = await call('platform/audit', alice);
  assert.equal(audit.status, 200, await audit.clone().text());
  assert.deepEqual((await audit.json()).entries.map(({ id }: { id: string }) => id), [permit.requestId,'newer', 'earlier']);
  const filtered = await call('platform/audit?action=recoverySupportViewed', alice);
  assert.equal(filtered.status, 200);
  assert.deepEqual((await filtered.json()).entries.map(({ id }: { id: string }) => id), ['earlier']);
  assert.equal((await call('platform/audit', bob)).status, 403);
  const access = 'platform/servers?control=1&access=1';
  const allowed = await call(access, alice);
  assert.equal(allowed.status, 204);
  assert.equal(await allowed.text(), '');
  const denied = await call(access, bob);
  assert.equal(denied.status, 200);
  assert.deepEqual(await denied.json(), { allowed: false });
  assert.equal((await call('platform/servers?control=1', bob)).status, 403);
  assert.equal((await call(access, guest)).status, 204);
  assert.equal((await call(access + '&after=test', alice)).status, 400);

  let manual=await signIn('Manual',false);
  const reg=async(op:string)=>await (await post('registration',manual,{op})).json() as {requested:boolean;admitted:boolean};
  const profile=async()=>fetch(firestorePath+'users_public/Manual',{headers:{Authorization:'Bearer '+manual}});
  assert.equal((await reg('status')).requested,false);
  assert.equal((await reg('apply')).requested,true);
  assert.equal((await reg('status')).admitted,false);
  assert.equal((await profile()).status,403);
  assert.equal((await pushManual()).status,403);
  assert.equal((await call('lifecycle',manual)).status,403);
  function pushManual(){return post('push',manual,{op:'read',events:[crypto.randomUUID()]});}
  const list=await (await post('platform/access',alice,{op:'settings'})).json() as {applications:{uid:string;at:number;unverified:boolean}[]};
  const request=list.applications[0];
  assert.equal(request.uid,'Manual');assert.equal(request.unverified,true);
  const grant={...permit,uid:request.uid,at:request.at,requestId:crypto.randomUUID()};
  assert.equal((await post('platform/access',alice,grant)).status,400);
  assert.equal((await post('platform/access',alice,{...grant,identityChecked:true})).status,204);
  assert.equal((await profile()).status,404);
  assert.equal((await pushManual()).status,204);
  const client=await import('firebase/app');
  const login=await import('firebase/auth');
  const storage=await import('firebase/firestore');
  const {createDeviceVault}=await import('../../../../src/crypto/deviceKeys');
  const {createFirestoreDeviceDirectory}=await import('../../../../src/services/firestoreDeviceDirectory');
  const web=client.initializeApp({projectId:project,apiKey:'local'},'manual-device');
  t.after(()=>client.deleteApp(web));
  const session=login.initializeAuth(web,{persistence:login.inMemoryPersistence});
  login.connectAuthEmulator(session,'http://'+authHost,{disableWarnings:true});
  const database=storage.getFirestore(web);
  storage.connectFirestoreEmulator(database,'127.0.0.1',Number(firestore!.split(':')[1]));
  await login.signInWithEmailAndPassword(session,'manual@covo.example.test','testing-only-rollout-2026-12');
  const directory=createFirestoreDeviceDirectory(database,'Manual',()=>session.currentUser?.uid==='Manual');
  const {publicKeys}=await createDeviceVault('Manual','local-only-device-passphrase');
  await directory.registerFirst(publicKeys);
  assert.equal((await directory.read())?.deviceId,publicKeys.deviceId);
  const response=await call('lifecycle',manual);
  assert.equal(response.status,200);
  assert.equal((await response.json() as any).state.activeDeviceId,publicKeys.deviceId);
  assert.equal((await auth.getUser('Manual')).emailVerified,false);
  manual=await passwordToken('manual@covo.example.test');
  assert.equal((await reg('status')).admitted,true);
  const custom=await auth.createCustomToken('Manual',{covoDevice:'1234567890123456789012'});
  const exchange=await fetch('http://'+authHost+'/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=local',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:custom,returnSecureToken:true}),
  });
  assert.equal(exchange.status,200);
  manual=(await exchange.json()).idToken;
  assert.equal((await profile()).status,404);
  await auth.updateUser('Manual',{email:'changed@covo.example.test',emailVerified:false});
  manual=await passwordToken('changed@covo.example.test');
  assert.equal((await profile()).status,403);
  assert.equal((await pushManual()).status,403);
  assert.equal((await call('lifecycle',manual)).status,403);
  assert.equal((await post('registration',manual,{op:'status'})).status,403);

  const payload = crypto.getRandomValues(new Uint8Array(64));
  const upload = () => call('attachments/Alice__Bob', alice, { method: 'POST', body: payload, headers: {
    'Content-Type': 'application/octet-stream', 'Content-Length': String(payload.byteLength),
  } });
  const uploaded = await upload();
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const { id, expiresAt } = await uploaded.json();
  const key = 'Alice__Bob/' + id;
  const attachment = 'attachments/' + key;
  const { COVO_DM_ATTACHMENTS: kv } = await runtime.getWorker().getEnv();
  const { keys: [entry] } = await kv.list();
  assert.equal(entry.name, key);
  assert.equal(entry.expiration * 1000, expiresAt);
  assert.equal(entry.metadata.storedAt + DM_ATTACHMENT_TTL_SECONDS * 1000, expiresAt);
  const download = await call(attachment, bob);
  assert.equal(download.status, 200);
  assert.deepEqual(new Uint8Array(await download.arrayBuffer()), payload);
  assert.equal((await call(attachment, guest)).status, 403);
  await store.transaction(async (txn) => {
    txn.set('users_private/Bob/blocked/Alice', { uid: 'Alice' });
    txn.set('platformAdmins/Alice', { active: false });
  });
  assert.equal((await upload()).status, 403);
  assert.deepEqual(await (await call(access, alice)).json(), { allowed: false });
  assert.equal((await call('platform/audit', alice)).status, 403);
  assert.equal((await kv.list()).keys.length, 1);
  // Real Worker, authenticated device claims and transactional Firestore clean-up.
  const duo = ['Carol', 'Dave'];
  const devices = ['C'.repeat(22), 'D'.repeat(22)];
  const logins = await Promise.all(duo.map(async (user, index) => {
    await signIn(user);
    await auth.setCustomUserClaims(user, { covoDevice: devices[index] });
    const res = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.toLowerCase() + '@covo.example.test', password: 'testing-only-rollout-2026-12', returnSecureToken: true }),
    });
    return (await res.json()).idToken;
  }));
  const old = Date.now() - 8 * 86400000;
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID());
  const root = 'dmThreads/Carol__Dave';
  const room = 'servers/Retain/channels/chat/mls/state';
  const msg = root + '/encryptedMessages/';
  const event = room + '/events/';
  await store.transaction(async txn => {
    txn.set(root, { participantIds: duo });
    txn.set('servers/Retain', { ownerId: duo[0] });
    txn.set('servers/Retain/channels/chat', { type: 'text' });
    duo.forEach((uid,i) => {
      txn.set('deviceLifecycle/' + uid, { activeDeviceId: devices[i], devices: { [devices[i]]: { revoked: false } } });
      txn.set('servers/Retain/members/' + uid, { uid });
    });
    txn.set(room, { roster: duo.map((uid,i) => ({ uid, device: devices[i], packageId: uid, since: 0 })),
      seq: 103, revision: 1, epoch: 1, closed: false, bans: [], removals: [], joins: [] });
    ids.forEach((key,i) => {
      txn.set(msg + key, { id: key, sender: duo[0], recipient: duo[1], messageType: i === 1 ? 0 : 1, createdAt: new Date(i === 2 ? Date.now() : old) });
      txn.set(event + key, { id: key, kind: i === 1 ? 'commit' : 'message', confirmedAt: i === 2 ? Date.now() : old, seq: i + 1 });
    });
  });
  const submit = async (group: boolean, token: string) => {
    const body = JSON.stringify(group ? { op: 'retention', ids } : ids);
    const start = performance.now();
    const response = await call(group ? 'mls/Retain/chat' : 'retention/Carol__Dave', token,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    t.diagnostic(JSON.stringify({ history: group ? 'MLS' : 'DM', status: response.status,
      requestBytes: Buffer.byteLength(body), responseBytes: (await response.clone().arrayBuffer()).byteLength,
      elapsedMs: Math.round(performance.now() - start) }));
    return response;
  };
  const checkRows = (prefix: string) => store.transaction(async txn =>
    Promise.all(ids.map(async id => Boolean(await txn.read(prefix + id)))));
  for (const group of [false,true]) {
    const prefix = group ? event : msg;
    assert.equal((await submit(group, alice)).status, 403);
    assert.equal((await submit(group, logins[0])).status, 204);
    assert.deepEqual(await checkRows(prefix), [true, true, true]);
    if (!group) {
      const deferred = await submit(false, logins[1]);
      assert.equal(deferred.status, 202);
      assert.deepEqual(await checkRows(prefix), [true, true, true]);
      await store.transaction(async txn => {
        for (let n = 0; n < 100; n++) txn.set(msg + 'new' + n, { createdAt: new Date() });
      });
    }
    const accepted = await submit(group, logins[1]);
    assert.equal(accepted.status, 204, await accepted.clone().text());
    assert.deepEqual(await checkRows(prefix), [false, true, true]);
  }
  const archive = process.env.COVO_ARCHIVED_CLIENT;
  if (archive) {
    const { durable_objects: _durables, migrations: _migrations, ...legacyConfig } = cfg;
    await runtime.update({ workers: [{ config: { ...legacyConfig, main: resolve(archive, 'security-server/worker.ts') } }] });
    assert.equal((await call('platform/audit', alice)).status, 404);
    assert.equal((await call(attachment, bob)).status, 200);
    await runtime.update(current);
    assert.equal((await call('platform/audit', alice)).status, 403);
    const restored = await call(attachment, bob);
    assert.equal(restored.status, 200);
    assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), payload);
    t.diagnostic('Rolling back the Worker removes the audit route; both releases retain the same KV object. Restoring the current Worker still enforces grant revocation.');
  }
});

test('both sign-in methods keep the same UID and a conflicting link cannot merge accounts', async t=>{
  const host=process.env.FIREBASE_AUTH_EMULATOR_HOST!;
  assert.match(host,/^127[.]0[.]0[.]1:[0-9]+$/);
  const appSdk=await import('firebase/app');
  const sdk=await import('firebase/auth');
  const app=appSdk.initializeApp({projectId:'demo-covo-rollout',apiKey:'local'},'methods');
  t.after(()=>appSdk.deleteApp(app));
  const auth=sdk.initializeAuth(app,{persistence:sdk.inMemoryPersistence});
  sdk.connectAuthEmulator(auth,'http://'+host,{disableWarnings:true});
  const pw='test-only-local-passphrase';
  const google=(email:string)=>sdk.GoogleAuthProvider.credential(JSON.stringify({sub:'local-'+email,email,email_verified:true}));
  const first='google-first@example.test';
  const second='password-first@example.test';
  const a=(await sdk.signInWithCredential(auth,google(first))).user;
  const uid=a.uid;
  await sdk.signOut(auth);
  await assert.rejects(sdk.createUserWithEmailAndPassword(auth,first,pw),{code:'auth/email-already-in-use'});
  assert.equal(Boolean(auth.currentUser),false);
  const reopened=(await sdk.signInWithCredential(auth,google(first))).user;
  assert.equal(reopened.uid,uid);
  await sdk.reauthenticateWithCredential(reopened,google(first));
  await sdk.updatePassword(reopened,pw);
  assert.ok(reopened.providerData.some(p=>p.providerId==='password'));
  assert.equal(reopened.emailVerified,true);
  await sdk.signOut(auth);
  assert.equal((await sdk.signInWithEmailAndPassword(auth,first,pw)).user.uid,uid);
  await sdk.signOut(auth);
  const b=(await sdk.createUserWithEmailAndPassword(auth,second,pw)).user;
  assert.notEqual(uid,b.uid);
  await assert.rejects(sdk.reauthenticateWithCredential(b,sdk.EmailAuthProvider.credential(second,'incorrect')));
  await sdk.reauthenticateWithCredential(b,sdk.EmailAuthProvider.credential(second,pw));
  await assert.rejects(sdk.linkWithCredential(b,google(first)));
  assert.equal(auth.currentUser?.uid,b.uid);
  await sdk.linkWithCredential(b,google(second));
  assert.deepEqual(b.providerData.map(p=>p.providerId).sort(),['google.com','password']);
  await sdk.signOut(auth);
  assert.equal((await sdk.signInWithCredential(auth,google(second))).user.uid,b.uid);
  await sdk.signOut(auth);
  assert.equal((await sdk.signInWithEmailAndPassword(auth,second,pw)).user.uid,b.uid);
});
