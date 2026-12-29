import { encodeSecureMessageAction, readSecureMessageActions } from '../../../src/utils/secureMessageActions';
import { DEFAULT_MEMBER_PERMISSIONS } from '../../../src/utils/covoModel';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test, { after, before } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { get, ref, set } from 'firebase/database';
import { restSecurityStore } from '../security-server/restStore';
import { firestoreSecurityStore } from '../security-server/store';
import type { Firestore as AdminFirestore } from 'firebase-admin/firestore';
import { createDeviceVault } from '../../../src/crypto/deviceKeys';
import { createFirestoreDeviceDirectory } from '../../../src/services/firestoreDeviceDirectory';
import { orderBy, documentId, where, Bytes, arrayRemove, arrayUnion, collection, deleteDoc, doc, getDoc, getDocs, increment, limit, query, serverTimestamp, setDoc, Timestamp, updateDoc, writeBatch, type Firestore } from 'firebase/firestore';

const projectId = 'demo-covo-rules';
function securityStore(db: AdminFirestore) {
  if (process.env.COVO_TEST_REST_STORE !== '1') return firestoreSecurityStore(db);
  const host = process.env.FIRESTORE_EMULATOR_HOST ?? '';
  assert.match(host, /^127\.0\.0\.1:\d+$/);
  return restSecurityStore({ project: projectId, token: async () => 'owner', emulatorOrigin: 'http://' + host });
}

const serverId = 'server-a';
const threadId = 'Alice__Bob';
const inviteCode = 'covo-local-test';
const serverMessagePath = `servers/${serverId}/channels/general/messages/legacy`;
const dmMessagePath = `dmThreads/${threadId}/messages/legacy`;
let env: RulesTestEnvironment;

function legacyMessage(channelId: string) {
  return { id: 'legacy', channelId, authorId: 'Alice', content: '履歴', pinned: false, edited: false, createdAt: Timestamp.fromMillis(1000) };
}

function verified(uid: string) {
  return env.authenticatedContext(uid, { email_verified: true }).firestore();
}

test('read receipts accept only a participant marking their own read and hide the list from other accounts', { timeout: 20000 }, async () => {
  const message = '00000000-0000-0000-0000-000000000036';
  const channel = 'servers/' + serverId + '/channels/read-receipt-thread';
  const dm = 'dmThreads/' + threadId;
  const group = channel + '/mls/state';
  const roster = (uid: string) => ({
    revision: 0, activeEpoch: 0, activeDeviceId: uid + '-device', mlsOriginalDevice: true,
    devices: { [uid + '-device']: { revoked: false } },
  });
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, dm, 'encryptedMessages', message), { sender: 'Alice', recipient: 'Bob' }),
      setDoc(doc(db, channel), { type: 'text', parentId: 'read-receipt-main' }),
      setDoc(doc(db, 'servers', serverId, 'channels', 'read-receipt-main'), { type: 'text', accessRoleId: 'readers' }),
      setDoc(doc(db, 'servers', serverId, 'members', 'Bob'), { roleIds: ['readers'], joinedAt: Timestamp.fromMillis(2000) }),
      setDoc(doc(db, group), { bans: [] }),
      setDoc(doc(db, channel, 'mls', 'receiptAccess'), {delivery:{'Alice:Alice-device':1000,'Bob:Bob-device':2000}}),
      setDoc(doc(db, group, 'events', message), { author: 'Alice', kind: 'message' }),
      ...['Alice', 'Bob', 'Carol'].map(uid => setDoc(doc(db, 'deviceLifecycle', uid), roster(uid))),
    ]);
  });
  const receipt = (db: ReturnType<typeof verified>, root: string, id = message) => doc(db, root, 'readReceipts', id);
  const groupDb = (uid: string) => env.authenticatedContext(uid, { email_verified: true, covoDevice: uid + '-device' }).firestore();
  for (const [root, client] of [[dm, verified], [group, groupDb]] as const) {
    const mark = receipt(client('Bob'), root);
    const author = receipt(client('Alice'), root);
    await assertFails(setDoc(mark, { readers: arrayUnion('Carol') }, { merge: true }));
    await assertFails(setDoc(author, { readers: arrayUnion('Alice') }, { merge: true }));
    await assertFails(setDoc(receipt(client('Bob'), root, '00000000-0000-0000-0000-000000000037'), { readers: ['Bob'] }));
    await assertSucceeds(setDoc(mark, { readers: arrayUnion('Bob') }, { merge: true }));
    await assertSucceeds(setDoc(mark, { readers: arrayUnion('Bob') }, { merge: true }));
    assert.deepEqual((await assertSucceeds(getDoc(author))).data()?.readers, ['Bob']);
    const feed=(db:ReturnType<typeof verified>, owner:string)=>query(collection(db, root, 'readReceipts'),where('author','==',owner),orderBy('markedAt','desc'),limit(1));
    await assertFails(setDoc(mark,{readers:['Bob'],author:'Carol',markedAt:serverTimestamp()}));
    await assertFails(setDoc(mark,{readers:['Bob'],author:'Alice',markedAt:Timestamp.fromMillis(1)}));
    await assertSucceeds(setDoc(mark,{readers:arrayUnion('Bob'),author:'Alice',markedAt:serverTimestamp()},{merge:true}));
    await assertSucceeds(setDoc(mark,{readers:arrayUnion('Bob')},{merge:true}));
    assert.equal((await assertSucceeds(getDocs(feed(client('Alice'),'Alice')))).docs[0].id,message);
    await assertFails(getDocs(feed(client('Bob'),'Alice')));
    if (root === group) {
      await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(),channel,'mls','receiptAccess'),{delivery:{}}));
      await assertFails(getDocs(feed(client('Alice'),'Alice')));
      await assertFails(getDoc(author));
      await assertFails(setDoc(mark, { readers: arrayUnion('Bob') }, { merge: true }));
      await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(),channel,'mls','receiptAccess'),
        {delivery:{'Alice:Alice-device':1000,'Bob:Bob-device':2000}}));
    }
    await assertFails(getDocs(query(collection(client('Alice'),root,'readReceipts'),limit(1))));
    await assertFails(setDoc(mark,{readers:['Bob']}));
    await assertFails(getDocs(query(collection(client('Alice'),root,'readReceipts'),where('author','==','Alice'),limit(2))));
    await assertFails(getDoc(mark));
    await assertFails(getDoc(receipt(client('Carol'), root)));
  }
  await env.withSecurityRulesDisabled(async context =>
    updateDoc(doc(context.firestore(), 'servers', serverId, 'members', 'Bob'), { roleIds: [] }));
  await assertFails(getDocs(query(collection(groupDb('Bob'),group,'readReceipts'),where('author','==','Bob'),limit(1))));
  await assertFails(setDoc(receipt(groupDb('Bob'), group), { readers: arrayUnion('Bob') }, { merge: true }));
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await Promise.all([
      deleteDoc(doc(db, 'deviceLifecycle', 'Alice')),
      deleteDoc(doc(db, 'deviceLifecycle', 'Bob')),
      deleteDoc(doc(db, 'deviceLifecycle', 'Carol')),
      deleteDoc(doc(db, 'servers', serverId, 'members', 'Bob')),
      deleteDoc(doc(db, 'servers', serverId, 'channels', 'read-receipt-main')),
      deleteDoc(doc(db, channel)),
      deleteDoc(doc(db, channel, 'mls', 'receiptAccess')),
      deleteDoc(doc(db, group)),
      deleteDoc(doc(db, group, 'events', message)),
      deleteDoc(doc(db, group, 'readReceipts', message)),
      deleteDoc(doc(db, dm, 'encryptedMessages', message)),
      deleteDoc(doc(db, dm, 'readReceipts', message)),
    ]);
  });
});

test('session cutoff prevents further encrypted DM delivery and accepts a new login', { timeout: 20000 }, async (t) => {
  const uid = 'SessionCutoffAlice', peer = 'SessionCutoffBob', id = 'test-device';
  const root = 'dmThreads/' + uid + '__' + peer;
  const row = '00000000-0000-0000-0000-000000000003';
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all([
      setDoc(doc(db, 'registrationAdmissions', uid), { at: 1 }),
      setDoc(doc(db, 'registrationAdmissions', peer), { at: 1 }),
      setDoc(doc(db, root), { participantIds: [uid, peer] }),
      setDoc(doc(db, 'deviceLifecycle', uid), {
        revision: 0, activeEpoch: 0, activeDeviceId: id, mlsOriginalDevice: true,
        deliveryDevices: [id], devices: { [id]: { revoked: false } },
      }),
      setDoc(doc(db, root, 'encryptedMessages', row), { id: row }),
      setDoc(doc(db, root, 'linkedMessages', row), { id: row }),
      setDoc(doc(db, root, 'messages', 'legacy'), { ...legacyMessage(root.split('/')[1]), authorId: uid }),
    ]);
  });
  const { onSnapshot } = await import('firebase/firestore');
  function watch(kind: string, max: number, claims: object) {
    const client = env.authenticatedContext(uid, { email_verified: true, ...claims }).firestore();
    const inbox = query(collection(client, root, kind), limit(max));
    let ready!: () => void;
    let openFailed!: (reason: Error) => void;
    let failed!: (code: string) => void;
    const opened = new Promise<void>((resolve, reject) => { ready = resolve; openFailed = reject; });
    const denied = new Promise<string>(resolve => { failed = resolve; });
    let leakedEvent = false;
    t.after(onSnapshot(inbox, { includeMetadataChanges: true }, (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      if (snapshot.docs.some(doc => doc.data().afterCutoff)) leakedEvent = true;
      if (snapshot.docs.some(doc => doc.id === row)) ready();
    }, error => { openFailed(error); failed(error.code); }));
    return { client, opened, denied, leaked: () => leakedEvent };
  }
  const legacy = watch('encryptedMessages', 100, { auth_time: 11 });
  const linked = watch('linkedMessages', 40, { auth_time: 12, covoDevice: id, covoRoster: 0 });
  async function within<T>(step: Promise<T>, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([step, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(label)), 5000);
      })]);
    } finally { clearTimeout(timer); }
  }
  await Promise.all([within(legacy.opened, 'Legacy inbox before cutoff'), within(linked.opened, 'Linked inbox before cutoff')]);
  await env.withSecurityRulesDisabled(async (context) =>
    setDoc(doc(context.firestore(), 'accountRestrictions', uid), { mode: 'active', sessionsRevokedThrough: 11 }));
  await assertFails(deleteDoc(doc(legacy.client, root, 'messages', 'legacy')));
  await assertFails(getDoc(doc(legacy.client, root, 'encryptedMessages', row)));
  await assertFails(getDoc(doc(linked.client, root, 'linkedMessages', row)));
  // The emulator reevaluates watches when a result changes or the client
  // reconnects. Production also reevaluates when a Rules dependency changes.
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await Promise.all(['encryptedMessages', 'linkedMessages'].map(kind =>
      updateDoc(doc(db, root, kind, row), { afterCutoff: true })));
  });
  assert.deepEqual(await Promise.all([within(legacy.denied, 'Legacy listener after cutoff'),
    within(linked.denied, 'Linked listener after cutoff')]), ['permission-denied', 'permission-denied']);
  assert.equal(legacy.leaked() || linked.leaked(), false);
  const fresh = env.authenticatedContext(uid, { email_verified: true, auth_time: 12 }).firestore();
  await assertSucceeds(getDoc(doc(fresh, root, 'encryptedMessages', row)));
  const freshLinked = env.authenticatedContext(uid, { email_verified: true, auth_time: 13, covoLoginAt: 12, covoDevice: id, covoRoster: 0 }).firestore();
  await assertSucceeds(getDoc(doc(freshLinked, root, 'linkedMessages', row)));
});

before(async () => {
  // The RTDB Node WebSocket client ignores NO_PROXY. This test only uses loopback.
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/);
  assert.match(process.env.FIREBASE_DATABASE_EMULATOR_HOST ?? '', /^127\.0\.0\.1:\d+$/);
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) {
    delete process.env[name];
  }
  env = await initializeTestEnvironment({
    projectId,
    firestore: { rules: readFileSync('config/firebase/compat/firestore.rules', 'utf8') },
    database: { rules: readFileSync('config/firebase/compat/database.rules.json', 'utf8') },
  });
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const approved='registered-user first-device other-user RestartUsergoogle RestartUserpassword DeliveryA DeliveryB LinkedOwner LinkedPeer MlsOwner MlsLeaver MlsBanned MlsOffline MlsLost ReportVisitor ReportBob ReportOperator Alice Bob Carol Dana InviteLimitUser QuotaOwner QuotaOutsider Owner Ordinary Moderator OlmAlice OlmBob Other LifecycleUser LifecyclePeer MlsNonMember PlatformGovernance GovernanceSpare PlatformModerator AuditReader SuspensionOwner SuspensionMember SuspensionJoiner SuspensionStaff DeletionOwner DeletionMember DeletionOperator HttpMember ReportAlice RegistrationOperator SafetyOperator OpsTester OpsVisitor OpsManager OpsTestPeer DeletionFixture DeletionPeer';
    await Promise.all(approved.split(' ').map(id=>setDoc(doc(db,'registrationAdmissions',id),{at:1})));
    await Promise.all([
      setDoc(doc(db, 'servers', serverId), {
        id: serverId, name: 'Covo テスト', shortName: 'CT', accentColor: '#006655', description: '',
        ownerId: 'Alice', memberCount: 1, createdAt: Timestamp.fromMillis(1000), updatedAt: Timestamp.fromMillis(1000),
      }),
      setDoc(doc(db, 'servers', serverId, 'members', 'Alice'), { uid: 'Alice', role: 'owner', joinedAt: Timestamp.fromMillis(1000) }),
      setDoc(doc(db, 'invites', inviteCode), {
        code: inviteCode, serverId, serverName: 'Covo テスト', serverShortName: 'CT', serverAccentColor: '#006655',
        createdBy: 'Alice', usedCount: 0, createdAt: Timestamp.now(),
      }),
      setDoc(doc(db, 'servers', serverId, 'channels', 'general'), { type: 'text' }),
      setDoc(doc(db, serverMessagePath), legacyMessage('general')),
      setDoc(doc(db, 'dmThreads', threadId), {
        id: threadId, participantIds: ['Alice', 'Bob'], lastMessageText: '旧プレビュー', lastMessageSenderId: 'Alice',
        createdAt: Timestamp.fromMillis(1000), updatedAt: Timestamp.fromMillis(1000),
      }),
      setDoc(doc(db, dmMessagePath), legacyMessage(threadId)),
      set(ref(context.database(), 'messages/servers/server-a/general/legacy'), { content: '旧 RTDB 履歴' }),
    ]);
  });
});

after(async () => { await env?.cleanup(); });

test('Firestore legacy history is readable only to members or DM participants', async () => {
  assert.equal((await assertSucceeds(getDoc(doc(verified('Alice'), serverMessagePath)))).data()?.content, '履歴');
  await assertFails(getDoc(doc(verified('Carol'), serverMessagePath)));
  await assertSucceeds(getDoc(doc(verified('Bob'), dmMessagePath)));
  await assertFails(getDoc(doc(verified('Carol'), dmMessagePath)));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), dmMessagePath)));
});

test('Firestore phase 0 blocks new bodies, content edits, and DM previews', async () => {
  const db = verified('Alice');
  for (const [messagePath, channelId] of [[serverMessagePath, 'general'], [dmMessagePath, threadId]]) {
    const newPath = messagePath.replace(/legacy$/, 'fresh');
    await assertFails(setDoc(doc(db, newPath), { ...legacyMessage(channelId), id: 'fresh', createdAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, messagePath), { content: '編集', edited: true, editedAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(doc(db, messagePath), { pinned: true }));
  }
  await assertFails(updateDoc(doc(db, 'dmThreads', threadId), { lastMessageText: '本文', updatedAt: serverTimestamp() }));
  const newThreadId = 'Alice__Dana';
  await assertSucceeds(setDoc(doc(db, 'dmThreads', newThreadId), {
    id: newThreadId, participantIds: ['Alice', 'Dana'], lastMessageText: '', lastMessageSenderId: '',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  }));
});

test('Firestore accepts a verified member joining atomically with a valid invite', async () => {
  const db = verified('Bob');
  const invite = doc(db, 'invites', inviteCode);
  const member = doc(db, 'servers', serverId, 'members', 'Bob');
  const join = doc(db, 'users_private', 'Bob', 'joinedServers', serverId);
  await assertSucceeds(getDoc(invite));
  await assertFails(setDoc(member, { uid: 'Bob', role: 'member', joinedAt: serverTimestamp() }));
  await assertFails(updateDoc(invite, { usedCount: increment(1) }));
  const batch = writeBatch(db);
  batch.set(member, { uid: 'Bob', role: 'member', mlsMembershipVersion: 1, joinedAt: serverTimestamp() });
  batch.set(join, { serverId, role: 'member', inviteCode, joinedAt: serverTimestamp() });
  batch.update(doc(db, 'servers', serverId), { memberCount: increment(1), updatedAt: serverTimestamp() });
  batch.update(invite, { usedCount: increment(1) });
  await assertSucceeds(batch.commit());
  await assertSucceeds(getDoc(doc(db, serverMessagePath)));
  await assertFails(getDoc(doc(verified('Carol'), join.path)));
});

test('bundle watches require specific IDs and reject enumeration',async()=>{
  const bundles=collection(verified('Alice'),'olmBundles');
  await assertFails(getDocs(bundles));
  await assertFails(getDocs(query(bundles,limit(29))));
  await assertFails(getDocs(query(bundles,where(documentId(),'>','A'),limit(5))));
  await assertFails(getDocs(query(bundles,where(documentId(),'in',['Bob','bad.id']),limit(2))));
  await assertSucceeds(getDocs(query(bundles,where(documentId(),'in',Array.from({length:29},(_,i)=>'Peer'+i)),limit(29))));
});

test('30 members includes owner and simultaneous invites consume one last slot', async () => {
  const root='servers/thirty', code='final-slot';
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore(), batch=writeBatch(db);
    batch.set(doc(db,root),{...(await getDoc(doc(db,'servers',serverId))).data(),id:'thirty',memberCount:29});
    batch.set(doc(db,'invites',code),{code,serverId:'thirty',serverName:'Test',serverShortName:'T',
      serverAccentColor:'#006655',createdBy:'Alice',usedCount:28,maxUses:29,createdAt:Timestamp.now()});
    for(let i=0;i<29;i++){
      const uid=i?'person'+i:'Alice';
      batch.set(doc(db,root,'members',uid),{uid,role:i?'member':'owner',joinedAt:Timestamp.now()});
    }
    await batch.commit();
  });
  function join(uid:string){
    const db=verified(uid),batch=writeBatch(db);
    batch.set(doc(db,root,'members',uid),{uid,role:'member',mlsMembershipVersion:1,joinedAt:serverTimestamp()});
    batch.set(doc(db,'users_private',uid,'joinedServers','thirty'),{serverId:'thirty',role:'member',inviteCode:code,joinedAt:serverTimestamp()});
    batch.update(doc(db,root),{memberCount:increment(1),updatedAt:serverTimestamp()});
    batch.update(doc(db,'invites',code),{usedCount:increment(1)});
    return batch.commit();
  }
  const results=await Promise.allSettled(['Bob','Dana'].map(join));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await assertFails(join('Carol'));
  await env.withSecurityRulesDisabled(async context=>{
    const db=context.firestore();
    assert.equal((await getDoc(doc(db,root))).data()?.memberCount,30);
    assert.equal((await getDoc(doc(db,'invites',code))).data()?.usedCount,29);
  });
});

test('invites reject expired links and links that have reached their use cap', async () => {
  const uid = 'InviteLimitUser';
  async function seed(code: string, usedCount: number, createdAt: Timestamp) {
    await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), 'invites', code), {
      code, serverId, serverName: 'Covo テスト', serverShortName: 'CT', serverAccentColor: '#006655',
      createdBy: 'Alice', usedCount, createdAt,
    }));
  }
  await seed('invite-older', 0, Timestamp.fromMillis(Date.now() - 8 * 86400000));
  await seed('invite-at-cap', 25, Timestamp.now());
  for (const code of ['invite-older', 'invite-at-cap']) {
    const db = verified(uid);
    const batch = writeBatch(db);
    batch.set(doc(db, 'servers', serverId, 'members', uid), { uid, role: 'member', mlsMembershipVersion: 1, joinedAt: serverTimestamp() });
    batch.set(doc(db, 'users_private', uid, 'joinedServers', serverId), { serverId, role: 'member', inviteCode: code, joinedAt: serverTimestamp() });
    batch.update(doc(db, 'servers', serverId), { memberCount: increment(1), updatedAt: serverTimestamp() });
    batch.update(doc(db, 'invites', code), { usedCount: increment(1) });
    await assertFails(batch.commit());
  }
});

test('server ownership admits three servers and releases a slot only with deletion', async () => {
  const uid = 'QuotaOwner';
  const db = verified(uid);
  const ledger = doc(db, 'serverOwnership', uid);
  const guild = (id: string) => doc(db, 'servers', id);
  const member = (id: string) => doc(db, 'servers', id, 'members', uid);
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), 'serverOwnership', uid), { serverIds: [], changedServer: '' }));
  const add = (id: string, reserve = true) => {
    const batch = writeBatch(db);
    if (reserve) batch.update(ledger, { serverIds: arrayUnion(id), changedServer: id });
    batch.set(guild(id), { id, name: 'Quota test', shortName: 'QT', accentColor: '#354961', description: '',
      ownerId: uid, memberCount: 1, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    batch.set(member(id), { uid, role: 'owner', joinedAt: serverTimestamp() });
    batch.set(doc(db, 'users_private', uid, 'joinedServers', id), { serverId: id, role: 'owner', joinedAt: serverTimestamp() });
    batch.set(doc(db, 'servers', id, 'channels', 'general'), {
      id: 'general', serverId: id, name: '一般', topic: '', type: 'text', createdBy: uid, createdAt: serverTimestamp(),
    });
    return batch.commit();
  };
  await assertFails(add('quota-unreserved', false));
  await assertSucceeds(add('quota-one'));
  await assertSucceeds(add('quota-two'));
  const simultaneous = await Promise.allSettled([add('quota-three-a'), add('quota-three-b')]);
  assert.equal(simultaneous.filter((result) => result.status === 'fulfilled').length, 1);
  await assertFails(updateDoc(ledger, { serverIds: arrayRemove('quota-one'), changedServer: 'quota-one' }));
  await assertFails(deleteDoc(guild('quota-one')));
  await updateDoc(guild('quota-one'), { deleting: true, updatedAt: serverTimestamp() });
  const remove = writeBatch(db);
  remove.set(doc(db, 'retiredServers', 'quota-one'), { deletedAt: serverTimestamp() });
  remove.delete(guild('quota-one'));
  remove.delete(member('quota-one'));
  remove.update(ledger, { serverIds: arrayRemove('quota-one'), changedServer: 'quota-one' });
  await assertSucceeds(remove.commit());
  await assertFails(add('quota-one'));
  await assertSucceeds(add('quota-replacement'));
  await assertFails(getDoc(doc(verified('QuotaOutsider'), ledger.path)));
});

test('role hierarchy, audited moderation and inherited channel access use live authorization', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createServerAdminService, ServerAdminError } = await import('../security-server/serverAdmin');
  const app = initializeApp({ projectId }, 'server-admin-suite');
  try {
    const admin = getFirestore(app);
    const execute = createServerAdminService(securityStore(admin));
    const guild = 'role-review';
    const root = 'servers/' + guild;
    const member = (id: string) => admin.doc(root + '/members/' + id);
    const role = (id: string, position: number, permissions = DEFAULT_MEMBER_PERMISSIONS) =>
      ({ id, serverId: guild, name: id, color: '#354961', position, hoist: false, permissions });
    const modPermission = { ...DEFAULT_MEMBER_PERMISSIONS, manageRoles: true, kickMembers: true };
    const deny = (error: unknown) => error instanceof ServerAdminError && error.status === 403;
    await admin.doc(root).set({ ownerId: 'Owner', memberCount: 4 });
    await Promise.all(['Owner', 'Moderator', 'Equal', 'Ordinary'].map((id) => member(id).set({ uid: id,
      role: id === 'Owner' ? 'owner' : 'member', joinedAt: new Date(1000), roleIds: [], permissions: DEFAULT_MEMBER_PERMISSIONS })));
    await admin.doc(root + '/channels/lounge').set({ id: 'lounge', type: 'text', name: 'Lounge' });
    await execute('Owner', guild, { op: 'saveRole', role: role('moderator', 20, modPermission) });
    await execute('Owner', guild, { op: 'saveRole', role: role('reader', 5) });
    for (const target of ['Moderator', 'Equal']) await execute('Owner', guild, { op: 'assignRoles', target, roleIds: ['moderator'], expectedRoleIds: [] });
    await assert.rejects(execute('Moderator', guild, { op: 'saveRole', role: role('above', 20) }), deny);
    await assert.rejects(execute('Moderator', guild, { op: 'saveRole', role: role('grant', 1, { ...DEFAULT_MEMBER_PERMISSIONS, manageServer: true }) }), deny);
    await assert.rejects(execute('Moderator', guild, { op: 'assignRoles', target: 'Equal', roleIds: ['reader'], expectedRoleIds: ['moderator'] }), deny);
    await assert.rejects(execute('Moderator', guild, { op: 'kick', target: 'Equal' }), deny);
    await execute('Moderator', guild, { op: 'saveRole', role: { ...role('reader', 6), revision: 1 } });
    await assert.rejects(execute('Owner', guild, { op: 'saveRole', role: { ...role('reader', 3), revision: 1 } }),
      (error: unknown) => error instanceof ServerAdminError && error.status === 409);
    await execute('Moderator', guild, { op: 'assignRoles', target: 'Ordinary', roleIds: ['reader'], expectedRoleIds: [] });
    await assertFails(deleteDoc(doc(verified('Owner'), root, 'members', 'Ordinary')));
    await assertFails(updateDoc(doc(verified('Owner'), root, 'members', 'Ordinary'), { roleIds: [] }));
    await assertFails(deleteDoc(doc(verified('Owner'), root, 'roles', 'reader')));
    await execute('Owner', guild, { op: 'channelAccess', channel: 'lounge', roleId: 'reader' });
    await execute('Owner', guild, { op: 'createThread', parent: 'lounge', name: 'Thread' });
    const channels = await admin.collection(root + '/channels').get();
    const thread = channels.docs.find((channel) => channel.id !== 'lounge')!;
    const history = root + '/channels/' + thread.id + '/messages/legacy';
    await admin.doc(history).set({ content: '旧履歴' });
    await assertSucceeds(getDoc(doc(verified('Ordinary'), history)));
    await assertFails(getDoc(doc(verified('Moderator'), history)));
    const guest = verified('Ordinary');
    const guestInvite = 'moderation-invite';
    await admin.doc('invites/' + guestInvite).set({ code: guestInvite, serverId: guild, serverName: 'Moderation',
      serverShortName: 'MOD', serverAccentColor: '#354961', createdBy: 'Owner', usedCount: 0, createdAt: new Date() });
    await admin.doc(root).update({ id: guild, name: 'Moderation', shortName: 'MOD', accentColor: '#354961',
      description: '', createdAt: new Date(), updatedAt: new Date() });
    const joinAgain = () => {
      const batch = writeBatch(guest);
      batch.set(doc(guest, root, 'members', 'Ordinary'), { uid: 'Ordinary', role: 'member', mlsMembershipVersion: 1, joinedAt: serverTimestamp() });
      batch.set(doc(guest, 'users_private', 'Ordinary', 'joinedServers', guild), { serverId: guild, role: 'member', inviteCode: guestInvite, joinedAt: serverTimestamp() });
      batch.update(doc(guest, root), { memberCount: increment(1), updatedAt: serverTimestamp() });
      batch.update(doc(guest, 'invites', guestInvite), { usedCount: increment(1) });
      return batch.commit();
    };
    await execute('Moderator', guild, { op: 'timeout', target: 'Ordinary', minutes: 5 });
    assert.ok((await member('Ordinary').get()).get('timeoutUntil') > Date.now());
    await assertSucceeds(getDoc(doc(verified('Ordinary'), history)));
    await assertFails(setDoc(doc(verified('Ordinary'), root, 'channels', thread.id, 'reactions', 'test-reaction'), {
      messageId: 'legacy', emoji: '👍', userId: 'Ordinary', createdAt: serverTimestamp(),
    }));
    await execute('Moderator', guild, { op: 'timeout', target: 'Ordinary', minutes: 0 });
    await execute('Moderator', guild, { op: 'ban', target: 'Ordinary' });
    assert.equal((await member('Ordinary').get()).exists, false);
    assert.equal((await admin.doc(root + '/bans/Ordinary').get()).exists, true);
    await assertFails(getDoc(doc(verified('Ordinary'), history)));
    await assertFails(joinAgain());
    await execute('Moderator', guild, { op: 'unban', target: 'Ordinary' });
    assert.equal((await admin.doc(root + '/bans/Ordinary').get()).exists, false);
    await assertSucceeds(joinAgain());
    await execute('Moderator', guild, { op: 'kick', target: 'Ordinary' });
    assert.equal((await member('Ordinary').get()).exists, false);
    const readOnly = { ...DEFAULT_MEMBER_PERMISSIONS, sendMessages: false, createInvites: false };
    await execute('Owner', guild, { op: 'saveRole', role: role('readOnlyMod', 25, { ...readOnly, manageRoles: true }) });
    await execute('Owner', guild, { op: 'saveRole', role: role('readonly', 2, readOnly) });
    await execute('Owner', guild, { op: 'assignRoles', target: 'Moderator', roleIds: ['readOnlyMod'], expectedRoleIds: ['moderator'] });
    await assertSucceeds(joinAgain());
    await execute('Owner', guild, { op: 'assignRoles', target: 'Ordinary', roleIds: ['readonly'], expectedRoleIds: [] });
    await assert.rejects(execute('Moderator', guild, { op: 'assignRoles', target: 'Ordinary', roleIds: [], expectedRoleIds: ['readonly'] }), deny);
    await assert.rejects(execute('Moderator', guild, { op: 'deleteRole', roleId: 'readonly', revision: 1 }), deny);
    await assert.rejects(execute('Owner', guild, { op: 'deleteChannel', channel: 'lounge' }),
      (error: unknown) => error instanceof ServerAdminError && error.status === 409);
    await admin.doc(root + '/channels/general').set({ id: 'general', type: 'text', name: 'General', createdAt: new Date() });
    await execute('Owner', guild, { op: 'deleteChannel', channel: 'lounge' });
    assert.equal((await thread.ref.get()).exists, false);
    await assertFails(setDoc(doc(verified('Owner'), root, 'channels', 'lounge'), {
      id: 'lounge', serverId: guild, name: 'Reused name', type: 'text', createdBy: 'Owner', createdAt: serverTimestamp(),
    }));
    await assertFails(getDoc(doc(verified('Owner'), history)));
    await admin.doc(root + '/channels/older-removed/mls/state').set({ seq: 3 });
    await assertFails(setDoc(doc(verified('Owner'), root, 'channels', 'older-removed'), {
      id: 'older-removed', serverId: guild, name: 'Former MLS history', type: 'text', createdBy: 'Owner', createdAt: serverTimestamp(),
    }));
    await execute('Owner', guild, { op: 'deleteRole', roleId: 'reader', revision: 2 });
    await assert.rejects(execute('Owner', guild, { op: 'saveRole', role: role('reader', 6) }),
      (error: unknown) => error instanceof ServerAdminError && error.status === 409);
    const moderation = (await admin.collection(root + '/audit').get()).docs.map((item) => item.get('action'));
    for (const action of ['roleUpdated', 'rolesAssigned', 'timeout', 'timeoutCleared', 'serverBan', 'serverUnban', 'kick']) assert.ok(moderation.includes(action));
  } finally { await deleteApp(app); }
});

test('legacy RTDB storage is closed to signed-in clients', async () => {
  const db = env.authenticatedContext('Alice', { email_verified: true }).database();
  const legacy = ref(db, 'messages/servers/server-a/general/legacy');
  await assertFails(get(legacy));
  await assertFails(set(legacy, { content: '本文' }));
});


const cryptoUser = 'registered-user';
const testPassphrase = 'tulip pebble river lamp triangle';
const cryptoPath = `cryptoIdentities/${cryptoUser}`;

test('a verified account registers the first device atomically through the Firestore adapter', async () => {
  const { createDeviceEnrollment } = await import('../../../src/crypto/deviceEnrollment');
  const { openGeneratedDeviceSecret } = await import('../../../src/crypto/generatedDeviceVault');
  let stored: Awaited<ReturnType<typeof createDeviceVault>> | undefined;
  const namespace = 'emulator-generated-device';
  const db = verified(cryptoUser);
  const directory = createFirestoreDeviceDirectory(db as unknown as Firestore, cryptoUser, () => true);
  assert.equal(await directory.read(), null);
  const enrollment = createDeviceEnrollment(cryptoUser, {
    async read() { return stored; },
    async add(vault) { assert.equal(stored, undefined); stored = structuredClone(vault); },
    async markRegistered(uid, id) {
      assert.equal(stored?.uid, uid);
      assert.equal(stored?.publicKeys.deviceId, id);
      stored = { ...stored!, registered: true };
    },
  }, directory, namespace);
  const status = await enrollment.registerGenerated();
  assert.ok(status.kind === 'registered' && status.browserManaged);
  const vault = stored!;
  assert.equal(vault.registered, true);
  const deviceSecret = await openGeneratedDeviceSecret(namespace, vault);
  assert.deepEqual(await directory.read(), vault.publicKeys);

  const identity = await getDoc(doc(db, cryptoPath));
  const device = await getDoc(doc(db, cryptoPath, 'devices', vault.publicKeys.deviceId));
  assert.deepEqual(Object.keys(identity.data()!).sort(), [
    'accountSigningPublicKey', 'createdAt', 'firstDeviceId', 'uid', 'version',
  ]);
  assert.deepEqual(Object.keys(device.data()!).sort(), [
    'accountSignature', 'agreementPublicKey', 'createdAt', 'deviceId',
    'deviceSignature', 'deviceSigningPublicKey', 'uid', 'version',
  ]);
  assert.equal(JSON.stringify([identity.data(), device.data()]).includes(deviceSecret), false);
  await assertFails(getDoc(doc(verified('other-user'), identity.ref.path)));
  await assertFails(getDoc(doc(verified('other-user'), device.ref.path)));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), identity.ref.path)));
  await assertFails(getDocs(collection(db, cryptoPath, 'devices')));
  await assertFails(updateDoc(identity.ref, { accountSigningPublicKey: vault.publicKeys.deviceSigningPublicKey }));
  await assertFails(deleteDoc(device.ref));
  await assert.rejects(directory.registerFirst(vault.publicKeys), /already exists/);
});

test('the directory refuses incomplete registration, extra fields, and unverified access', async () => {
  const uid = 'first-device';
  const { publicKeys } = await createDeviceVault(uid, testPassphrase);
  const db = verified(uid);
  const identity = doc(db, 'cryptoIdentities', uid);
  const device = doc(identity, 'devices', publicKeys.deviceId);
  const identityFields = {
    version: publicKeys.version, uid, firstDeviceId: publicKeys.deviceId,
    accountSigningPublicKey: publicKeys.accountSigningPublicKey, createdAt: serverTimestamp(),
  };
  const deviceFields = {
    version: publicKeys.version, uid, deviceId: publicKeys.deviceId,
    deviceSigningPublicKey: publicKeys.deviceSigningPublicKey,
    agreementPublicKey: publicKeys.agreementPublicKey, accountSignature: publicKeys.accountSignature,
    deviceSignature: publicKeys.deviceSignature, createdAt: serverTimestamp(),
  };
  await assertFails(setDoc(identity, identityFields));
  await assertFails(setDoc(device, deviceFields));
  const invalidBatch = writeBatch(db);
  invalidBatch.set(identity, { ...identityFields, unrecognizedField: true });
  invalidBatch.set(device, deviceFields);
  await assertFails(invalidBatch.commit());

  const unverified = env.authenticatedContext(uid, { email_verified: false }).firestore();
  await assertFails(getDoc(doc(unverified, identity.path)));
  await assertFails(setDoc(doc(verified('other-user'), identity.path), identityFields));
  const directory = createFirestoreDeviceDirectory(db as unknown as Firestore, uid, () => true);
  await assertSucceeds(directory.registerFirst(publicKeys));
  const second = await createDeviceVault(uid, testPassphrase);
  await assertFails(setDoc(doc(identity, 'devices', second.publicKeys.deviceId), {
    ...deviceFields, deviceId: second.publicKeys.deviceId,
    deviceSigningPublicKey: second.publicKeys.deviceSigningPublicKey,
    agreementPublicKey: second.publicKeys.agreementPublicKey,
    accountSignature: second.publicKeys.accountSignature, deviceSignature: second.publicKeys.deviceSignature,
  }));
});

test('Olm DM stores ciphertext only and a failed encryption does not create a message', async () => {
  const { createOlmIdentity, createOlmConversation } = await import('../../../src/crypto/olmDm');
  const { createOlmDmDirectory } = await import('../../../src/services/firestoreOlmDm');
  const { unlockDeviceVault } = await import('../../../src/crypto/deviceKeys');
  const [alice, bob] = await Promise.all(['OlmAlice', 'OlmBob'].map(async (uid) => {
    const client = verified(uid) as unknown as Firestore;
    const vault = await createDeviceVault(uid, testPassphrase);
    const keys = await unlockDeviceVault(vault, testPassphrase);
    await createFirestoreDeviceDirectory(client, uid, () => true).registerFirst(vault.publicKeys);
    let state = await createOlmIdentity(vault.publicKeys, keys.deviceSigningKey);
    let updates = Promise.resolve();
    const directory = createOlmDmDirectory(client, uid, () => true);
    if (uid === 'OlmAlice') {
      const competing = await createOlmIdentity(vault.publicKeys, keys.deviceSigningKey);
      const results = await Promise.allSettled([directory.publish(state.bundle), directory.publish(competing.bundle)]);
      assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
      state = results[0].status === 'fulfilled' ? state : competing;
      assert.equal((await directory.read(uid))?.signature, state.bundle.signature);
      await directory.publish(state.bundle);
    } else {
      await directory.publish(state.bundle);
    }
    return {
      client, directory, uid,
      store: {
        update<T>(fn: (value: typeof state | undefined) => Promise<{ state: typeof state; result: T }>) {
          const operation = updates.then(async () => {
            const result = await fn(structuredClone(state));
            state = result.state;
            return result.result;
          });
          updates = operation.then(() => undefined, () => undefined);
          return operation;
        },
      },
      corruptSession(thread: string) {
        const room = state.rooms[thread];
        if (room.preferred) room.sessions[room.preferred] = 'invalid pickle';
      },
    };
  }));
  const thread = 'OlmAlice__OlmBob';
  const threadRef = doc(alice.client, 'dmThreads', thread);
  await assertSucceeds(getDoc(threadRef));
  await setDoc(threadRef, { id: thread, participantIds: [alice.uid, bob.uid], lastMessageText: '', lastMessageSenderId: '',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  const bobBundle = (await alice.directory.read(bob.uid))!;
  const aliceBundle = (await bob.directory.read(alice.uid))!;
  const aliceRoom = createOlmConversation(alice.store, alice.directory.conversation(thread, bobBundle), thread, bobBundle);
  const bobRoom = createOlmConversation(bob.store, bob.directory.conversation(thread, aliceBundle), thread, aliceBundle);
  await assert.rejects(aliceRoom.send('鍵を確認する前の本文'));
  await Promise.all([aliceRoom.confirm(), bobRoom.confirm()]);
  const plaintext = 'Phase 2 の平文検証メッセージ🔐';
  await aliceRoom.send(plaintext);
  const { query, limit, orderBy, limitToLast, documentId, startAt, onSnapshot } = await import('firebase/firestore');
  const messages = collection(threadRef, 'encryptedMessages');
  const first = await getDocs(query(messages, limit(100)));
  assert.equal(first.size, 1);
  const saved = first.docs[0].data();
  assert.deepEqual(Object.keys(saved).sort(), ['ciphertext', 'createdAt', 'id', 'messageType', 'recipient', 'recipientEpoch', 'recipientIdentity', 'sender', 'senderIdentity', 'sessionId', 'version']);
  assert.equal(saved.recipientEpoch, 0);
  assert.equal(JSON.stringify(saved).includes(plaintext), false);
  assert.equal((await getDoc(threadRef)).data()?.lastMessageText, '');
  await assertFails(getDoc(doc(verified('Other'), first.docs[0].ref.path)));
  await bobRoom.receive(saved as import('../../../src/crypto/olmDm').DmEnvelope);
  assert.equal((await bobRoom.lines())[0].text, plaintext);
  await bobRoom.send('受信しました');
  const both = await getDocs(query(messages, limit(100)));
  assert.equal(both.size, 2);
  await aliceRoom.receive(both.docs.find((item) => item.data().sender === bob.uid)!.data() as import('../../../src/crypto/olmDm').DmEnvelope);
  assert.equal((await aliceRoom.lines())[1].text, '受信しました');
  const target = String(saved.id);
  const replyText = '暗号化した返信を確認';
  const actions = [
    encodeSecureMessageAction({ type: 'reply', target, text: replyText }),
    encodeSecureMessageAction({ type: 'pin', target, on: true }),
    encodeSecureMessageAction({ type: 'reaction', target, emoji: '👍', on: true }),
  ];
  for (const action of actions) {
    const before = new Set((await bobRoom.lines()).map((line) => line.id));
    await bobRoom.send(action);
    const event = (await bobRoom.lines()).find((line) => !before.has(line.id))!;
    const encrypted = (await getDoc(doc(messages, event.id))).data()!;
    assert.equal(JSON.stringify(encrypted).includes(action), false);
    assert.equal(JSON.stringify(encrypted).includes(replyText), false);
    await aliceRoom.receive(encrypted as import('../../../src/crypto/olmDm').DmEnvelope);
  }
  const state = readSecureMessageActions(await aliceRoom.lines(), (line) => line.sender);
  assert.equal(state.messages.at(-1)?.text, replyText);
  assert.equal(state.messages.at(-1)?.replyTo, target);
  assert.equal(state.pins.get(target), bob.uid);
  assert.deepEqual(Array.from(state.reactions.get(target)?.get('👍') ?? []), [bob.uid]);
  const counts: number[] = [];
  let firstBatch!: () => void;
  let nextBatch!: () => void;
  let failed!: (reason: unknown) => void;
  const initial = new Promise<void>((resolve) => { firstBatch = resolve; });
  const delta = new Promise<void>((resolve) => { nextBatch = resolve; });
  const listenError = new Promise<never>((_, reject) => { failed = reject; });
  const timeout = setTimeout(() => failed(new Error('DM listener timed out')), 10_000);
  const stop = alice.directory.conversation(thread, bobBundle).subscribe(await aliceRoom.inboxStart(), async (batch) => {
    await aliceRoom.receiveInbox(batch, () => true);
    counts.push(batch.filter((record) => record.envelope).length);
    if (counts.length === 1) firstBatch();
    if (counts.length === 2) nextBatch();
  }, failed);
  try {
    await Promise.race([initial, listenError]);
    await bobRoom.send('新着だけを処理');
    await Promise.race([delta, listenError]);
    assert.deepEqual(counts, [0, 1]);
  } finally {
    clearTimeout(timeout);
    stop();
  }
  await env.withSecurityRulesDisabled((context) =>
    setDoc(doc(context.firestore(), 'users_private', bob.uid, 'blocked', alice.uid), { uid: alice.uid }),
  );
  for (const account of [alice, bob]) {
    const envelope = both.docs.find((item) => item.data().sender === account.uid)!.data();
    const id = crypto.randomUUID();
    await assertFails(setDoc(doc(account.client, 'dmThreads', thread, 'encryptedMessages', id), {
      ...envelope, id, createdAt: serverTimestamp(),
    }));
  }
  await assertSucceeds(getDoc(first.docs[0].ref));
  await env.withSecurityRulesDisabled((context) =>
    deleteDoc(doc(context.firestore(), 'users_private', bob.uid, 'blocked', alice.uid)),
  );
  assert.equal((await getDocs(query(messages, limit(100)))).size, 6);
  const offlineStart = await aliceRoom.inboxStart();
  assert.ok(offlineStart.cursor);
  const queued: import('../../../src/crypto/olmDm').DmEnvelope[] = [];
  const offlineSend = createOlmConversation(bob.store, {
    reserve: bob.directory.conversation(thread, aliceBundle).reserve,
    async send(envelope) { queued.push(envelope); },
  }, thread, aliceBundle);
  const retracted = both.docs.find((item) => item.data().sender === bob.uid)!.id;
  await offlineSend.send(encodeSecureMessageAction({ type: 'retract', target: retracted }));
  for (let index = 1; index <= 120; index++) await offlineSend.send('オフライン中の投稿 ' + index);
  const seconds = offlineStart.cursor.seconds + 1;
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    const batch = writeBatch(admin);
    queued.forEach((envelope, index) => batch.set(doc(admin, messages.path, envelope.id), {
      ...envelope, createdAt: new Timestamp(seconds, index <= 1 ? 0 : index * 1000),
    }));
    await batch.commit();
  });
  const priorStrategy = await getDocs(query(messages, orderBy('createdAt'), limitToLast(100)));
  assert.equal(priorStrategy.size, 100);
  assert.equal(priorStrategy.docs.some((item) => item.id === queued[0].id), false,
    'The old latest-100 query could not receive this retraction');
  const pageTransport = alice.directory.conversation(thread, bobBundle);
  let inboxTestPhase = 'corrupt page';
  async function listenUntil(
    consume: Parameters<typeof pageTransport.subscribe>[1],
    done: (complete: boolean) => boolean,
    terminalError = false,
  ) {
    const start = await aliceRoom.inboxStart();
    let unsubscribe = () => {};
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('Backlog did not finish during ' + inboxTestPhase)), 12_000);
        unsubscribe = pageTransport.subscribe(start, async (records, complete) => {
          await consume(records, complete);
          if (done(complete)) { unsubscribe(); resolve(); }
        }, (reason) => terminalError && reason.code === 'inbox-sync' ? resolve() : reject(reason));
      });
    } finally { clearTimeout(deadline); unsubscribe(); }
  }
  await listenUntil(async (records) => {
    const corrupt = records.map((record, index) => index === 1 && record.envelope
      ? { ...record, envelope: { ...record.envelope, ciphertext: 'A' } } : record);
    await aliceRoom.receiveInbox(corrupt, () => true);
  }, () => false, true);
  assert.deepEqual(await aliceRoom.inboxStart(), offlineStart, 'A failed page must not advance the persisted cursor');
  const pages: number[] = [];
  const firstBacklogCount = 100 - (offlineStart.cursor.idsAtTime?.length ?? 0);
  inboxTestPhase = 'first backlog page';
  await listenUntil(async (records, complete) => {
    assert.equal(complete, false);
    pages.push(records.length);
    await aliceRoom.receiveInbox(records, () => true);
  }, () => true);
  const firstPageCursor = (await aliceRoom.inboxStart()).cursor;
  assert.equal(firstPageCursor?.id, queued[firstBacklogCount - 1].id);
  inboxTestPhase = 'resumed backlog page';
  await listenUntil(async (records) => {
    pages.push(records.length);
    const [lines] = await Promise.all([
      aliceRoom.receiveInbox(records, () => true),
      // A second tab may have joined with the same cursor.
      aliceRoom.receiveInbox(records, () => true),
    ]);
    const visible = readSecureMessageActions(lines, (line) => line.sender).messages;
    assert.equal(visible.some((line) => line.id === retracted), false);
    assert.equal(visible.filter((line) => line.text.startsWith('オフライン中の投稿')).length, 120);
  }, (complete) => complete);
  assert.deepEqual(pages, [firstBacklogCount, queued.length - firstBacklogCount]);
  assert.equal((await aliceRoom.inboxStart()).cursor?.id, queued.at(-1)?.id);
  assert.equal((await aliceRoom.lines()).filter((line) => line.id === queued[120].id).length, 1);
  // Deleting a retraction event while leaving its target would resurrect the target when rebuilding history.
  const decryptedHistory = await aliceRoom.lines();
  const withoutRetraction = decryptedHistory.filter((line) => line.id !== queued[0].id);
  assert.ok(readSecureMessageActions(withoutRetraction, (line) => line.sender).messages.some((line) => line.id === retracted));
  const withoutPinnedTarget = decryptedHistory.filter((line) => line.id !== target);
  const projected = readSecureMessageActions(withoutPinnedTarget, (line) => line.sender);
  assert.equal(projected.messages.find((line) => line.text === replyText)?.replyTo, target);
  assert.equal(projected.messages.some((line) => line.id === target), false);
  assert.equal(projected.pins.has(target), true);

  const burstStart = (await aliceRoom.inboxStart()).cursor!;
  const nextPage = query(messages, orderBy('createdAt'), orderBy(documentId()),
    startAt(new Timestamp(burstStart.seconds, burstStart.nanoseconds)), limit(100));
  const burstIndex = queued.length;
  await offlineSend.send('処理中に届いた先頭の投稿', 'f0000000-0000-4000-8000-000000000001');
  const parentId = queued[burstIndex].id;
  await offlineSend.send(encodeSecureMessageAction({ type: 'reply', target: parentId, text: '処理中に届いた返信' }),
    'e0000000-0000-4000-8000-000000000001');
  await offlineSend.send('処理中に届いた最後の投稿', 'd0000000-0000-4000-8000-000000000001');
  const burst = queued.slice(burstIndex);
  const appendBurst = (index: number) => env.withSecurityRulesDisabled((context) => {
    const envelope = burst[index];
    return setDoc(doc(context.firestore(), messages.path, envelope.id),
      { ...envelope, createdAt: new Timestamp(burstStart.seconds + 1, 0) });
  });
  async function appendAndObserve(index: number) {
    let stop = () => {};
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const visible = new Promise<void>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('Burst update did not reach the existing query')), 5_000);
        stop = onSnapshot(nextPage, { includeMetadataChanges: true }, (snapshot) => {
          if (!snapshot.metadata.fromCache && snapshot.docs.some((entry) => entry.id === burst[index].id)) resolve();
        }, reject);
      });
      await Promise.all([visible, appendBurst(index)]);
    } finally { clearTimeout(timeout); stop(); }
  }
  const burstBatches: number[] = [];
  inboxTestPhase = 'waiting for burst';
  await listenUntil(async (records) => {
    if (!records.length) { inboxTestPhase = 'waiting for first burst message'; await appendBurst(0); return; }
    if (records[0].cursor.id === parentId) {
      // Keep the first batch in flight while two distinct server snapshots arrive.
      inboxTestPhase = 'waiting for updates during a burst';
      await appendAndObserve(1);
      await appendAndObserve(2);
    }
    await aliceRoom.receiveInbox(records, () => true);
    burstBatches.push(records.length);
    inboxTestPhase = 'burst batches: ' + burstBatches.join(',');
  }, () => burstBatches.reduce((sum, count) => sum + count, 0) === burst.length);
  assert.deepEqual(burstBatches, [1, 2]);
  const recoveredReply = readSecureMessageActions(await aliceRoom.lines(), (line) => line.sender).messages
    .find((line) => line.id === burst[1].id);
  assert.equal(recoveredReply?.replyTo, parentId);
  assert.equal((await aliceRoom.inboxStart()).cursor?.id, parentId);
  assert.deepEqual(new Set((await aliceRoom.inboxStart()).cursor?.idsAtTime), new Set(burst.map(({ id }) => id)));
  const lateId = 'c0000000-0000-4000-8000-000000000001';
  await offlineSend.send('閉じている間に届いた同時刻の投稿', lateId);
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), messages.path, lateId),
    { ...queued.at(-1)!, createdAt: new Timestamp(burstStart.seconds + 1, 0) }));
  inboxTestPhase = 'reopen with late same-timestamp ID';
  await listenUntil(async (records) => {
    assert.deepEqual(records.map(({ cursor }) => cursor.id), [lateId]);
    await aliceRoom.receiveInbox(records, () => true);
  }, (complete) => complete);
  assert.equal((await aliceRoom.lines()).filter((line) => line.id === lateId).length, 1);

  // Fill the listener exactly, then insert a lower ID at its last timestamp
  // after the following page is listening. A later timestamp ends the test.
  const firstBoundary = queued.length;
  const remaining = 100 - (await aliceRoom.inboxStart()).cursor!.idsAtTime!.length;
  for (let i = 0; i < remaining - 1; i++) await offlineSend.send('ページ境界 ' + i);
  await offlineSend.send('境界の先着', 'f0000000-0000-4000-8000-000000000002');
  const boundaryTime = burstStart.seconds + 2;
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    const batch = writeBatch(admin);
    queued.slice(firstBoundary).forEach((item, i) => batch.set(doc(admin, messages.path, item.id),
      { ...item, createdAt: new Timestamp(boundaryTime, i * 1000) }));
    await batch.commit();
  });
  const delayed = 'a0000000-0000-4000-8000-000000000002';
  const sentinel = 'b0000000-0000-4000-8000-000000000002';
  await offlineSend.send('境界の遅着', delayed);
  await offlineSend.send('次の時刻', sentinel);
  let added = false;
  let caughtUp = false;
  inboxTestPhase = 'late lower ID after a full page';
  await listenUntil(async (records, complete) => {
    await aliceRoom.receiveInbox(records, () => true);
    if (!complete) return;
    if (added) {
      caughtUp = records.some(({ cursor }) => cursor.id === sentinel);
      return;
    }
    added = true;
    await env.withSecurityRulesDisabled(async (context) => {
      const admin = context.firestore();
      const batch = writeBatch(admin);
      queued.slice(-2).forEach((item, i) => batch.set(doc(admin, messages.path, item.id),
        { ...item, createdAt: new Timestamp(boundaryTime, (remaining - 1 + i) * 1000) }));
      await batch.commit();
    });
  }, () => caughtUp);
  assert.equal((await aliceRoom.lines()).filter((line) => line.id === delayed).length, 1, 'Lost late message at page boundary');

  // A reopened cursor may itself cover a full timestamp. A time-only
  // overlap must not repeatedly subscribe to the very same 100 documents.
  const tiedStart = queued.length;
  for (let i = 0; i <= 100; i++) {
    await offlineSend.send('同時刻 ' + i, '90000000-0000-4000-8000-' + String(i).padStart(12, '0'));
  }
  await env.withSecurityRulesDisabled(async (context) => {
    const admin = context.firestore();
    const batch = writeBatch(admin);
    queued.slice(tiedStart).forEach((item) => batch.set(doc(admin, messages.path, item.id),
      { ...item, createdAt: new Timestamp(boundaryTime + 1, 0) }));
    await batch.commit();
  });
  inboxTestPhase = 'more than one page with a single timestamp';
  const received = new Set<string>();
  await listenUntil(async (records) => {
    for (const record of records) {
      assert.ok(!received.has(record.cursor.id));
      received.add(record.cursor.id);
    }
    await aliceRoom.receiveInbox(records, () => true);
  }, (complete) => complete);
  assert.equal(received.size, 101);
  assert.equal((await aliceRoom.inboxStart()).cursor?.idsAtTime?.length, 101);
  inboxTestPhase = 'reopening a full timestamp';
  await listenUntil(async (records) => assert.equal(records.length, 0), (complete) => complete);

  const delivery = alice.directory.conversation(thread, bobBundle);
  let raced: import('../../../src/crypto/olmDm').DmEnvelope | undefined;
  const racingRoom = createOlmConversation(alice.store, {
    reserve: delivery.reserve,
    async send(envelope, firstAttempt) {
      assert.equal(firstAttempt, true);
      raced = envelope;
      await Promise.all([delivery.send(envelope, true), delivery.send(envelope, true)]);
    },
  }, thread, bobBundle);
  await racingRoom.send('同じ暗号文で同時送信');
  assert.ok(raced);
  const raceDocument = doc(messages, raced.id);
  const original = (await getDoc(raceDocument)).data()!;
  assert.equal(original.ciphertext, raced.ciphertext);
  await assertFails(setDoc(raceDocument, { ...original, createdAt: serverTimestamp() }));
  const different = { ...raced, ciphertext: (raced.ciphertext[0] === 'A' ? 'B' : 'A') + raced.ciphertext.slice(1) };
  await assert.rejects(delivery.send(different, true), /Message conflict/);
  await assert.rejects(delivery.send(different), /Message conflict/);
  assert.deepEqual((await getDoc(raceDocument)).data(), original);
  alice.corruptSession(thread);
  await assert.rejects(aliceRoom.send('この本文は書き込まれない'));
  assert.equal((await getDocs(query(messages, limit(100)))).size, 100);
});

for (const method of ['google','password']) test('restart requires recent primary login, rotates directory atomically and blocks old device and replay '+method, async()=>{
  const {initializeApp,deleteApp}=await import('firebase-admin/app');
  const {getFirestore}=await import('firebase-admin/firestore');
  const {createLifecycleService}=await import('../security-server/lifecycle');
  const {createSecurityHandler}=await import('../security-server/http');
  const {unlockDeviceVault,exportAccountMaterial}=await import('../../../src/crypto/deviceKeys');
  const {signAction,createRecoveryBackup}=await import('../../../src/crypto/deviceLifecycle');
  const {createOlmIdentity}=await import('../../../src/crypto/olmDm');
  const uid='RestartUser'+method, app=initializeApp({projectId},'restart-emulator');
  try{
    const store=securityStore(getFirestore(app));
    const directory=createFirestoreDeviceDirectory(verified(uid) as unknown as Firestore,uid,()=>true);
    const old=await createDeviceVault(uid,testPassphrase), fresh=await createDeviceVault(uid,testPassphrase);
    await directory.registerFirst(old.publicKeys);
    const keys=await unlockDeviceVault(fresh,testPassphrase);
    const {bundle}=await createOlmIdentity(fresh.publicKeys,keys.deviceSigningKey);
    const cmd=await signAction(uid,fresh.publicKeys.deviceId,0,'restart',{device:fresh.publicKeys,bundle,previousKey:old.publicKeys.accountSigningPublicKey},keys.deviceSigningKey);
    const service=createLifecycleService(store,async()=> 'ok');
    const now=Math.floor(Date.now()/1000);
    const handler=createSecurityHandler({async verifyIdToken(token:string){
      return {uid,email_verified:true,auth_time:now-(token==='old'?180:0),firebase:{sign_in_provider:token==='custom'?'custom':'google.com'},
        ...(token==='device'&&{covoDevice:old.publicKeys.deviceId})};
    }} as unknown as Parameters<typeof createSecurityHandler>[0],store,'https://covo.example');
    const post=async(token:string)=> (await handler(new Request('https://covo.example/security/v1/lifecycle',{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(cmd)}))).status;
    for(const token of ['old','custom','device']) assert.equal(await post(token),403);
    await assert.rejects(service.execute(uid,{...cmd,signature:'a'.repeat(86)},now));
    assert.equal((await service.read(uid)).activeDeviceId,old.publicKeys.deviceId);
    if (method==='password') {
      const host=process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
      assert.match(host,/^127\.0\.0\.1:\d+$/);
      const {getAuth}=await import('firebase-admin/auth');
      const auth=getAuth(app);
      const email='restart@example.test',password=crypto.randomUUID();
      await auth.createUser({uid,email,emailVerified:true,password});
      const client=await import('firebase/app');
      const api=await import('firebase/auth');
      const login=client.initializeApp({projectId,apiKey:'test-only'},'restart-password');
      try {
        const sdk=api.getAuth(login);
        api.connectAuthEmulator(sdk,'http://'+host,{disableWarnings:true});
        const {user}=await api.signInWithEmailAndPassword(sdk,email,password);
        await assert.rejects(api.reauthenticateWithCredential(user,api.EmailAuthProvider.credential(email,'wrong')));
        await api.reauthenticateWithCredential(user,api.EmailAuthProvider.credential(email,password));
        const real=createSecurityHandler(auth,store,'https://covo.example');
        const response=await real(new Request('https://covo.example/security/v1/lifecycle',{
          method:'POST',headers:{Authorization:'Bearer '+await user.getIdToken(),'Content-Type':'application/json'},body:JSON.stringify(cmd)}));
        assert.equal(response.status,200);
      } finally {await client.deleteApp(login);}
    } else assert.equal(await post('google'),200);
    assert.equal(await post('google'),403);
    assert.deepEqual(await directory.read(),fresh.publicKeys);
    const rotated=await service.read(uid);
    assert.equal(rotated.activeEpoch,1);
    assert.equal(rotated.devices[old.publicKeys.deviceId].revoked,true);
    const oldKeys=await unlockDeviceVault(old,testPassphrase);
    await assert.rejects(service.execute(uid,await signAction(uid,old.publicKeys.deviceId,1,'session',null,oldKeys.deviceSigningKey)));
    assert.equal((await service.execute(uid,await signAction(uid,fresh.publicKeys.deviceId,1,'session',null,keys.deviceSigningKey))).token,'ok');
    const recovery=await createRecoveryBackup(uid,await exportAccountMaterial(fresh,testPassphrase),'new recovery test for restart');
    await service.execute(uid,await signAction(uid,fresh.publicKeys.deviceId,1,'backup',recovery.backup,keys.deviceSigningKey));
    const third=await createDeviceVault(uid,testPassphrase);
    const signer=(await unlockDeviceVault(third,testPassphrase)).deviceSigningKey;
    const retry=await signAction(uid,third.publicKeys.deviceId,2,'restart',{device:third.publicKeys,previousKey:fresh.publicKeys.accountSigningPublicKey,bundle:(await createOlmIdentity(third.publicKeys,signer)).bundle},signer);
    await assert.rejects(service.execute(uid,retry,Math.floor(Date.now()/1000)+1));
    assert.equal((await service.read(uid)).backup?.id,recovery.backup.id);
  } finally {await deleteApp(app);}
});

test('21B linked delivery encrypts to both peer devices and the sender sibling, with stale and blocked writes denied',async()=>{
  const {initializeApp,deleteApp}=await import('firebase-admin/app');
  const {getFirestore}=await import('firebase-admin/firestore');
  const {createOlmIdentity,prekeysOf}=await import('../../../src/crypto/olmDm');
  const {unlockDeviceVault,exportAccountMaterial}=await import('../../../src/crypto/deviceKeys');
  const {linkedConversation}=await import('../../../src/crypto/linkedDm');
  const app=initializeApp({projectId},'linked-inbox');
  const db=getFirestore(app);
  try {
    const users=['DeliveryA','DeliveryB'];
    const thread=users.join('__');
    const path='dmThreads/'+thread;
    await db.doc(path).set({participantIds:users});
    async function pair(uid:string){
      const first=await createDeviceVault(uid,testPassphrase);
      const second=await createDeviceVault(uid,testPassphrase,await exportAccountMaterial(first,testPassphrase));
      const identities=await Promise.all([first,second].map(async v=>createOlmIdentity(v.publicKeys,(await unlockDeviceVault(v,testPassphrase)).deviceSigningKey)));
      const devices=identities.map(i=>i.bundle.device);
      await db.doc('deviceLifecycle/'+uid).set({revision:2,activeDeviceId:devices[0].deviceId,
        deliveryDevices:devices.map(d=>d.deviceId),devices:Object.fromEntries(devices.map(d=>[d.deviceId,{keys:d,revoked:false}]))});
      return {dir:{uid,revision:2,bundles:identities.map(i=>i.bundle)},identities,first};
    }
    const pairs=await Promise.all(users.map(pair));
    {
      const [sender,receiver]=pairs[0].dir.bundles.map(b=>b.device.deviceId);
      const proof=(id:string,rev=2,uid=users[0])=>doc(env.authenticatedContext(uid,{email_verified:true,covoDevice:id,covoRoster:rev}).firestore(),'deviceLifecycle/'+users[0]+'/peerProofs/'+thread);
      const record={sender,receiver,revision:2,wire:Bytes.fromUint8Array(new Uint8Array(124))};
      await assertSucceeds(getDoc(proof(receiver)));
      await assertSucceeds(setDoc(proof(sender),record));
      await assertSucceeds(getDoc(proof(receiver)));
      await assertFails(getDoc(proof(receiver,1)));
      await assertFails(getDoc(proof(pairs[1].first.publicKeys.deviceId,2,users[1])));
      await assertFails(setDoc(proof(receiver),record));
      await assertFails(setDoc(proof(sender),{...record,wire:'invalid'}));
      await assertFails(setDoc(proof(sender),{...record,receiver:'unknown'}));
      await assertFails(setDoc(proof(sender),{...record,revision:1}));
      const slot='deviceLifecycle/'+users[0]+'/historyTransfer/current';
      const ref=(id:string,uid=users[0])=>doc(env.authenticatedContext(uid,{email_verified:true,covoDevice:id}).firestore(),slot);
      const data={sender,receiver,revision:2,address:{kind:'dm',thread,peer:users[1]},sent:serverTimestamp(),wire:Bytes.fromUint8Array(new Uint8Array(90))};
      await assertFails(setDoc(ref(receiver),data));
      await assertFails(setDoc(ref(sender),{...data,revision:1}));
      await assertFails(setDoc(ref(sender),{...data,wire:'plaintext'}));
      await assertSucceeds(setDoc(ref(sender),data));
      await assertFails(getDoc(ref(sender)));
      await assertFails(getDoc(ref(receiver,users[1])));
      await assertSucceeds(getDoc(ref(receiver)));
      const block=db.doc('users_private/'+users[1]+'/blocked/'+users[0]);
      await block.set({uid:users[0]});
      await assertFails(getDoc(proof(receiver)));
      await assertFails(getDoc(ref(receiver)));
      await block.delete();
      const roster=db.doc('deviceLifecycle/'+users[0]);
      await roster.update({['devices.'+receiver+'.revoked']:true});
      await assertFails(getDoc(proof(receiver)));
      await assertFails(setDoc(proof(sender),record));
      await assertFails(getDoc(ref(receiver)));
      await roster.update({['devices.'+receiver+'.revoked']:false,revision:3});
      await assertFails(getDoc(ref(receiver)));
      await roster.update({revision:2});
      await db.doc(slot).update({sent:new Date(Date.now()-360000)});
      await assertFails(getDoc(ref(receiver)));
      await assertSucceeds(setDoc(ref(sender),data));
      await assertSucceeds(deleteDoc(ref(receiver)));
      assert.equal((await db.doc(slot).get()).exists,false);
    }
    const {linkedDirectory}=await import('../security-server/linkedDirectory');
    const service=securityStore(db);
    for(const {identities} of pairs) for(const {bundle} of identities){
      const {uid,deviceId}=bundle.device;
      await linkedDirectory(service,uid,deviceId,2,{op:'publish',bundle});
    }
    let reserveCalls=0;
    const endpoints=await Promise.all(pairs.flatMap(({dir,identities},index)=>identities.map(async(identity,pos)=>{
      const peer=pairs[1-index].dir;
      let state:import('../../../src/crypto/linkedDm').LinkedState={bundle:identity.bundle,account:identity.account,sessions:{},conversations:{}};
      const store:Pick<Awaited<ReturnType<typeof import('../../../src/crypto/linkedDm').openLinkedStore>>,'update'>={
        async update(fn){const next=await fn(structuredClone(state));state=structuredClone(next.state);return next.result;}
      };
      const call=(input:object)=>linkedDirectory(service,dir.uid,identity.bundle.device.deviceId,2,{peer:peer.uid,...input});
      const directory=await call({op:'directory'});
      const connection=await linkedConversation(thread,store,identity.bundle,directory.own!,directory.peer!,
        {own:identity.bundle.device.accountSigningPublicKey,peer:peer.bundles[0].device.accountSigningPublicKey},()=>true);
      const client=env.authenticatedContext(dir.uid,{email_verified:true,covoDevice:identity.bundle.device.deviceId,covoRoster:2}).firestore();
      const ref=(id:string)=>doc(client,path+'/linkedMessages/'+id);
      const prepare=(body:string,id=crypto.randomUUID())=>connection.prepare(body,id,async targets=>{
        reserveCalls++;
        const args={op:'reserve',targets:targets.map(b=>b.device.deviceId),peerRevision:2};
        const {keys}=await call(args);
        assert.deepEqual((await call(args)).keys,keys);
        return keys!;
      });
      const afterBackup=await linkedConversation(thread,store,identity.bundle,{...directory.own!,revision:3},directory.peer!,
        {own:identity.bundle.device.accountSigningPublicKey,peer:peer.bundles[0].device.accountSigningPublicKey},()=>true);
      return {connection,prepare,ref,afterBackup};
    })));
    const id=crypto.randomUUID();
    const packet=await endpoints[0].prepare('private fixture',id);
    assert.deepEqual(await endpoints[0].prepare('private fixture',id),packet);
    assert.equal(reserveCalls,1);
    const write=(index:number,p:typeof packet)=>setDoc(endpoints[index].ref(p.id),{...p,createdAt:serverTimestamp()});
    const incomplete=structuredClone(packet);
    delete incomplete.copies[Object.keys(incomplete.copies)[0]];
    await assertFails(write(0,incomplete));
    await assertFails(write(1,packet));
    const blocked=db.doc('users_private/DeliveryB/blocked/DeliveryA');
    await blocked.set({uid:'DeliveryA'});
    await assertFails(write(0,packet));
    await blocked.delete();
    const {deliverLinkedPost}=await import('../../../src/services/linkedDmTransport');
    const source=endpoints[0].ref(id).firestore as unknown as Firestore;
    await assert.rejects(deliverLinkedPost(source,thread,packet,()=>false));
    await deliverLinkedPost(source,thread,packet,()=>true);
    assert.deepEqual(await endpoints[0].connection.pending(),packet);
    await deliverLinkedPost(source,thread,packet,()=>true,true);
    await assert.rejects(deliverLinkedPost(source,thread,{...packet,device:'different'},()=>true,true));
    await assertFails(write(0,packet));
    await endpoints[0].connection.confirm(id);
    assert.ok(!JSON.stringify(packet).includes('private fixture'));
    console.log('21B bytes',JSON.stringify(packet).length,'copies',Object.keys(packet.copies).length);
    const corrupted=structuredClone(packet);
    const ids=Object.keys(corrupted.copies);
    corrupted.copies[ids[0]]=corrupted.copies[ids[1]];
    await assert.rejects(endpoints[1].connection.receive(corrupted));
    for(const endpoint of endpoints.slice(1)){
      const row=(await assertSucceeds(getDoc(endpoint.ref(id)))).data() as typeof packet;
      await assert.rejects(endpoint.afterBackup.receive(row));
      assert.equal((await endpoint.afterBackup.receive(row,true))?.text,'private fixture');
      assert.equal(await endpoint.connection.receive(row),undefined);
    }
    const messages=await Promise.all(endpoints.map((endpoint,i)=>endpoint.prepare('parallel'+i)));
    await Promise.all(messages.map((p,i)=>assertSucceeds(write(i,p))));
    for(const [i,p] of messages.entries()){
      await endpoints[i].connection.confirm(p.id);
      for(const [j,endpoint] of endpoints.entries()) if(i!==j)
        assert.equal((await endpoint.connection.receive(p))?.text,'parallel'+i);
    }
    assert.equal(reserveCalls,4);
    const {refreshOlmKeys,verifyOlmBundle,decryptOlm,encryptOlm}=await import('../../../src/crypto/olmDm');
    const target=pairs[1].identities[0], author=pairs[0].identities[0];
    const oldKeys=prekeysOf(target.bundle);
    const before=encryptOlm(author.account,undefined,target.bundle,oldKeys[23],thread,
      {id:crypto.randomUUID(),version:1,sender:users[0],recipient:users[1]},'before rotation');
    const key=(await unlockDeviceVault(pairs[1].first,testPassphrase)).deviceSigningKey;
    const fresh=await refreshOlmKeys(target.bundle,target.account,key);
    await verifyOlmBundle(fresh.bundle,users[1]);
    assert.equal(fresh.bundle.identity,target.bundle.identity);
    assert.ok(prekeysOf(fresh.bundle).every(k=>!oldKeys.includes(k)));
    const targetId=target.bundle.device.deviceId;
    const publish=()=>linkedDirectory(service,users[1],targetId,2,{op:'publish',bundle:fresh.bundle,previousSignature:target.bundle.signature});
    await assert.rejects(publish());
    await db.doc('deviceLifecycle/'+users[1]+'/linkedKeys/'+targetId).update({claims:Array.from({length:24},(_,i)=>String(i))});
    assert.ok((await linkedDirectory(service,users[1],targetId,2,{op:'directory',peer:users[0]})).refill);
    await publish();await publish();
    const reserved=await linkedDirectory(service,users[0],author.bundle.device.deviceId,2,{op:'reserve',targets:[targetId],
      peer:users[1],peerRevision:2,revisions:{[targetId]:target.bundle.signature}});
    assert.equal(reserved.keys?.[targetId],prekeysOf(fresh.bundle)[0]);
    assert.equal(reserved.replacements?.[0].signature,fresh.bundle.signature);
    assert.equal(decryptOlm(fresh.account,undefined,author.bundle,thread,before.message).text,'before rotation');
    const {confirmDmHistory}=await import('../security-server/historyRetention');
    const expired=crypto.randomUUID();
    const linkedRows=db.collection(path+'/linkedMessages');
    const batch=db.batch();
    batch.update(db.doc(path),{linkedDelivery:true});
    batch.set(linkedRows.doc(expired),{...packet,id:expired,createdAt:new Date(Date.now()-8*86400000)});
    for(let i=0;i<100;i++)batch.set(linkedRows.doc(crypto.randomUUID()),{createdAt:new Date()});
    await batch.commit();
    const votes=pairs.flatMap(p=>p.dir.bundles.map(b=>b.device));
    for(const device of votes){
      assert.ok((await linkedRows.doc(expired).get()).exists);
      assert.equal(await confirmDmHistory(service,thread,device.uid,device.deviceId,[expired],2),true);
    }
    assert.equal((await linkedRows.doc(expired).get()).exists,false);
    assert.ok((await linkedRows.doc(id).get()).exists);
    const stale=await endpoints[0].prepare('delayed');
    await db.doc('deviceLifecycle/DeliveryB').update({revision:3,deliveryDevices:[pairs[1].dir.bundles[0].device.deviceId]});
    await assertFails(write(0,stale));
    await assertFails(getDoc(endpoints[3].ref(id)));
  } finally {await deleteApp(app);}
});

test('Phase 3 enrolls a QR device once, denies a lost device and consumes the recovery backup', async (t) => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createLifecycleService } = await import('../security-server/lifecycle');
  const { unlockDeviceVault, exportAccountMaterial } = await import('../../../src/crypto/deviceKeys');
  const { createOlmIdentity } = await import('../../../src/crypto/olmDm');
  const { stageDeviceVault } = await import('../../../src/crypto/stageDeviceVault');
  const { approvePairing, createRecoveryBackup, finishPairing, newPairRequest, openRecoveryBackup, pairingCode, signAction }
    = await import('../../../src/crypto/deviceLifecycle');

  const uid = 'LifecycleUser';
  const peer = 'LifecyclePeer';
  const thread = uid > peer ? peer + '__' + uid : uid + '__' + peer;
  const db = verified(uid) as unknown as Firestore;
  const admin = initializeApp({ projectId }, 'phase3-emulator');
  try {
    const first = await createDeviceVault(uid, testPassphrase);
    const firstId = first.publicKeys.deviceId;
    const unlocked = await unlockDeviceVault(first, testPassphrase);
    const material = await exportAccountMaterial(first, testPassphrase);
    await createFirestoreDeviceDirectory(db, uid, () => true).registerFirst(first.publicKeys);
    const store = securityStore(getFirestore(admin));
    const oldCompatible = createLifecycleService(store, async (_, deviceId) => 'token-' + deviceId);
    const service = createLifecycleService(store, async (_, deviceId) => 'token-' + deviceId, true);
    const initial = await service.read(uid);
    const lifecycleRef = doc(db, 'deviceLifecycle', uid);
    const sessionProof = await signAction(uid, firstId, initial.revision, 'mls-session', null, unlocked.deviceSigningKey);
    assert.ok((await oldCompatible.execute(uid, sessionProof)).token);
    assert.equal((await getDoc(lifecycleRef)).exists(), false);
    const advanced = await Promise.all([service.execute(uid, sessionProof), service.execute(uid, sessionProof)]);
    const { token } = advanced[0];
    assert.equal(advanced[1].token, token);
    assert.equal(token, 'token-' + firstId);
    const materialized = (await getDoc(lifecycleRef)).data();
    assert.deepEqual(materialized, { ...initial, deliveryDevices: [firstId], mlsOriginalDevice: true });
    await Promise.all([1, 2].map(async () => {
      await service.execute(uid, await signAction(uid, firstId, initial.revision, 'mls-session', null, unlocked.deviceSigningKey));
    }));
    assert.deepEqual((await getDoc(lifecycleRef)).data(), materialized);
    await setDoc(doc(db, 'dmThreads', thread), {
      id: thread, participantIds: [uid, peer].sort(), lastMessageText: '', lastMessageSenderId: '',
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
    const legacyDmPath = 'dmThreads/' + thread + '/encryptedMessages/00000000-0000-0000-0000-000000000000';
    await assertSucceeds(getDoc(doc(db, legacyDmPath)));
    const oldClientRoute = await oldCompatible.execute(uid, await signAction(uid, firstId, initial.revision, 'dm-route', peer, unlocked.deviceSigningKey));
    assert.equal(oldClientRoute.token, 'token-' + firstId);
    assert.equal(oldClientRoute.linked, undefined);
    const recoveryPassphrase = 'another passphrase used for offline recovery';
    const backup = await createRecoveryBackup(uid, material, recoveryPassphrase);
    let saved = (await service.execute(uid, await signAction(uid, firstId, initial.revision, 'backup',
      backup.backup, unlocked.deviceSigningKey))).state;
    await assertFails(getDoc(doc(db, legacyDmPath)));
    await assertFails(setDoc(doc(db, 'deviceLifecycle', uid), { activeDeviceId: 'unapproved' }));
    await assertFails(getDoc(doc(verified(peer), 'deviceLifecycle', uid)));

    {
      const opened = await openRecoveryBackup(uid,saved.accountPublicKey,backup.backup,'code',backup.recoveryCode);
      const phone = await createDeviceVault(uid,testPassphrase,opened.material);
      const id = phone.publicKeys.deviceId;
      const key = (await unlockDeviceVault(phone,testPassphrase)).deviceSigningKey;
      const backupId = backup.backup.id;
      const request = async (rev:number, signer=key, proof=opened.proof) => {
        const claim = await signAction(uid,id,rev,'claim-backup',backupId,signer);
        return signAction(uid,id,rev,'add-with-backup',{device:phone.publicKeys,backupId,claim},proof);
      };
      const now = Math.floor(Date.now()/1000);
      const original = await createOlmIdentity(first.publicKeys,unlocked.deviceSigningKey);
      const prep = await signAction(uid,firstId,saved.revision,'prepare-linked',original.bundle,unlocked.deviceSigningKey);
      for(let i=0;i<2;i++) assert.equal((await service.execute(uid,prep)).state.revision,saved.revision);
      const other = await createOlmIdentity(first.publicKeys,unlocked.deviceSigningKey);
      await assert.rejects(service.execute(uid,await signAction(uid,firstId,saved.revision,'prepare-linked',other.bundle,unlocked.deviceSigningKey)));
      const action = await request(saved.revision);
      await assert.rejects(service.execute(uid,action));
      await assert.rejects(service.execute(uid,action,now-130));
      await assert.rejects(service.execute(uid,await request(saved.revision,unlocked.deviceSigningKey),now));
      await assert.rejects(service.execute(uid,await request(saved.revision,key,key),now));
      const linked = (await service.execute(uid,action,now)).state;
      assert.equal(linked.activeDeviceId,firstId);
      assert.equal(linked.activeEpoch,saved.activeEpoch);
      assert.deepEqual(linked.backup,saved.backup);
      assert.deepEqual(linked.deliveryDevices,[id,firstId].sort());
      await assert.rejects(service.execute(uid,action,now));
      const third = await createDeviceVault(uid,testPassphrase,opened.material);
      const thirdId = third.publicKeys.deviceId;
      const thirdKey = (await unlockDeviceVault(third,testPassphrase)).deviceSigningKey;
      const thirdClaim = await signAction(uid,thirdId,linked.revision,'claim-backup',backupId,thirdKey);
      await assert.rejects(service.execute(uid,await signAction(uid,thirdId,linked.revision,'add-with-backup',
        {device:third.publicKeys,backupId,claim:thirdClaim},opened.proof),now));
      for(const [device,signer] of [[id,key],[firstId,unlocked.deviceSigningKey]] as const) {
        assert.ok((await service.execute(uid,await signAction(uid,device,linked.revision,'linked-session',null,signer))).token);
      }
      const replacementPayload = {device:third.publicKeys,backupId,claim:thirdClaim,target:id};
      const replacement = await signAction(uid,thirdId,linked.revision,'replace-with-backup',replacementPayload,opened.proof);
      await assert.rejects(service.execute(uid,replacement,now-130));
      await assert.rejects(service.execute(uid,await signAction(uid,thirdId,linked.revision,'replace-with-backup',
        replacementPayload,thirdKey),now));
      await assert.rejects(service.execute(uid,await signAction(uid,thirdId,linked.revision,'replace-with-backup',
        {...replacementPayload,target:firstId},opened.proof),now)); // Primary replacement must stage new DM keys.
      const replacements = await Promise.allSettled([service.execute(uid,replacement,now),service.execute(uid,replacement,now)]);
      assert.equal(replacements.filter(result=>result.status==='fulfilled').length,1);
      const replaced = await service.read(uid);
      assert.equal(replaced.accountPublicKey,linked.accountPublicKey);
      assert.equal(replaced.activeDeviceId,firstId);
      assert.equal(replaced.activeEpoch,linked.activeEpoch);
      assert.deepEqual(replaced.deliveryDevices,[firstId,thirdId].sort());
      assert.deepEqual(replaced.backup,linked.backup);
      await assert.rejects(service.execute(uid,await signAction(uid,id,replaced.revision,'linked-session',null,key)));
      for(const [device,signer] of [[thirdId,thirdKey],[firstId,unlocked.deviceSigningKey]] as const) {
        assert.ok((await service.execute(uid,await signAction(uid,device,replaced.revision,'linked-session',null,signer))).token);
      }
      saved = (await service.execute(uid,await signAction(uid,firstId,replaced.revision,'revoke',{target:thirdId},unlocked.deviceSigningKey))).state;
    }
    const pending = await newPairRequest(uid);
    const approval = await approvePairing(pending.request, uid, firstId, saved.revision,
      unlocked.deviceSigningKey, material, await pairingCode(pending.request));
    const transferred = await finishPairing(pending, approval, saved);
    function newProfile() {
      let saved: Awaited<ReturnType<typeof createDeviceVault>> | undefined;
      return {
        async read() { return saved; },
        async add(vault: Awaited<ReturnType<typeof createDeviceVault>>) {
          assert.equal(saved, undefined);
          saved = structuredClone(vault);
        },
        async markRegistered(_uid: string, id: string) {
          assert.equal(saved?.publicKeys.deviceId, id);
          saved = { ...saved!, registered: true };
        },
      };
    }
    const nextProfile = newProfile();
    const prepareNext = () => stageDeviceVault('emulated-qr', uid, nextProfile, transferred,
      undefined, (id) => Boolean(saved.devices[id]));
    const { vault: next, keys: nextKeys } = await prepareNext();
    const nextId = next.publicKeys.deviceId;
    assert.equal(next.localUnlock?.key.extractable, false);
    assert.equal((await prepareNext()).vault.publicKeys.deviceId, nextId);
    const claim = await signAction(uid, nextId, saved.revision, 'pair-device', pending.request.id,
      pending.claimSigner, pending.request.expires);
    const add = await signAction(uid, nextId, saved.revision, 'add', { device: next.publicKeys, grant: approval.grant, claim }, nextKeys.deviceSigningKey);
    const added = (await service.execute(uid, add)).state;
    const linked = createLifecycleService(securityStore(getFirestore(admin)),async (_,id,revision)=>id+'-'+revision);
    const pairDb = (id:string,rev=added.revision)=>env.authenticatedContext(uid,{email_verified:true,covoDevice:id,covoRoster:rev}).firestore();
    const pairSlot = (id:string)=>'deviceLifecycle/'+uid+'/exchange/'+id;
    const pc=pairDb(firstId), mobile=pairDb(nextId);
    for (const [id,key] of [[firstId,unlocked.deviceSigningKey],[nextId,nextKeys.deviceSigningKey]] as const) {
      const session=await linked.execute(uid,await signAction(uid,id,added.revision,'linked-session',null,key));
      assert.equal(session.token,id+'-'+added.revision);
    }
    const {encryptOlm,prekeysOf}=await import('../../../src/crypto/olmDm');
    const left=await createOlmIdentity(first.publicKeys,unlocked.deviceSigningKey);
    const right=await createOlmIdentity(next.publicKeys,nextKeys.deviceSigningKey);
    const {exchangeDeviceProbe}=await import('../../../src/services/linkedDeviceExchange');
    const desktopProbe=await exchangeDeviceProbe(pc as unknown as Firestore,added,left,right.bundle,()=>true);
    const phoneProbe=await exchangeDeviceProbe(mobile as unknown as Firestore,added,right,left.bundle,()=>true);
    const packet={receiver:nextId,revision:added.revision,wire:'A'.repeat(64),sent:serverTimestamp()};
    await assertFails(setDoc(doc(pairDb(firstId,added.revision-1),pairSlot(firstId)),packet));
    await assertFails(setDoc(doc(mobile,pairSlot(firstId)),packet));
    await Promise.all([desktopProbe.send(),phoneProbe.send()]);
    assert.deepEqual(await Promise.all([desktopProbe.receive(),phoneProbe.receive()]),[true,true]);
    await assert.rejects(desktopProbe.send());
    await assert.rejects(phoneProbe.receive());
    assert.equal(added.devices[nextId].revoked, false);
    assert.equal(added.activeDeviceId, firstId);
    await assert.rejects(service.execute(uid, add));
    await assert.rejects(service.execute(peer, add));

    const dmPath = legacyDmPath;
    const oldToken = env.authenticatedContext(uid, { email_verified: true, covoDevice: firstId }).firestore();
    const newToken = env.authenticatedContext(uid, { email_verified: true, covoDevice: nextId }).firestore();
    await assertSucceeds(getDoc(doc(oldToken, dmPath)));
    await assertFails(getDoc(doc(newToken, dmPath)));
    await getFirestore(admin).doc(dmPath).set({
      id: dmPath.split('/').at(-1), sender: peer, recipient: uid, version: 1, messageType: 0,
      sessionId: 'A'.repeat(43), ciphertext: 'AAAA', createdAt: new Date(),
    });

    const { onSnapshot, disableNetwork, enableNetwork, getDocsFromServer } = await import('firebase/firestore');
    const oldInbox = query(collection(oldToken, 'dmThreads', thread, 'encryptedMessages'), limit(100));
    let connected!: () => void;
    const initialInbox = new Promise<void>((resolve) => { connected = resolve; });
    let denied!: (code: string) => void;
    const oldInboxDenied = new Promise<string>((resolve) => { denied = resolve; });
    const oldInboxReadIds: string[] = [];
    const stopOldInbox = onSnapshot(oldInbox, (snapshot) => {
      if (snapshot.metadata.fromCache) return;
      oldInboxReadIds.push(...snapshot.docs.map((row) => row.id));
      connected();
    }, (error) => denied(error.code));
    t.after(stopOldInbox);
    const withDeadline = async <T>(step: Promise<T>, label: string) => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([step, new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error(label)), 7000);
        })]);
      } finally { clearTimeout(deadline); }
    };
    await withDeadline(initialInbox, 'Lost device never opened the initial inbox');
    assert.deepEqual(oldInboxReadIds, [dmPath.split('/').at(-1)]);

    const freshOlm = await createOlmIdentity(next.publicKeys, nextKeys.deviceSigningKey);
    const revoke = await signAction(uid, nextId, added.revision, 'revoke', { target: firstId, bundle: freshOlm.bundle }, nextKeys.deviceSigningKey);
    const revoked = (await service.execute(uid, revoke)).state;
    assert.equal(revoked.devices[firstId].revoked, true);
    assert.ok(revoked.devices[firstId].revokedAt);
    await assertFails(getDoc(doc(pc,pairSlot(nextId))));
    await assertFails(setDoc(doc(pc,pairSlot(firstId)),{receiver:nextId,revision:added.revision,wire:'A'.repeat(64),sent:serverTimestamp()}));
    await assert.rejects(linked.execute(uid,await signAction(uid,firstId,revoked.revision,'linked-session',null,unlocked.deviceSigningKey)));
    assert.equal(revoked.activeDeviceId, nextId);
    await assertFails(getDoc(doc(oldToken, dmPath)));
    await assertSucceeds(getDoc(doc(newToken, dmPath)));
    await assert.rejects(service.execute(uid, await signAction(uid, firstId, revoked.revision, 'session', null, unlocked.deviceSigningKey)));
    const enabled = await service.execute(uid, await signAction(uid, nextId, revoked.revision, 'session', null, nextKeys.deviceSigningKey));
    assert.equal(enabled.token, 'token-' + nextId);

    const opened = await openRecoveryBackup(uid, material.publicKey, backup.backup, 'code', backup.recoveryCode);
    const restoredProfile = newProfile();
    const { vault: restored, keys: newKeys, secret: restoredSecret } = await stageDeviceVault('emulated-recovery',
      uid, restoredProfile, opened.material, undefined, (id) => Boolean(revoked.devices[id]));
    const newOlm = await createOlmIdentity(restored.publicKeys, newKeys.deviceSigningKey);
    const rotation = await createRecoveryBackup(uid, opened.material, 'new recovery phrase after restoring this device');
    const recover = await signAction(uid, restored.publicKeys.deviceId, revoked.revision, 'recover', {
      device: restored.publicKeys, bundle: newOlm.bundle, backupId: backup.backup.id, replacementBackup: rotation.backup,
    }, opened.proof);
    const recovered = (await service.execute(uid, recover)).state;
    assert.equal(recovered.accountPublicKey, material.publicKey);
    assert.equal(recovered.activeDeviceId, restored.publicKeys.deviceId);
    assert.equal(recovered.devices[nextId].revoked, true);
    assert.equal(recovered.backup?.id, rotation.backup.id);
    assert.equal(JSON.stringify(recover.payload).includes(restoredSecret), false);
    assert.equal(JSON.stringify(recover.payload).includes(rotation.recoveryCode), false);
    await assert.rejects(service.execute(uid, await signAction(uid, restored.publicKeys.deviceId, recovered.revision, 'recover',
      recover.payload, opened.proof)));
    await assertFails(getDoc(doc(newToken, dmPath)));

    const { createOlmDmDirectory } = await import('../../../src/services/firestoreOlmDm');

    const restoredDb = env.authenticatedContext(uid, { email_verified: true, covoDevice: restored.publicKeys.deviceId }).firestore() as unknown as Firestore;
    const restoredDirectory = createOlmDmDirectory(restoredDb, uid, () => true);
    const peerDb = verified(peer) as unknown as Firestore;
    const peerVault = await createDeviceVault(peer, testPassphrase);
    const peerKeys = await unlockDeviceVault(peerVault, testPassphrase);
    await createFirestoreDeviceDirectory(peerDb, peer, () => true).registerFirst(peerVault.publicKeys);
    const peerDirectory = createOlmDmDirectory(peerDb, peer, () => true);
    const peerIdentity = await createOlmIdentity(peerVault.publicKeys, peerKeys.deviceSigningKey);
    await peerDirectory.publish(peerIdentity.bundle);
    const newBundle = (await peerDirectory.read(uid))!;
    assert.equal(newBundle.epoch, recovered.activeEpoch);
    const slot = await peerDirectory.conversation(thread, newBundle).reserve(newBundle);
    assert.ok(prekeysOf(newBundle).includes(slot));
    const peerBundle = (await restoredDirectory.read(peer))!;
    let closeInbox = () => {};
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        deadline = setTimeout(() => reject(new Error('Rotated device inbox timed out')), 10_000);
        closeInbox = restoredDirectory.conversation(thread, peerBundle, recovered.activeEpoch).subscribe({}, async (records, complete) => {
          if (!complete) return;
          assert.equal(records.length, 1);
          assert.equal(records[0].cursor.id, dmPath.split('/').at(-1));
          assert.equal(records[0].envelope, undefined);
          resolve();
        }, reject);
      });
    } finally { clearTimeout(deadline); closeInbox(); }
    const restoredSlot = await assertSucceeds(restoredDirectory.conversation(thread, peerBundle, recovered.activeEpoch).reserve(peerBundle));

    const id = crypto.randomUUID();
    const { message } = encryptOlm(peerIdentity.account, undefined, newBundle, slot, thread,
      { version: 1, id, sender: peer, recipient: uid }, 'rotated recipient verification');
    const envelope = { ...message, senderIdentity: peerIdentity.bundle.identity, recipientIdentity: newBundle.identity };
    const oldPeer = { ...freshOlm.bundle, epoch: revoked.activeEpoch };
    const staleEnvelope = { ...envelope, recipientIdentity: oldPeer.identity };
    await assert.rejects(peerDirectory.conversation(thread, oldPeer).send(staleEnvelope), /Peer key changed/);
    const encrypted = doc(peerDb, 'dmThreads', thread, 'encryptedMessages', id);
    await assertFails(setDoc(encrypted, { ...staleEnvelope, recipientEpoch: newBundle.epoch, createdAt: serverTimestamp() }));
    await assertFails(setDoc(encrypted, { ...envelope, recipientEpoch: revoked.activeEpoch, createdAt: serverTimestamp() }));
    assert.equal((await getDoc(encrypted)).exists(), false);
    await assertSucceeds(setDoc(encrypted, { ...envelope, recipientEpoch: newBundle.epoch, createdAt: serverTimestamp() }));
    assert.equal(await withDeadline(oldInboxDenied, 'The authorized update did not close the revoked inbox'), 'permission-denied');
    assert.equal(oldInboxReadIds.includes(id), false);
    await disableNetwork(oldToken);
    await enableNetwork(oldToken);
    await assertFails(getDocsFromServer(oldInbox));
    const restoredId = crypto.randomUUID();
    const restoredPacket = encryptOlm(newOlm.account, undefined, peerBundle, restoredSlot, thread,
      { version: 1, id: restoredId, sender: uid, recipient: peer }, 'active sender verification').message;
    const restoredEnvelope = { ...restoredPacket, senderIdentity: newBundle.identity, recipientIdentity: peerBundle.identity };
    const oldDirectory = createOlmDmDirectory(oldToken as unknown as Firestore, uid, () => true);
    await assert.rejects(oldDirectory.conversation(thread, peerBundle).send(restoredEnvelope), /document access denied/);
    await assertSucceeds(restoredDirectory.conversation(thread, peerBundle, recovered.activeEpoch).send(restoredEnvelope));

    const current = await service.read(uid);
    const previousBackup = await openRecoveryBackup(uid,current.accountPublicKey,rotation.backup,'code',rotation.recoveryCode);
    const reinstalled = await createDeviceVault(uid,testPassphrase,previousBackup.material);
    const reinstalledKeys = await unlockDeviceVault(reinstalled,testPassphrase);
    const reinstalledId = reinstalled.publicKeys.deviceId;
    const replacementOlm = await createOlmIdentity(reinstalled.publicKeys,reinstalledKeys.deviceSigningKey);
    const replacementClaim = await signAction(uid,reinstalledId,current.revision,'claim-backup',rotation.backup.id,reinstalledKeys.deviceSigningKey);
    const reinstall = await signAction(uid,reinstalledId,current.revision,'replace-with-backup',{
      device:reinstalled.publicKeys,backupId:rotation.backup.id,claim:replacementClaim,
      target:restored.publicKeys.deviceId,bundle:replacementOlm.bundle,
    },previousBackup.proof);
    const reinstalledRoster = (await service.execute(uid,reinstall,Math.floor(Date.now()/1000))).state;
    assert.equal(reinstalledRoster.activeDeviceId,reinstalledId);
    assert.equal(reinstalledRoster.activeEpoch,current.revision+1);
    assert.equal(reinstalledRoster.accountPublicKey,current.accountPublicKey);
    assert.deepEqual(reinstalledRoster.deliveryDevices,[reinstalledId]);
    assert.equal(reinstalledRoster.devices[restored.publicKeys.deviceId].revoked,true);
    await assertFails(getDocsFromServer(collection(restoredDb,'dmThreads',thread,'encryptedMessages')));
    assert.equal((await peerDirectory.read(uid))?.identity,replacementOlm.bundle.identity);

    const historyAction = (historyDevice:string, signer:CryptoKey, peerKey=peerVault.publicKeys.accountSigningPublicKey, linked=false) =>
      signAction(uid,historyDevice,reinstalledRoster.revision,'history-access',{peer,peerKey,linked},signer);
    const signedHistory = await historyAction(reinstalledId,reinstalledKeys.deviceSigningKey);
    assert.deepEqual((await service.execute(uid,signedHistory)).historyHeads,{head:restoredId,legacy:null});
    assert.equal((await service.read(uid)).revision,reinstalledRoster.revision);
    await assert.rejects(service.execute(uid,await historyAction(restored.publicKeys.deviceId,newKeys.deviceSigningKey)));
    await assert.rejects(service.execute(uid,await historyAction(reinstalledId,reinstalledKeys.deviceSigningKey,material.publicKey)));
    await assert.rejects(service.execute(uid,await historyAction(reinstalledId,reinstalledKeys.deviceSigningKey,undefined,true)));
    const laterId=crypto.randomUUID();
    const adminDb=getFirestore(admin);
    const incomingPath='dmThreads/'+thread+'/encryptedMessages/'+laterId;
    await adminDb.doc(incomingPath).set({createdAt:new Date(Date.now()+1000),id:laterId});
    assert.deepEqual((await service.execute(uid,signedHistory)).historyHeads,{head:laterId,legacy:null});
    const block=adminDb.doc('users_private/'+peer+'/blocked/'+uid);
    await block.set({uid});
    await assert.rejects(service.execute(uid,signedHistory));
    await block.delete();
    await adminDb.doc('dmThreads/'+thread).delete();
    await assert.rejects(service.execute(uid,signedHistory));
  } finally { await deleteApp(admin); }
});

test('MLS linked device revocation, account-wide leave and ban', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createMlsGroupService, GroupAccessError } = await import('../security-server/mlsGroups');
  const mls = await import('../../../src/crypto/mlsGroup');
  const { unlockDeviceVault } = await import('../../../src/crypto/deviceKeys');
  const { signAction } = await import('../../../src/crypto/deviceLifecycle');

  const admin = initializeApp({ projectId }, 'linked-mls');
  const db = getFirestore(admin);
  const service = createMlsGroupService(securityStore(db));
  const server = 'linked-server';
  const channel = 'general';
  const group = server + '/' + channel;
  try {
    const people = await Promise.all(['LinkedOwner','LinkedPeer','LinkedPeer','LinkedPeer'].map(async (uid) => {
      const vault = await createDeviceVault(uid, testPassphrase);
      const keys = await unlockDeviceVault(vault, testPassphrase);

      const actor = { uid, device: vault.publicKeys.deviceId };
      const prepared = await mls.newMlsPackage(uid, actor.device);
      const label = [group, prepared.join.packageId, prepared.join.keyPackage];
      const proof = await signAction(uid, actor.device, 0, 'mls-package', label, keys.deviceSigningKey);
      return { actor, prepared, proof, signer:keys.deviceSigningKey, keys:vault.publicKeys };
    }));
    const [owner,pc,phone,replacement]=people;
    const root='servers/'+server;
    await db.doc(root).set({ownerId:owner.actor.uid});
    await db.doc(root+'/channels/general').set({type:'text'});
    async function register(...devices:typeof people){
      const uid=devices[0].actor.uid;
      await db.doc(root+'/members/'+uid).set({uid,joinedAt:new Date(10_000)});
      await db.doc('deviceLifecycle/'+uid).set({activeDeviceId:devices[0].actor.device,
        deliveryDevices:devices.map(p=>p.actor.device),
        devices:Object.fromEntries(devices.map(p=>[p.actor.device,{keys:p.keys,revoked:false}]))});
    }
    await register(owner); await register(pc,phone);
    async function request(person: typeof owner, op: 'init' | 'join') {
      return service.execute(person.actor, server, channel, {
        op, id: person.prepared.join.packageId, keyPackage: person.prepared.join.keyPackage, proof: person.proof,
      });
    }
    const signal = (person: typeof owner) => doc(env.authenticatedContext(person.actor.uid, {
      email_verified: true, covoDevice: person.actor.device,
    }).firestore(), 'servers', server, 'channels', channel, 'mls', 'signal');
    assert.equal((await assertSucceeds(getDoc(signal(owner)))).exists(), false);
    await request(owner, 'init');
    assert.deepEqual((await assertSucceeds(getDoc(signal(owner)))).data(), { seq: 0, revision: 0 });
    await assertFails(setDoc(signal(owner), { seq: 10, revision: 0 }));
    await assertFails(getDoc(doc(verified(owner.actor.uid), signal(owner).path)));
    let ownerState = await mls.newMlsGroup(group, owner.prepared);
    async function rekey() {
      const room = (await service.read(owner.actor, server, channel, 0)).room!;
      const id = crypto.randomUUID();
      const encrypted = await mls.commitMlsChange(group, ownerState, room, id);
      const command = { op: 'commit', id, seq: room.seq, epoch: room.epoch, revision: room.revision, wire: encrypted.wire,
        ...(encrypted.welcome ? { welcome: encrypted.welcome } : {}) };
      await service.execute(owner.actor, server, channel, command);
      await service.execute(owner.actor, server, channel, command);
      ownerState = encrypted.state;
      return room;
    }
    async function send(text: string) {
      const room = (await service.read(owner.actor, server, channel, 0)).room!;
      const id = crypto.randomUUID();
      const result = await mls.encryptMlsMessage(group, ownerState, room, id, owner.actor.uid, text);
      await service.execute(owner.actor, server, channel, { op: 'send', id, seq: room.seq, epoch: room.epoch, wire: result.wire });
      ownerState = result.state;
      const entry = (await service.read(owner.actor, server, channel, room.seq)).events[0];
      assert.equal(entry.id, id);
      const grant = (await db.doc(root+'/channels/general/mls/receiptAccess').get()).data()!.grant;
      assert.equal(typeof grant,'string');
      assert.deepEqual((await assertSucceeds(getDoc(signal(owner)))).data(), {
        seq: entry.seq, revision: room.revision, event: entry, moderationSeq: 0, grant,
      });
      assert.equal(JSON.stringify(entry).includes(text), false);
      return entry;
    }

    await request(pc,'join');await rekey();
    await request(phone,'join');await rekey();
    const reads = (p: typeof owner) => getDocs(query(collection(signal(p).firestore,
      root + '/channels/general/mls/state/readReceipts'), where('author', '==', p.actor.uid), orderBy('markedAt','desc'), limit(1)));
    await assertSucceeds(reads(phone));
    await assertSucceeds(getDoc(signal(phone)));
    const from=(p:typeof owner)=>service.read(p.actor,server,channel,0);
    assert.equal((await from(pc)).events[1].welcome,undefined);
    const joined=(await from(phone)).events[0];
    const phoneState=await mls.acceptMlsWelcome(group,phone.prepared,joined);
    const roster=(await from(pc)).room!.roster;
    await db.doc('deviceLifecycle/'+phone.actor.uid).update({['devices.'+phone.actor.device+'.revoked']:true,deliveryDevices:[pc.actor.device]});
    await assertFails(getDoc(signal(phone)));
    await assertFails(reads(phone));
    await assertSucceeds(reads(pc));
    await assertSucceeds(getDoc(signal(pc)));
    await assert.rejects(from(phone));
    assert.deepEqual((await rekey()).removals,[phone.actor.uid+':'+phone.actor.device]);
    const post=await send('only pc');
    const permission = db.doc(root+'/channels/general/mls/receiptAccess');
    const savedAccess = (await permission.get()).data()!;
    await permission.update({grant:randomUUID()});
    await assertFails(getDoc(signal(pc)));
    await permission.set(savedAccess);
    await assertFails(setDoc(doc(signal(pc).firestore,permission.path),savedAccess));
    const checkpoint={seq:post.seq,moderation:0,member:10_000};
    await assert.rejects(mls.receiveMlsEvent(group,phoneState,roster,post));
    assert.equal((await from(pc)).events.at(-1)?.id,post.id);
    assert.equal((await assertSucceeds(getDoc(signal(pc)))).data()?.event.id, post.id);
    await assertFails(getDoc(signal(phone)));
    await register(pc,replacement);
    await assertFails(reads(replacement));
    await assertFails(getDoc(signal(replacement)));
    await db.doc(root+'/members/'+pc.actor.uid).update({ joinedAt: new Date(11_000) });
    await assertFails(reads(pc));
    await assertFails(getDoc(signal(pc)));
    await db.doc(root+'/members/'+pc.actor.uid).update({ joinedAt: new Date(10_000) });
    await request(replacement,'join');await rekey();
    const verifiedBackup = await service.checkHistory(replacement.actor,server,channel,checkpoint);
    assert.deepEqual(verifiedBackup.events,[]);
    assert.ok(verifiedBackup.room!.seq>checkpoint.seq);
    await assert.rejects(service.checkHistory(phone.actor,server,channel,checkpoint));
    await assert.rejects(service.checkHistory(replacement.actor,server,channel,{...checkpoint,seq:checkpoint.seq-1}));
    await assert.rejects(service.checkHistory(replacement.actor,server,channel,{...checkpoint,moderation:1}));
    const member=db.doc(root+'/members/'+pc.actor.uid);
    await member.update({joinedAt:new Date(11_000)});
    await assert.rejects(service.checkHistory(replacement.actor,server,channel,checkpoint));
    await member.update({joinedAt:new Date(10_000)});
    await assertSucceeds(reads(replacement));
    await service.execute(replacement.actor,server,channel,{op:'leave'});
    for(const p of [pc,replacement]) await assertFails(reads(p));
    await assert.rejects(service.checkHistory(replacement.actor,server,channel,checkpoint));
    for(const p of [pc,replacement]) assert.deepEqual((await from(p)).events,[]);
    await rekey();assert.equal((await from(owner)).room!.roster.length,1);
    for(const p of [pc,replacement]){

      const prepared=await mls.newMlsPackage(p.actor.uid,p.actor.device);
      const proof=await signAction(p.actor.uid,p.actor.device,0,'mls-package',[group,prepared.join.packageId,prepared.join.keyPackage],p.signer);
      await request({...p,prepared,proof},'join');await rekey();
    }
    await service.execute(owner.actor,server,channel,{op:'ban',target:pc.actor.uid});
    for(const p of [pc,replacement]) await assertFails(reads(p));
    await assertSucceeds(reads(owner));
    for(const p of [pc,replacement]) {await assert.rejects(from(p));await assert.rejects(request(p,'join'));}
    await rekey();assert.equal((await from(owner)).room!.roster.length,1);
  } finally {await deleteApp(admin);}
});

test('MLS channel enforces membership rekeying and excludes removed devices after leave and ban', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createMlsGroupService, GroupAccessError } = await import('../security-server/mlsGroups');
  const mls = await import('../../../src/crypto/mlsGroup');
  const { unlockDeviceVault } = await import('../../../src/crypto/deviceKeys');
  const { signAction } = await import('../../../src/crypto/deviceLifecycle');

  const admin = initializeApp({ projectId }, 'phase4-emulator');
  const db = getFirestore(admin);
  const service = createMlsGroupService(securityStore(db));
  const server = 'mls-server';
  const channel = 'general';
  const group = server + '/' + channel;
  try {
    const people = await Promise.all(['MlsOwner', 'MlsLeaver', 'MlsBanned', 'MlsOffline', 'MlsLost'].map(async (uid) => {
      const vault = await createDeviceVault(uid, testPassphrase);
      const keys = await unlockDeviceVault(vault, testPassphrase);
      await createFirestoreDeviceDirectory(verified(uid) as unknown as Firestore, uid, () => true).registerFirst(vault.publicKeys);
      const actor = { uid, device: vault.publicKeys.deviceId };
      const prepared = await mls.newMlsPackage(uid, actor.device);
      const label = [group, prepared.join.packageId, prepared.join.keyPackage];
      const proof = await signAction(uid, actor.device, 0, 'mls-package', label, keys.deviceSigningKey);
      return { actor, prepared, proof };
    }));
    const [owner, leaver, banned, offline, lost] = people;
    await Promise.all([
      db.doc('servers/' + server).set({ ownerId: owner.actor.uid }),
      db.doc('servers/' + server + '/channels/' + channel).set({ type: 'text' }),
      ...people.map(({ actor }) => db.doc('servers/' + server + '/members/' + actor.uid).set({ uid: actor.uid })),
    ]);
    async function request(person: typeof owner, op: 'init' | 'join') {
      return service.execute(person.actor, server, channel, {
        op, id: person.prepared.join.packageId, keyPackage: person.prepared.join.keyPackage, proof: person.proof,
      });
    }
    const signal = (person: typeof owner) => doc(env.authenticatedContext(person.actor.uid, {
      email_verified: true, covoDevice: person.actor.device,
    }).firestore(), 'servers', server, 'channels', channel, 'mls', 'signal');
    assert.equal((await assertSucceeds(getDoc(signal(owner)))).exists(), false);
    await request(owner, 'init');
    assert.deepEqual((await assertSucceeds(getDoc(signal(owner)))).data(), { seq: 0, revision: 0 });
    await assertFails(setDoc(signal(owner), { seq: 10, revision: 0 }));
    await assertFails(getDoc(doc(verified(owner.actor.uid), signal(owner).path)));
    const wrongDevice = env.authenticatedContext(owner.actor.uid, {
      email_verified: true, covoDevice: leaver.actor.device,
    }).firestore();
    await assertFails(getDoc(doc(wrongDevice, signal(owner).path)));
    const nonMember = env.authenticatedContext('MlsNonMember', {
      email_verified: true, covoDevice: owner.actor.device,
    }).firestore();
    await assertFails(getDoc(doc(nonMember, signal(owner).path)));
    let ownerState = await mls.newMlsGroup(group, owner.prepared);
    async function rekey() {
      const room = (await service.read(owner.actor, server, channel, 0)).room!;
      const id = crypto.randomUUID();
      const encrypted = await mls.commitMlsChange(group, ownerState, room, id);
      const command = { op: 'commit', id, seq: room.seq, epoch: room.epoch, revision: room.revision, wire: encrypted.wire,
        ...(encrypted.welcome ? { welcome: encrypted.welcome } : {}) };
      await service.execute(owner.actor, server, channel, command);
      await service.execute(owner.actor, server, channel, command);
      ownerState = encrypted.state;
      return room;
    }
    async function send(text: string) {
      const room = (await service.read(owner.actor, server, channel, 0)).room!;
      const id = crypto.randomUUID();
      const result = await mls.encryptMlsMessage(group, ownerState, room, id, owner.actor.uid, text);
      await service.execute(owner.actor, server, channel, { op: 'send', id, seq: room.seq, epoch: room.epoch, wire: result.wire });
      ownerState = result.state;
      const entry = (await service.read(owner.actor, server, channel, room.seq)).events[0];
      assert.equal(entry.id, id);
      assert.deepEqual((await assertSucceeds(getDoc(signal(owner)))).data(), { seq: entry.seq, revision: room.revision });
      assert.equal(JSON.stringify(entry).includes(text), false);
      return entry;
    }
    const staleRoom = (await service.read(owner.actor, server, channel, 0)).room!;
    const staleId = crypto.randomUUID();
    const stale = await mls.encryptMlsMessage(group, ownerState, staleRoom, staleId, owner.actor.uid, 'old epoch');
    await request(leaver, 'join');
    await assert.rejects(service.execute(owner.actor, server, channel, {
      op: 'send', id: staleId, seq: staleRoom.seq, epoch: staleRoom.epoch, wire: stale.wire,
    }), (error: unknown) => error instanceof GroupAccessError && error.status === 409);
    await rekey();
    const joined = (await service.read(leaver.actor, server, channel, 0)).events[0];
    let leaverState = await mls.acceptMlsWelcome(group, leaver.prepared, joined);
    await request(banned, 'join');
    const beforeThird = await rekey();
    const thirdCommit = (await service.read(leaver.actor, server, channel, joined.seq)).events[0];
    assert.equal(thirdCommit.welcome, undefined);
    leaverState = (await mls.receiveMlsEvent(group, leaverState, beforeThird.roster, thirdCommit)).state;
    const thirdWelcome = (await service.read(banned.actor, server, channel, 0)).events[0];
    let bannedState = await mls.acceptMlsWelcome(group, banned.prepared, thirdWelcome);
    const leaverMember = db.doc('servers/' + server + '/members/' + leaver.actor.uid);
    const bannedMember = db.doc('servers/' + server + '/members/' + banned.actor.uid);
    await leaverMember.update({ permissions: { ...DEFAULT_MEMBER_PERMISSIONS, kickMembers: true } });
    await bannedMember.update({ permissions: { ...DEFAULT_MEMBER_PERMISSIONS, administrator: true } });
    await assert.rejects(service.execute(leaver.actor, server, channel, { op: 'ban', target: banned.actor.uid }));
    await leaverMember.update({ permissions: DEFAULT_MEMBER_PERMISSIONS });
    await bannedMember.update({ permissions: DEFAULT_MEMBER_PERMISSIONS });
    const beforeLeave = (await service.read(owner.actor, server, channel, 0)).room!;
    await service.execute(leaver.actor, server, channel, { op: 'leave' });
    assert.deepEqual((await service.read(leaver.actor, server, channel, 0)).events, []);
    await rekey();
    const leaveCommit = (await service.read(banned.actor, server, channel, thirdWelcome.seq)).events[0];
    bannedState = (await mls.receiveMlsEvent(group, bannedState, beforeLeave.roster, leaveCommit)).state;
    await assert.rejects(mls.receiveMlsEvent(group, leaverState, beforeLeave.roster, leaveCommit));
    const afterLeave = await send('only remaining members after leave');
    await assert.rejects(mls.receiveMlsEvent(group, leaverState, beforeLeave.roster, afterLeave));
    const beforeBan = (await service.read(owner.actor, server, channel, 0)).room!;
    bannedState = (await mls.receiveMlsEvent(group, bannedState, beforeBan.roster, afterLeave)).state;
    await service.execute(owner.actor, server, channel, { op: 'ban', target: banned.actor.uid });
    const ownerAudit = collection(verified(owner.actor.uid), 'servers', server, 'audit');
    const regularAudit = collection(verified(leaver.actor.uid), 'servers', server, 'audit');
    await assertFails(getDocs(query(regularAudit, limit(30))));
    await assertFails(getDocs(ownerAudit));
    const auditRows = await assertSucceeds(getDocs(query(ownerAudit, limit(30))));
    assert.equal(auditRows.docs[0]?.data().targetId, banned.actor.uid);
    await assertFails(setDoc(doc(ownerAudit, 'forged'), { action: 'channelBan' }));
    await assertFails(getDoc(signal(banned)));
    await assert.rejects(service.read(banned.actor, server, channel, 0));
    await assert.rejects(request(banned, 'join'));
    await rekey();
    const banCommit = (await service.read(owner.actor, server, channel, afterLeave.seq)).events[0];
    await assert.rejects(mls.receiveMlsEvent(group, bannedState, beforeBan.roster, banCommit));
    const afterBan = await send('only remaining members after ban');
    await assert.rejects(mls.receiveMlsEvent(group, bannedState, beforeBan.roster, afterBan));
    // Concurrent join requests queue separately. Only one commit can advance a given epoch and sequence.
    await Promise.all([request(offline, 'join'), request(lost, 'join')]);
    const pending = (await service.read(owner.actor, server, channel, 0)).room!;
    assert.deepEqual(new Set(pending.joins.map(({ uid }) => uid)), new Set([offline.actor.uid, lost.actor.uid]));
    const candidates = await Promise.all(Array.from({ length: 2 }, async () => {
      const id = crypto.randomUUID();
      const encrypted = await mls.commitMlsChange(group, ownerState, pending, id);
      return { state: encrypted.state, command: { op: 'commit', id, seq: pending.seq, epoch: pending.epoch,
        revision: pending.revision, wire: encrypted.wire, welcome: encrypted.welcome } };
    }));
    const outcomes = await Promise.allSettled(candidates.map(({ command }) => service.execute(owner.actor, server, channel, command)));
    const winner = outcomes.findIndex(({ status }) => status === 'fulfilled');
    assert.notEqual(winner, -1);
    const rejected = outcomes[1 - winner];
    assert.ok(rejected.status === 'rejected' && rejected.reason instanceof GroupAccessError && rejected.reason.status === 409);
    ownerState = candidates[winner].state;
    await rekey();
    const offlineWelcome = (await service.read(offline.actor, server, channel, 0)).events[0];
    let offlineState = await mls.acceptMlsWelcome(group, offline.prepared, offlineWelcome);
    let offlineRoster = offlineWelcome.roster!;
    const beforeRevocation = await send('waiting for the offline member');
    const lostDelivery = await service.read(lost.actor, server, channel, 0);
    const [lostWelcome, ...lostEvents] = lostDelivery.events;
    let lostState = await mls.acceptMlsWelcome(group, lost.prepared, lostWelcome);
    let lostRoster = lostWelcome.roster!;
    for (const event of lostEvents) {
      ({ state: lostState, roster: lostRoster } = await mls.receiveMlsEvent(group, lostState, lostRoster, event));
    }

    // Seed the authorized lifecycle transition, then reuse the old device claim for both read and write.
    await db.doc('deviceLifecycle/' + lost.actor.uid).set({
      activeDeviceId: null,
      devices: { [lost.actor.device]: { revoked: true } },
    });
    await assertFails(getDoc(signal(lost)));
    const oldId = crypto.randomUUID();
    const old = await mls.encryptMlsMessage(group, lostState, lostDelivery.room!, oldId, lost.actor.uid, 'offline lost device');
    await assert.rejects(service.read(lost.actor, server, channel, beforeRevocation.seq),
      (error: unknown) => error instanceof GroupAccessError && error.status === 403);
    await assert.rejects(service.execute(lost.actor, server, channel, {
      op: 'send', id: oldId, seq: beforeRevocation.seq, epoch: beforeRevocation.epoch, wire: old.wire,
    }), (error: unknown) => error instanceof GroupAccessError && error.status === 403);
    const revocationRoom = await rekey();
    assert.deepEqual(revocationRoom.removals, [lost.actor.uid]);
    const afterRevocation = await send('only active devices after revocation');
    await assert.rejects(mls.receiveMlsEvent(group, lostState, lostRoster, afterRevocation));

    // A remaining device that missed commits and messages can catch up in delivery order.
    const resumed = await service.read(offline.actor, server, channel, offlineWelcome.seq);
    const bodies: string[] = [];
    let lastSeq = offlineWelcome.seq;
    for (const event of resumed.events) {
      assert.equal(event.seq, ++lastSeq);
      const result = await mls.receiveMlsEvent(group, offlineState, offlineRoster, event);
      ({ state: offlineState, roster: offlineRoster } = result);
      if ('line' in result && result.line) bodies.push(result.line.text);
    }
    assert.equal(lastSeq, afterRevocation.seq);
    assert.deepEqual(bodies, ['waiting for the offline member', 'only active devices after revocation']);
    const offlineMembership = db.doc('servers/' + server + '/members/' + offline.actor.uid);
    await offlineMembership.update({ permissions: { sendMessages: false } });
    const readOnly = await service.read(offline.actor, server, channel, afterRevocation.seq);
    assert.equal(readOnly.canSend, false);
    const blockedId = crypto.randomUUID();
    const blocked = await mls.encryptMlsMessage(group, offlineState, readOnly.room!, blockedId, offline.actor.uid, 'read only role');
    const command = { op: 'send', id: blockedId, seq: readOnly.room!.seq, epoch: readOnly.room!.epoch, wire: blocked.wire };
    await assert.rejects(service.execute(offline.actor, server, channel, command),
      (error: unknown) => error instanceof GroupAccessError && error.status === 403);
    await offlineMembership.update({ permissions: { administrator: true, sendMessages: false } });
    const adminView = await service.read(offline.actor, server, channel, afterRevocation.seq);
    assert.equal(adminView.canSend, true);
    assert.equal(adminView.canBan, true);
    const roomDoc = db.doc('servers/' + server + '/channels/' + channel + '/mls/state');
    await roomDoc.update({ recentPosts: { [offline.actor.uid]: Array(8).fill(Date.now()) } });
    await assert.rejects(service.execute(offline.actor, server, channel, command),
      (error: unknown) => error instanceof GroupAccessError && error.status === 429);
    await roomDoc.update({ recentPosts: { [offline.actor.uid]: Array(8).fill(Date.now() - 11_000) } });
    await service.execute(offline.actor, server, channel, command);
    const postWindow = (await roomDoc.get()).get('recentPosts');
    assert.equal(postWindow[offline.actor.uid].length, 1);
    await service.execute(offline.actor, server, channel, command);
    assert.equal((await roomDoc.get()).get('recentPosts')[offline.actor.uid].length, 1);
    await offlineMembership.update({ timeoutUntil: Date.now() + 60000 });
    assert.equal((await service.read(offline.actor, server, channel, 0)).canSend, false);
    await offlineMembership.update({ timeoutUntil: Date.now() - 10 });
    assert.equal((await service.read(offline.actor, server, channel, 0)).canSend, true);
    const { createSecurityHandler } = await import('../security-server/http');
    const governanceUid = 'PlatformGovernance';
    await db.doc('platformAdmins/' + governanceUid).set({ active: true, permissions: {
      'global.servers.list': true, 'global.channels.manage': true, 'global.serverRoles.manage': true,
    } });
    await db.doc('servers/' + server + '/roles/restrictedRole').set({ name: 'Limited', permissions: DEFAULT_MEMBER_PERMISSIONS });
    const governance = createSecurityHandler({
      async verifyIdToken(token: string) { return { uid: token === 'local-member-operator' ? 'PlatformMemberOperator' : governanceUid,
        email_verified: true, auth_time: Math.floor(Date.now() / 1000) }; },
    } as unknown as Parameters<typeof createSecurityHandler>[0], securityStore(db), 'https://covo.example');
    const governancePath = 'https://covo.example/security/v1/platform/servers/' + server + '/administration';
    const headers = { Authorization: 'Bearer local-governance', 'Content-Type': 'application/json' };
    const manage = (operation: object, requestId = randomUUID(), credential = headers) => governance(new Request(governancePath, {
      method: 'POST', headers: credential, body: JSON.stringify({ requestId, reason: '制限付きチャンネルの検証', operation }),
    }));
    assert.equal((await governance(new Request(governancePath, { headers }))).status, 200);
    assert.equal((await manage({ op: 'ban', target: offline.actor.uid })).status, 403);
    const access = { op: 'channelAccess', channel, roleId: 'restrictedRole', expectedAccessRoleId: null };
    const requestId = randomUUID();
    const firstUpdate = await manage(access, requestId);
    assert.equal(firstUpdate.status, 204);
    assert.equal((await manage(access, requestId)).status, 204);
    assert.equal((await manage(access)).status, 409);
    assert.equal((await manage({ op: 'deleteRole', roleId: 'restrictedRole', revision: 0 })).status, 409);
    assert.equal((await db.doc('platformAudit/' + requestId).get()).get('operation'), 'channelAccess');
    assert.equal((await db.doc('servers/' + server + '/members/' + governanceUid).get()).exists, false);
    await assert.rejects(service.read({ uid: governanceUid, device: owner.actor.device }, server, channel, 0),
      (error: unknown) => error instanceof GroupAccessError && error.status === 403);
    await db.doc('platformAdmins/' + governanceUid).update({ 'permissions': {
      'global.servers.list': true, 'global.channels.manage': true, 'global.serverRoles.manage': true, 'global.serverMembers.manage': true,
    } });
    const memberResponse = await governance(new Request(governancePath + '?member=' + offline.actor.uid, { headers }));
    assert.equal(memberResponse.status, 200);
    const memberView = await memberResponse.json();
    const timeout = { op: 'timeout', target: offline.actor.uid, expectedJoinedAt: memberView.joinedAt,
      expectedTimeoutUntil: memberView.timeoutUntil, minutes: 5 };
    assert.equal((await manage({ ...timeout, expectedTimeoutUntil: 123 })).status, 409);
    assert.equal((await manage(timeout)).status, 204);
    assert.equal((await manage({ op: 'kick', target: owner.actor.uid, expectedJoinedAt: null })).status, 403);
    const assigned = { op: 'assignRoles', target: offline.actor.uid, expectedJoinedAt: memberView.joinedAt,
      expectedRoleIds: memberView.roleIds, roleIds: ['restrictedRole'] };
    assert.equal((await manage(assigned)).status, 204);
    await assertSucceeds(getDoc(signal(offline)));
    assert.equal((await service.read(offline.actor, server, channel, 0)).canSend, false);
    assert.equal((await manage({ ...assigned, expectedRoleIds: ['restrictedRole'], roleIds: [] })).status, 204);
    const spare = 'GovernanceSpare';
    await db.doc('platformAdmins/PlatformMemberOperator').set({ active: true,
      permissions: { 'global.servers.list': true, 'global.serverMembers.manage': true } });
    const memberHeaders = { ...headers, Authorization: 'Bearer local-member-operator' };
    await db.doc('servers/' + server + '/members/' + spare).set({ uid: spare, roleIds: [], joinedAt: new Date() });
    const spareView = await (await governance(new Request(governancePath + '?member=' + spare, { headers }))).json();
    assert.equal((await manage({ op: 'ban', target: spare, expectedJoinedAt: spareView.joinedAt }, randomUUID(), memberHeaders)).status, 204);
    const bannedView = await (await governance(new Request(governancePath + '?member=' + spare, { headers }))).json();
    assert.equal(bannedView.present, false);
    assert.equal((await manage({ op: 'unban', target: spare, expectedBanAt: bannedView.banAt - 1 }, randomUUID(), memberHeaders)).status, 409);
    assert.equal((await manage({ op: 'unban', target: spare, expectedBanAt: bannedView.banAt }, randomUUID(), memberHeaders)).status, 204);
    assert.equal((await db.doc('servers/' + server + '/members/' + spare).get()).exists, false);
    await offlineMembership.update({ roleIds: [], permissions: DEFAULT_MEMBER_PERMISSIONS });
    await assert.rejects(service.read(offline.actor, server, channel, 0),
      (error: unknown) => error instanceof GroupAccessError && error.status === 403);
    await assertFails(getDoc(signal(offline)));
    const changed = await service.read(owner.actor, server, channel, 0);
    assert.ok(changed.room?.removals.includes(offline.actor.uid));
    await rekey();
    const restrictedPost = await send('role-restricted after rekey');
    await assert.rejects(mls.receiveMlsEvent(group, offlineState, offlineRoster, restrictedPost));

    const { createServerAdminService, ServerAdminError } = await import('../security-server/serverAdmin');
    const administer = createServerAdminService(securityStore(db));
    const denied = (error: unknown) => error instanceof ServerAdminError && error.status === 403;
    const operation = { op: 'moderateMessage', channel, target: restrictedPost.id, reason: '投稿ルール違反' };
    await assert.rejects(administer(offline.actor.uid, server, operation), denied);
    await assert.rejects(administer('PlatformModerator', server, operation), denied);
    await Promise.all([administer(owner.actor.uid, server, operation), administer(owner.actor.uid, server, operation)]);
    const baseStore = securityStore(db);
    const observedSync = createMlsGroupService({
      transaction: (work) => baseStore.transaction((txn) => {
        const requestedStreams: string[] = [];
        return work({
          ...txn,
          async readEvents(path, after) {
            requestedStreams.push(path.split('/').at(-1)!);
            await Promise.resolve();
            assert.deepEqual(requestedStreams, ['events', 'moderation'], 'Both reads must be in flight together');
            return txn.readEvents(path, after);
          },
        });
      }),
    });
    const moderation = await observedSync.read(owner.actor, server, channel, 0, 0);
    assert.deepEqual(moderation.moderated, [{ id: restrictedPost.id, seq: 1 }]);
    assert.equal(moderation.room?.seq, restrictedPost.seq);
    assert.equal(moderation.events.find((event) => event.id === restrictedPost.id)?.wire, restrictedPost.wire);
    assert.equal((await service.read(owner.actor, server, channel, 0)).moderated, undefined);
    const audit = await db.collection('servers/' + server + '/audit').get();
    assert.equal(audit.docs.filter((row) => row.get('targetId') === restrictedPost.id).length, 1);
    assert.equal(audit.docs.find((row) => row.get('targetId') === restrictedPost.id)?.get('reason'), operation.reason);

    const global = { ...operation, op: 'platformModerateMessage', target: afterRevocation.id };
    const fresh = { authTime: Math.floor(Date.now() / 1000), isDeviceToken: false };
    const grant = db.doc('platformAdmins/PlatformModerator');
    await assertRejectPlatform();
    async function assertRejectPlatform() {
      await assert.rejects(administer('PlatformModerator', server, global, fresh), denied);
    }
    await grant.set({ active: true, permissions: { 'global.messages.delete': true } });
    await assert.rejects(administer('PlatformModerator', server, global, { ...fresh, authTime: fresh.authTime - 600 }), denied);
    await assert.rejects(administer('PlatformModerator', server, global, { ...fresh, isDeviceToken: true }), denied);
    await administer('PlatformModerator', server, global, fresh);
    assert.equal((await db.doc('servers/' + server + '/members/PlatformModerator').get()).exists, false);
    assert.deepEqual((await service.read(owner.actor, server, channel, restrictedPost.seq, 1)).moderated,
      [{ id: afterRevocation.id, seq: 2 }]);
    await grant.update({ active: false });
    await assertRejectPlatform();
    const moderatorDb = verified('PlatformModerator');
    await assertFails(getDoc(doc(moderatorDb, 'servers', server, 'channels', channel, 'mls', 'state', 'events', restrictedPost.id)));
    await assertFails(setDoc(doc(moderatorDb, 'platformAdmins', 'PlatformModerator'), { active: true }));
    await assertFails(setDoc(doc(verified(owner.actor.uid), 'servers', server, 'channels', channel, 'mls', 'state', 'moderation', restrictedPost.id), { seq: 9 }));

    await assertFails(getDoc(doc(verified(owner.actor.uid), 'servers', server, 'channels', channel, 'mls', 'state')));
    await assertFails(getDoc(doc(verified(banned.actor.uid), 'servers', server, 'channels', channel, 'mls', 'state', 'events', afterBan.id)));
  } finally { await deleteApp(admin); }
});

test('platform grant requests are audited once and concurrent changes preserve an active service owner', async () => {
  const { createSecurityHandler } = await import('../security-server/http');
  const store = restSecurityStore({ project: projectId, emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST, token: async () => 'owner' });
  const ids = { owner: 'GrantOwner', backup: 'GrantBackup', manager: 'GrantManager', recipient: 'GrantRecipient', outsider: 'GrantOutsider' };
  const listPermission = 'global.servers.list';
  const deletePermission = 'global.messages.delete';
  const managePermission = 'global.roles.manage';
  const registry = 'platformSecurity/owners';
  const origin = 'https://covo.example';
  const createGrantHandler = () => createSecurityHandler({
    async verifyIdToken(token: string, checkRevoked: boolean) {
      assert.equal(checkRevoked, true);
      const [actor, variant] = token.split('.');
      if (!Object.hasOwn(ids, actor)) throw new Error('Unknown test token');
      return { uid: ids[actor as keyof typeof ids], email_verified: variant !== 'unverified',
        auth_time: Math.floor(Date.now() / 1000) + (variant === 'stale' ? -301 : variant === 'future' ? 20 : 0),
        ...(variant === 'device' && { covoDevice: 'Z'.repeat(22) }) };
    },
  } as unknown as Parameters<typeof createSecurityHandler>[0], store, origin);
  let handler = createGrantHandler();
  type Change = { requestId: string; expectedRevision: number; active: boolean; owner: boolean; permissions: string[]; reason: string };
  const change = (options: Partial<Change> = {}): Change => ({
    requestId: randomUUID(), expectedRevision: 0, active: true, owner: false, permissions: [listPermission], reason: '権限テスト', ...options,
  });
  const revoke = (expectedRevision: number) => change({ expectedRevision, active: false, permissions: [] });
  function update(actor: string, target: string, payload: Change, requestOrigin = origin) {
    return handler(new Request(origin + '/security/v1/platform/grants/' + target, {
      method: 'POST', headers: { Authorization: 'Bearer ' + actor, 'Content-Type': 'application/json', Origin: requestOrigin },
      body: JSON.stringify(payload),
    }));
  }
  function list(actor: string, control = false) {
    return handler(new Request(origin + '/security/v1/platform/servers' + (control ? '?control=1' : ''),
      { headers: { Authorization: 'Bearer ' + actor } }));
  }
  function readGrant(actor: string, target: string) {
    return handler(new Request(origin + '/security/v1/platform/grants/' + target, { headers: { Authorization: 'Bearer ' + actor } }));
  }
  const read = (path: string) => store.transaction((txn) => txn.read(path));
  await store.transaction(async (txn) => {
    for (const uid of Object.values(ids)) txn.set('users_public/' + uid, { displayName: uid });
    txn.set('platformAdmins/' + ids.owner, { active: true, permissions: { [listPermission]: true } });
    txn.set('platformAdmins/' + ids.backup, { active: true, permissions: { 'global.features.manage': true } });
  });
  assert.equal((await list('owner')).status, 200, 'Existing grants are valid before initial owner registration');
  assert.equal((await update('owner', ids.owner, change({ owner: true }))).status, 403);
  assert.equal((await update('outsider', ids.outsider, change({ owner: true }))).status, 403);
  await store.transaction(async (txn) => txn.set(registry, { ownerIds: [ids.owner] }));
  await assertFails(getDoc(doc(verified(ids.owner), registry)));
  await assertFails(setDoc(doc(verified(ids.owner), registry), { ownerIds: [ids.outsider] }));
  await assertFails(setDoc(doc(verified(ids.recipient), 'platformAdmins', ids.recipient), { active: true }));
  await assertFails(getDoc(doc(verified(ids.owner), 'platformAudit', 'test')));
  for (const token of ['owner.stale', 'owner.future', 'owner.device', 'owner.unverified', 'outsider']) {
    assert.equal((await update(token, ids.recipient, change())).status, 403, token);
  }
  assert.equal((await update('owner', ids.recipient, change(), 'https://untrusted.example')).status, 403);
  assert.equal((await update('owner', ids.owner, revoke(0))).status, 409);
  assert.equal((await update('owner', 'MissingGrantAccount', change())).status, 404);
  assert.equal((await update('owner', ids.recipient, change({ permissions: ['global.keys.read'] }))).status, 400);
  assert.equal((await update('owner', ids.manager,
    change({ permissions: [managePermission, listPermission, 'global.audit.read'] }))).status, 204);
  assert.equal((await readGrant('manager', ids.owner)).status, 403);
  assert.equal((await readGrant('outsider', ids.recipient)).status, 403);
  const edit = await (await readGrant('manager', ids.recipient)).json();
  assert.deepEqual(edit.assignablePermissions, [listPermission, 'global.audit.read']);
  assert.equal(edit.revision, 0);

  assert.equal((await update('manager', ids.owner, revoke(0))).status, 403);
  assert.equal((await update('manager', ids.manager, change({ expectedRevision: 1 }))).status, 403);
  assert.equal((await update('manager', ids.recipient, change({ owner: true }))).status, 403);
  assert.equal((await update('manager', ids.recipient, change({ permissions: [deletePermission] }))).status, 403);
  const grant = change();
  const retries = await Promise.all([update('manager', ids.recipient, grant), update('manager', ids.recipient, grant)]);
  assert.deepEqual(retries.map(({ status }) => status), [204, 204]);
  assert.equal((await update('manager', ids.recipient, { ...grant, reason: '違う操作' })).status, 409);
  assert.equal((await list('recipient')).status, 200);
  assert.equal((await read('platformAdmins/' + ids.recipient))?.revision, 1);
  const audit = await read('platformAudit/' + grant.requestId);
  assert.equal(audit?.actorId, ids.manager);
  assert.deepEqual(audit?.after, { active: true, owner: false, permissions: [listPermission], revision: 1 });
  const unchanged = change({ expectedRevision: 1 });
  assert.equal((await update('manager', ids.recipient, unchanged)).status, 409);
  assert.ok(!(await read('platformAudit/' + unchanged.requestId)));
  assert.equal((await update('manager', ids.recipient, revoke(0))).status, 409, 'A stale tab cannot overwrite a new grant');
  assert.equal((await update('manager', ids.recipient, revoke(1))).status, 204);
  assert.equal((await update('manager', ids.recipient, grant)).status, 409, 'Old receipt must not confirm an already revoked grant');
  assert.equal((await read('platformAdmins/' + ids.recipient))?.revision, 2);
  assert.equal((await list('recipient')).status, 403, 'The same token must see the new permissions on the next request');
  assert.equal((await update('owner', ids.manager, revoke(1))).status, 204);
  assert.equal((await update('manager', ids.recipient, grant)).status, 403, 'Retries still require a currently authorized actor');

  // Isolate the owner race from the preceding grant test's request counts.
  // Both actors still share a single handler, the same store and the normal limiter.
  handler = createGrantHandler();
  const addOwner = change({ owner: true, permissions: [] });
  assert.equal((await update('owner', ids.backup, addOwner)).status, 204);
  assert.equal((await update('owner', ids.backup, addOwner)).status, 204);
  assert.deepEqual((await read('platformAdmins/' + ids.backup))?.permissions, { 'global.features.manage': true });
  assert.equal((await list('backup')).status, 403, 'Being a service owner does not add unrelated permissions implicitly');
  const backupView = await (await list('backup', true)).json();
  assert.deepEqual(backupView.capabilities, { canList: false, canManageGrants: true, canReadAudit: false });
  assert.deepEqual(backupView.servers, []);
  await store.transaction(async (txn) => txn.set('platformAdmins/' + ids.backup, { active: false, revision: 1 }));
  assert.equal((await update('owner', ids.owner, revoke(0))).status, 409, 'Inactive backup cannot replace the only active owner');
  await store.transaction(async (txn) => txn.set('platformAdmins/' + ids.backup, { active: true, revision: 1 }));
  const [first, second] = await Promise.all([
    update('owner', ids.owner, revoke(0)),
    update('backup', ids.backup, revoke(1)),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [204, 409]);
  const remaining = (await read(registry))?.ownerIds;
  assert.equal(remaining.length, 1);
  assert.equal((await read('platformAdmins/' + remaining[0]))?.active, true);
  const survivor = remaining[0] === ids.owner ? 'owner' : 'backup';
  assert.equal((await update(survivor, remaining[0], revoke(survivor === 'owner' ? 0 : 1))).status, 409);
});

test('platform audit pages preserve chronological boundaries and require live, dedicated permission', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createSecurityHandler } = await import('../security-server/http');
  const app = initializeApp({ projectId }, 'platform-audit');
  try {
    const sdkStore = firestoreSecurityStore(getFirestore(app));
    const restStore = restSecurityStore({ project: projectId,
      emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST, token: async () => 'owner' });
    const reader = 'AuditReader';
    const readerGrant = 'platformAdmins/' + reader;
    const origin = 'https://covo.example';
    const now = Date.now() + 60_000; // Keep this fixture ahead of other audit rows in the test database.
    const guid = (number: number) => `paging-${String(number).padStart(2, '0')}`;
    const grantState = { active: true, owner: false, revision: 2, permissions: ['global.audit.read'], privateKey: 'must-stay-private' };
    await sdkStore.transaction(async (txn) => {
      txn.set(readerGrant, { active: true, permissions: { 'global.audit.read': true } });
      txn.set('platformAdmins/AuditListOnly', { active: true, permissions: { 'global.servers.list': true } });
      for (let index = 1; index <= 28; index++) {
        txn.set('platformAudit/' + guid(index), {
          action: 'platformGrantChanged', at: now, actorId: 'AuditOperator', targetId: reader,
          reason: '権限更新', before: grantState, after: grantState, content: 'must-stay-private',
        });
      }
      txn.set('platformAudit/' + guid(29), {
        action: 'messageRemoved', at: now + 1, actorId: 'AuditOperator', targetId: randomUUID(),
        serverId: 'audit-server', channelId: 'general', reason: 'サーバールール違反', ciphertext: 'must-stay-private',
      });
    });
    const auth = {
      async verifyIdToken(token: string, checkRevoked: boolean) {
        assert.equal(checkRevoked, true);
        if (token === 'revoked') throw new Error('Revoked credential');
        return { uid: token === 'listOnly' ? 'AuditListOnly' : reader, email_verified: token !== 'unverified',
          ...(token === 'device' && { covoDevice: 'D'.repeat(22) }) };
      },
    } as unknown as Parameters<typeof createSecurityHandler>[0];
    const http = createSecurityHandler(auth, restStore, origin);
    const sdk = createSecurityHandler(auth, sdkStore, origin);
    function fetchAudit(params = '', token = 'reader', handler = http) {
      return handler(new Request(origin + '/security/v1/platform/audit' + params, {
        headers: { Authorization: 'Bearer ' + token, Origin: origin },
      }));
    }
    assert.equal((await fetchAudit('', 'listOnly')).status, 403);
    assert.equal((await fetchAudit('', 'unverified')).status, 403);
    assert.equal((await fetchAudit('', 'device')).status, 403);
    assert.equal((await fetchAudit('', 'revoked')).status, 401);
    await assertFails(getDoc(doc(verified(reader), 'platformAudit', guid(29))));
    await assertFails(setDoc(doc(verified(reader), 'platformAudit', 'audit-write'), { reason: 'client change' }));

    const response = await fetchAudit();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const page = await response.json();
    assert.equal(page.entries.length, 25);
    assert.equal(page.entries[0].id, guid(29));
    assert.equal(page.entries[0].serverId, 'audit-server');
    assert.equal(page.entries[0].channelId, 'general');
    assert.deepEqual(page.entries[1].after, { active: true, owner: false, revision: 2, permissions: ['global.audit.read'] });
    assert.equal(JSON.stringify(page).includes('must-stay-private'), false);
    assert.deepEqual(await (await fetchAudit('', 'reader', sdk)).json(), page);

    const filtered = '?action=platformGrantChanged';
    const first = await (await fetchAudit(filtered)).json();
    assert.deepEqual(first.entries.map((entry: { id: string }) => entry.id), Array.from({ length: 25 }, (_, index) => guid(28 - index)));
    await sdkStore.transaction(async (txn) => {
      txn.set('platformAudit/' + guid(30), { action: 'platformGrantChanged', at: now + 2, actorId: 'AuditOperator', targetId: reader });
      txn.delete('platformAudit/' + guid(4)); // The boundary position remains valid even if its document is gone.
    });
    const nextUrl = filtered + '&after=' + encodeURIComponent(first.next);
    const next = await (await fetchAudit(nextUrl)).json();
    assert.deepEqual(next.entries.slice(0, 3).map((entry: { id: string }) => entry.id), [guid(3), guid(2), guid(1)]);
    assert.equal(next.entries.some((entry: { id: string }) => entry.id === guid(30)), false);
    assert.equal(next.next, null);
    assert.deepEqual(await (await fetchAudit(nextUrl, 'reader', sdk)).json(), next);
    assert.equal((await (await fetchAudit(filtered, 'reader', sdk)).json()).entries[0].id, guid(30));
    const removed = await (await fetchAudit('?action=messageRemoved')).json();
    assert.ok(removed.entries.every((entry: { action: string }) => entry.action === 'messageRemoved'));
    assert.equal(removed.entries[0].id, guid(29));
    assert.equal((await fetchAudit('?action=messageRemoved&after=' + first.next)).status, 400);
    assert.equal((await fetchAudit('?after=all.abc.invalid')).status, 400);

    await sdkStore.transaction(async (txn) => txn.set(readerGrant, { active: true, permissions: { 'global.audit.read': false } }));
    assert.equal((await fetchAudit(nextUrl)).status, 403, 'Reusing a valid cursor cannot bypass revoked permission');
    await sdkStore.transaction(async (txn) => txn.set(readerGrant, { active: false, permissions: { 'global.audit.read': true } }));
    assert.equal((await fetchAudit('', 'reader', sdk)).status, 403);
  } finally { await deleteApp(app); }
});

test('platform settings and suspension preserve chat authorization, history, and invite state', async () => {
  const { createSecurityHandler } = await import('../security-server/http');
  const { createMlsGroupService } = await import('../security-server/mlsGroups');
  const store = restSecurityStore({ project: projectId, token: async () => 'owner',
    emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST });
  const service = createMlsGroupService(store);
  const id = 'platform-suspension';
  const root = 'servers/' + id;
  const channel = root + '/channels/general';
  const signalPath = channel + '/mls/signal';
  const owner = 'SuspensionOwner';
  const member = 'SuspensionMember';
  const candidate = 'SuspensionJoiner';
  const operator = 'SuspensionStaff';
  const device = 'S'.repeat(22);
  const code = 'suspension-invite';
  const origin = 'https://covo.example';
  const handler = createSecurityHandler({
    async verifyIdToken(token: string) {
      return { uid: token === 'member' ? owner : token === 'settings' ? 'SettingsStaff' : operator, email_verified: true,
        auth_time: Math.floor(Date.now() / 1000) - (token === 'stale' ? 400 : 0),
        ...(token === 'device' && { covoDevice: device }) };
    },
  } as unknown as Parameters<typeof createSecurityHandler>[0], store, origin);
  const initial = { name: '運営テスト', description: '', accentColor: '#344054', suspended: false, revision: 0 };
  const now = new Date();
  const actor = { uid: member, device };
  await store.transaction(async (txn) => {
    txn.set(root, { id, name: initial.name, shortName: 'QA', description: '', accentColor: initial.accentColor,
      ownerId: owner, memberCount: 2, createdAt: now, updatedAt: now });
    txn.set(root + '/members/' + owner, { uid: owner, role: 'owner', joinedAt: now });
    txn.set(root + '/members/' + member, { uid: member, role: 'member', joinedAt: now });
    txn.set(channel, { id: 'general', type: 'text' });
    txn.set(channel + '/messages/legacy', { content: '旧履歴', createdAt: now });
    txn.set(channel + '/mls/state', { seq: 1, revision: 0, closed: false, epoch: 0, bans: [], joins: [], removals: [],
      roster: [{ ...actor, since: 1 }] });
    txn.set(signalPath, { seq: 1, revision: 0 });
    txn.set(channel + '/mls/state/events/test', { id: 'test', seq: 1, kind: 'message', wire: 'opaque_fixture' });
    txn.set('cryptoIdentities/' + member, { firstDeviceId: device });
    txn.set('cryptoIdentities/' + operator, { firstDeviceId: device });
    txn.set('platformAdmins/' + operator, { active: true, permissions: {
      'global.servers.list': true, 'global.servers.suspend': true, 'global.audit.read': true,
    } });
    txn.set('platformAdmins/SettingsStaff', { active: true, permissions: {
      'global.servers.list': true, 'global.servers.manage': true,
    } });
    txn.set('invites/' + code, { code, serverId: id, serverName: initial.name, serverShortName: 'QA',
      serverAccentColor: initial.accentColor, createdBy: owner, createdAt: now, usedCount: 0 });
  });
  const ownerDb = verified(owner);
  const memberDb = env.authenticatedContext(member, { email_verified: true, covoDevice: device }).firestore();
  const operatorDb = env.authenticatedContext(operator, { email_verified: true, covoDevice: device }).firestore();
  const readSignal = () => getDoc(doc(memberDb, signalPath));
  const readHistory = () => getDoc(doc(memberDb, channel, 'messages', 'legacy'));
  function command(token: string, payload: object) {
    return handler(new Request(origin + '/security/v1/platform/servers/' + id, { method: 'POST',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));
  }
  const stop = { requestId: randomUUID(), expected: initial, reason: '確認のため', change: { type: 'suspension', suspended: true } };
  const rename = { requestId: randomUUID(), expected: initial, reason: '名称の変更',
    change: { type: 'overview', overview: { name: '更新済み', description: '', accentColor: initial.accentColor } } };
  assert.equal((await command('settings', stop)).status, 403);
  assert.equal((await command('operator', rename)).status, 403);
  assert.equal((await command('device', stop)).status, 403);
  assert.equal((await command('stale', stop)).status, 403);
  assert.equal((await command('member', stop)).status, 403);
  await assertFails(getDoc(doc(operatorDb, signalPath)));
  await assertFails(getDoc(doc(operatorDb, channel, 'messages', 'legacy')));
  await assert.rejects(service.read({ uid: operator, device }, id, 'general', 0), (error: any) => error.status === 403);
  await assertSucceeds(readSignal());
  await assertSucceeds(readHistory());
  const outcomes = await Promise.all([command('operator', stop), command('operator', stop)]);
  assert.deepEqual(outcomes.map(({ status }) => status), [204, 204]);
  assert.equal((await command('settings', rename)).status, 409);
  const suspended = { ...initial, suspended: true, revision: 1 };
  await assertSucceeds(getDoc(doc(memberDb, root)));
  await assertFails(readSignal());
  await assertFails(readHistory());
  await assertFails(getDoc(doc(ownerDb, channel, 'messages', 'legacy')));
  await assertFails(updateDoc(doc(ownerDb, root), { suspended: false, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(ownerDb, root), { deleting: true, updatedAt: serverTimestamp() }));
  await assert.rejects(service.read(actor, id, 'general', 0), (error: any) => error.status === 403);
  await assert.rejects(service.execute(actor, id, 'general', { op: 'send' }), (error: any) => error.status === 403);
  function redeem(candidate='SuspensionJoiner') {
    const db = candidate==='ManualJoiner' ? env.authenticatedContext(candidate,{
      email_verified:false,email:'manual@example.test',firebase:{sign_in_provider:'password'}
    } as any).firestore() : verified(candidate);
    const batch = writeBatch(db);
    batch.set(doc(db, root, 'members', candidate), { uid: candidate, role: 'member', joinedAt: serverTimestamp(), mlsMembershipVersion: 1 });
    batch.set(doc(db, 'users_private', candidate, 'joinedServers', id), { serverId: id, role: 'member', inviteCode: code, joinedAt: serverTimestamp() });
    batch.update(doc(db, root), { memberCount: increment(1), updatedAt: serverTimestamp() });
    batch.update(doc(db, 'invites', code), { usedCount: increment(1) });
    return batch.commit();
  }
  await assertFails(redeem());

  const renameWhileStopped = { ...rename, expected: suspended };
  assert.equal((await command('settings', renameWhileStopped)).status, 204);
  const resume = { ...stop, requestId: randomUUID(), expected: { ...suspended, name: '更新済み', revision: 2 },
    change: { type: 'suspension', suspended: false } };
  assert.equal((await command('operator', resume)).status, 204);
  await assertSucceeds(readSignal());
  await assertSucceeds(readHistory());
  await assertSucceeds(redeem());
  await assertFails(redeem('ManualJoiner'));
  await store.transaction(async txn=>{txn.set('registrationAdmissions/ManualJoiner',{at:Date.now(),passwordAddress:'manual@example.test'});});
  await assertSucceeds(redeem('ManualJoiner'));
  const history = await service.read(actor, id, 'general', 0);
  assert.deepEqual(history.events.map((event) => event.id), ['test']);
  assert.equal(history.room?.revision, 0);
  await assert.rejects(service.read({ uid: operator, device }, id, 'general', 0), (error: any) => error.status === 403);
  const audit = await handler(new Request(origin + '/security/v1/platform/audit?action=platformServerChanged',
    { headers: { Authorization: 'Bearer operator' } }));
  assert.equal(audit.status, 200);
  const entries = (await audit.json()).entries;
  assert.ok(entries.some((entry: any) => entry.id === stop.requestId && entry.suspended === true));
  assert.ok(entries.some((entry: any) => entry.id === resume.requestId && entry.suspended === false));
  assert.equal(entries.some((entry: any) => 'operation' in entry || 'wire' in entry), false);
});

test('platform deletion resumes in batches, removes orphaned history and releases only the correct slot', async () => {
  const { createSecurityHandler } = await import('../security-server/http');
  const { createLegacyServerCleanup } = await import('../security-server/legacyServerData');
  const server = 'delete-job-test';
  const owner = 'DeletionOwner';
  const member = 'DeletionMember';
  const operator = 'DeletionOperator';
  const root = 'servers/' + server;
  const channel = root + '/channels/missing';
  const other = 'servers/keep-this';
  const adminPath = 'platformAdmins/' + operator;
  const ledgerPath = 'serverOwnership/' + owner;
  const store = restSecurityStore({ project: projectId, token: async () => 'owner',
    emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST });
  const permitted = { active: true, permissions: { 'global.servers.list': true, 'global.servers.delete': true } };
  const survivors = [other, other + '/channels/general/messages/keep', 'dmThreads/DeletionMember__DeletionOwner/messages/keep',
    'users_private/' + member + '/joinedServers/keep-this', 'invites/another-invite'];
  const linked = ['invites/deletion-invite', 'users_private/' + owner + '/joinedServers/' + server,
    'users_private/' + member + '/joinedServers/' + server, 'users_private/DeletionStale/joinedServers/' + server];
  const blocked = [channel + '/messages/legacy', channel + '/mls/state', channel + '/mls/signal',
    ...['events', 'packages', 'moderation'].map((kind) => channel + '/mls/state/' + kind + '/entry'),
    ...['roles', 'events', 'audit', 'bans', 'timeouts', 'retiredRoles', 'retiredChannels'].map((kind) => root + '/' + kind + '/entry'),
    root + '/members/' + owner, root + '/members/' + member,
  ];
  await store.transaction(async (txn) => {
    txn.set(root, { name: '削除対象', ownerId: owner, memberCount: 2, id: server, description: '', shortName: 'QA',
      accentColor: '#123456', createdAt: new Date(), updatedAt: new Date() });
    txn.set(adminPath, permitted);
    txn.set(ledgerPath, { serverIds: [server, 'keep-this', 'keep-two'], changedServer: server });
    for (const path of survivors) txn.set(path, { serverId: 'keep-this', content: '保持' });
    for (const path of linked) txn.set(path, { serverId: server });
    for (const path of blocked) txn.set(path, { content: '削除' });
    txn.set(root + '/members/' + owner, { uid: owner, role: 'owner', joinedAt: new Date() });
    for (let index = 0; index < 41; index++) txn.set(channel + '/reactions/reaction-' + index, { emoji: '👍' });
  });
  const origin = 'https://covo.example';
  const rtdbHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
  const legacyCleanup = createLegacyServerCleanup('http://' + rtdbHost + '?ns=' + projectId, async () => 'owner', true);
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.database();
    await set(ref(db, 'messages/servers/' + server + '/general/legacy'), 'legacy');
    await set(ref(db, 'messages/servers/keep-this/general/keep'), 'keep');
    await set(ref(db, 'messages/dmThreads/keep/dm'), 'keep');
  });
  let failLegacy = true;
  const cleanup = async (id: string) => {
    await legacyCleanup(id);
    if (failLegacy) { failLegacy = false; throw new Error('Test-only lost cleanup response'); }
  };
  const newHandler = () => createSecurityHandler({ async verifyIdToken(token: string) {
    return { uid: token === 'owner' ? owner : operator, email_verified: true,
      auth_time: Math.floor(Date.now() / 1000) - (token === 'stale' ? 400 : 0) };
  } } as unknown as Parameters<typeof createSecurityHandler>[0], store, origin, undefined, cleanup);
  let handler = newHandler();
  const path = origin + '/security/v1/platform/servers/' + server + '/deletion';
  function send(payload?: object, token = 'operator') {
    return handler(new Request(path, { method: payload ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(payload && { body: JSON.stringify(payload) }) }));
  }
  const read = (item: string) => store.transaction((txn) => txn.read(item));
  const start = { action: 'start', confirmation: server, reason: '運営削除の検証' };
  assert.equal((await send(start, 'owner')).status, 403);
  assert.equal((await send(start, 'stale')).status, 403);
  assert.equal((await send({ ...start, confirmation: 'keep-this' })).status, 400);
  assert.equal((await send()).status, 200);
  assert.equal((await send(start)).status, 200);
  const ownerDb = verified(owner);
  await assertFails(updateDoc(doc(ownerDb, root), { deleting: false, updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(ownerDb, root, 'members', member)));
  await assertFails(getDoc(doc(ownerDb, channel, 'messages', 'legacy')));
  assert.equal((await read(ledgerPath))?.serverIds.length, 3);

  const advance = (revision: number) => send({ action: 'advance', revision });
  const duplicates = await Promise.all([advance(1), advance(1)]);
  for (const result of duplicates) {
    const confirmed = result.status === 503 ? await advance(1) : result;
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).revision, 2);
  }
  assert.equal((await send(start)).status, 200);
  await store.transaction(async (txn) => txn.set(adminPath, { ...permitted, active: false }));
  assert.equal((await advance(2)).status, 403);
  assert.equal((await read(ledgerPath))?.serverIds.length, 3);
  await store.transaction(async (txn) => txn.set(adminPath, permitted));
  handler = newHandler();
  let job = await (await send()).json();
  let hadCleanupRetry = false;
  for (let iteration = 0; iteration < 20 && job.stage !== 'complete'; iteration++) {
    if (iteration === 8) handler = newHandler();
    assert.equal((await read(ledgerPath))?.serverIds.length, 3, 'Ownership slot remains reserved until completion');
    const result = await advance(job.revision);
    if (job.stage === 'legacy' && result.status === 503 && !hadCleanupRetry) {
      hadCleanupRetry = true;
      assert.equal((await (await send()).json()).revision, job.revision);
      continue;
    }
    assert.equal(result.status, 200, await result.clone().text());
    job = await result.json();
  }
  assert.equal(job.stage, 'complete');
  assert.equal(hadCleanupRetry, true);
  assert.deepEqual((await read(ledgerPath))?.serverIds, ['keep-this', 'keep-two']);
  assert.ok(await read('retiredServers/' + server));
  assert.equal(await read(root), undefined);
  for (const item of [...blocked, ...linked, channel + '/reactions/reaction-40']) assert.equal(await read(item), undefined, item);
  for (const item of survivors) assert.ok(await read(item), item);
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.database();
    assert.equal((await get(ref(db, 'messages/servers/' + server))).exists(), false);
    assert.equal((await get(ref(db, 'messages/servers/keep-this/general/keep'))).val(), 'keep');
    assert.equal((await get(ref(db, 'messages/dmThreads/keep/dm'))).val(), 'keep');
  });
  assert.equal((await (await advance(job.revision)).json()).stage, 'complete');
  const audits = await store.transaction((txn) => txn.list('platformAudit', 5, { field: 'serverId', value: server, operator: 'equal' }));
  assert.deepEqual(audits.map((entry) => entry.data.operation).sort(), ['serverDeletionCompleted', 'serverDeletionStarted']);
});

test('security HTTP rejects foreign origins and stale devices and limits requests by verified UID', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createSecurityServer } = await import('../security-server/nodeServer');
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
  assert.match(authHost, /^127\.0\.0\.1:\d+$/);
  const admin = initializeApp({ projectId }, 'phase7-http');
  const auth = getAuth(admin);
  const db = getFirestore(admin);
  const appOrigin = 'http://127.0.0.1:5173';
  const listener = createSecurityServer(auth, securityStore(db), appOrigin).listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject);
      listener.once('listening', () => { listener.off('error', reject); resolve(); });
    });
    const address = listener.address();
    assert.ok(address && typeof address === 'object');
    const worker = process.env.COVO_SECURITY_WORKER_URL;
    if (worker) assert.match(worker, /^http:\/\/127\.0\.0\.1:\d+$/);
    const base = (worker || 'http://127.0.0.1:' + address.port) + '/security/v1';
    const device = (await createDeviceVault('HttpMember', testPassphrase)).publicKeys.deviceId;
    async function signIn(uid: string, emailVerified = true, claims?: object) {
      await auth.createUser({ uid, email: uid.toLowerCase() + '@example.test', emailVerified });
      const token = await auth.createCustomToken(uid, claims);
      const response = await fetch('http://' + authHost + '/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake-api-key', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, returnSecureToken: true }),
      });
      assert.equal(response.ok, true);
      const session = await response.json();
      return { Authorization: 'Bearer ' + session.idToken, Origin: appOrigin };
    }

    const [normal, unverified, control, deviceSession] = await Promise.all([
      signIn('HttpNormal'), signIn('HttpUnverified', false), signIn('HttpControl'), signIn('HttpMember', true, { covoDevice: device }),
    ]);
    const state = base + '/lifecycle';
    const room = base + '/mls/security-http/general';
    assert.equal((await fetch(state)).status, 401);
    assert.equal((await fetch(state, { headers: unverified })).status, 403);
    const wrongOrigin = await fetch(state, { headers: { ...normal, Origin: 'https://outside.example' } });
    assert.equal(wrongOrigin.status, 403);
    assert.equal(wrongOrigin.headers.get('Access-Control-Allow-Origin'), null);
    const preflight = await fetch(state, { method: 'OPTIONS', headers: { Origin: appOrigin } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), appOrigin);
    assert.equal((await fetch(state, { method: 'DELETE', headers: normal })).status, 405);
    assert.equal((await fetch(state, { method: 'POST', headers: normal, body: 'ignored' })).status, 415);
    assert.equal((await fetch(room, { headers: normal })).status, 403);
    await Promise.all([
      db.doc('servers/security-http').set({ ownerId: 'HttpMember' }),
      db.doc('servers/security-http/channels/general').set({ type: 'text' }),
      db.doc('servers/security-http/members/HttpMember').set({ uid: 'HttpMember' }),
      db.doc('deviceLifecycle/HttpMember').set({ activeDeviceId: device, devices: { [device]: { revoked: false } } }),
    ]);
    const administration = base + '/servers/security-http/admin';
    const post = (headers: Record<string, string>, body: object) => fetch(administration, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const roleRequest = { op: 'saveRole', role: { id: 'http-role', name: 'HTTP role', color: '#354961', position: 1, hoist: false, permissions: DEFAULT_MEMBER_PERMISSIONS } };
    assert.equal((await post({}, roleRequest)).status, 401);
    assert.equal((await post(unverified, roleRequest)).status, 403);
    assert.equal((await post(normal, roleRequest)).status, 403);
    assert.equal((await post(deviceSession, roleRequest)).status, 204);
    assert.equal((await db.doc('servers/security-http/roles/http-role').get()).exists, true);
    const first = await fetch(room, { headers: deviceSession });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('Cache-Control'), 'no-store');
    assert.equal((await fetch(room + '?after=1&after=2', { headers: deviceSession })).status, 400);
    const platform = base + '/platform/servers';
    assert.equal((await fetch(platform)).status, 401);
    assert.equal((await fetch(platform, { headers: normal })).status, 403);
    assert.equal((await fetch(platform, { headers: deviceSession })).status, 403);
    const consoleGrant = db.doc('platformAdmins/HttpControl');
    const setup = db.batch();
    setup.set(consoleGrant, { active: true, permissions: { 'global.servers.list': true } });
    for (let index = 0; index < 28; index++) {
      const id = 'platform-pagination-' + String(index).padStart(2, '0');
      setup.set(db.doc('servers/' + id), { name: id, privateData: 'not returned by this API' });
    }
    await setup.commit();
    assert.equal((await fetch(room, { headers: control })).status, 403);
    const pageOne = await fetch(platform + '?after=platform-pagination', { headers: control });
    assert.equal(pageOne.status, 200);
    assert.equal(pageOne.headers.get('Cache-Control'), 'no-store');
    const one = await pageOne.json();
    assert.deepEqual(Object.keys(one.servers[0]).sort(), ['deleting', 'id', 'memberCount', 'name', 'ownerId']);
    assert.equal(one.servers.length, 25);
    assert.equal(one.next, 'platform-pagination-24');
    assert.equal(one.canModerate, false);
    const pageTwo = await fetch(platform + '?after=' + one.next, { headers: control });
    assert.equal(pageTwo.status, 200);
    const two = await pageTwo.json();
    assert.equal(two.servers[0].id, 'platform-pagination-25');
    assert.ok(!two.servers.some(({ id }: { id: string }) => id === one.next));
    await consoleGrant.update({ active: false });
    assert.equal((await fetch(platform, { headers: control })).status, 403);
    await db.doc('deviceLifecycle/HttpMember').set({ activeDeviceId: null, devices: { [device]: { revoked: true } } });
    assert.equal((await fetch(room, { headers: deviceSession })).status, 403);
    assert.equal((await fetch(room, {
      method: 'POST', headers: { ...deviceSession, 'Content-Type': 'application/json' }, body: '{"op":"leave"}',
    })).status, 403);

    const burst = await Promise.all(Array.from({ length: 14 }, () => fetch(state, {
      method: 'POST', headers: { ...normal, 'Content-Type': 'application/json' }, body: '{}',
    })));
    const denied = burst.filter((response) => response.status === 429);
    assert.ok(denied.length > 0);
    assert.ok(burst.some((response) => response.status === 403));
    for (const response of denied) assert.match(response.headers.get('Retry-After') ?? '', /^[1-9][0-9]*$/);
    const otherUser = await fetch(state, {
      method: 'POST', headers: { ...control, 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(otherUser.status, 403);
    assert.equal(otherUser.headers.get('Retry-After'), null);
  } finally {
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
    await deleteApp(admin);
  }
});

test('report intake checks encrypted references, deduplicates retries, and audits access to private evidence', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createSecurityHandler } = await import('../security-server/http');
  const { reportPermissions } = await import('../../../src/types/reports');
  const app = initializeApp({ projectId }, 'report-test');
  try {
    const db = getFirestore(app);
    const host = process.env.FIRESTORE_EMULATOR_HOST!;
    const store = restSecurityStore({ project: projectId, token: async () => 'owner', emulatorOrigin: 'http://' + host });
    const origin = 'https://covo.example.test';
    const auth = {
      async verifyIdToken(uid: string, checkRevoked: boolean) {
        assert.equal(checkRevoked, true);
        return { uid, email_verified: uid !== 'Unverified', ...(uid === 'DeviceToken' && { covoDevice: 'device' }) };
      },
    } as unknown as Parameters<typeof createSecurityHandler>[0];
    const handler = createSecurityHandler(auth, store, origin);
    const secondWorker = createSecurityHandler(auth, store, origin);
    const request = (uid: string, payload: object, platform = false) => new Request(origin + '/security/v1/' + (platform ? 'platform/' : '') + 'reports', {
      method: 'POST',
      headers: { Origin: origin, Authorization: 'Bearer ' + uid, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const target = { id: randomUUID(), author: 'ReportBob', excerpt: '通報者が提供した抜粋' };
    const context = { id: randomUUID(), author: 'ReportAlice', excerpt: '添えた文脈' };
    const otherTarget = { ...target, id: randomUUID() };
    const dm = { room: { kind: 'dm', thread: 'ReportAlice__ReportBob' }, target, context: [context], reason: 'harassment' };
    const group = { room: { kind: 'mls', server: 'report-server', channel: 'thread' }, reason: 'spam',
      target: { id: randomUUID(), author: 'ReportBob', excerpt: 'サーバーの抜粋' }, context: [] };
    const channel = 'servers/report-server/channels/thread';
    const root = 'dmThreads/ReportAlice__ReportBob';
    await Promise.all([
      db.doc(root).set({ participantIds: ['ReportAlice', 'ReportBob'] }),
      db.doc(root + '/encryptedMessages/' + target.id).set({ id: target.id, sender: 'ReportBob', recipient: 'ReportAlice', ciphertext: 'ciphertext-never-copied' }),
      db.doc(root + '/encryptedMessages/' + context.id).set({ id: context.id, sender: 'ReportAlice', recipient: 'ReportBob' }),
      db.doc(root + '/encryptedMessages/' + otherTarget.id).set({ id: otherTarget.id, sender: 'ReportBob', recipient: 'ReportAlice' }),
      db.doc('servers/report-server').set({ ownerId: 'ReportBob' }),
      db.doc('servers/report-server/members/ReportAlice').set({ roleIds: ['report-access'] }),
      db.doc('servers/report-server/channels/parent').set({ type: 'text', accessRoleId: 'report-access' }),
      db.doc(channel).set({ type: 'text', parentId: 'parent' }),
      db.doc(channel + '/mls/state').set({ roster: [{ uid: 'ReportAlice', since: 3 }] }),
      db.doc(channel + '/mls/state/events/' + group.target.id).set({ kind: 'message', id: group.target.id, author: 'ReportBob', seq: 4 }),
      db.doc('platformAdmins/ReportOperator').set({ active: true, permissions: { [reportPermissions.read]: true } }),
    ]);
    assert.equal((await handler(request('ReportVisitor', dm))).status, 404);
    assert.equal((await handler(request('Unverified', dm))).status, 403);
    assert.equal((await handler(request('DeviceToken', dm))).status, 403);
    assert.equal((await handler(request('ReportBob', dm))).status, 400);
    assert.equal((await secondWorker(request('ReportAlice', { ...dm, context: [{ ...context, id: randomUUID() }] }))).status, 404);
    assert.equal((await secondWorker(request('ReportAlice', { ...dm, context: [context, context] }))).status, 400);
    const responses = await Promise.all([handler(request('ReportAlice', dm)), secondWorker(request('ReportAlice', dm))]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 201]);
    const receipts = await Promise.all(responses.map((response) => response.json()));
    assert.equal(receipts[0].id, receipts[1].id);
    const id = receipts[0].id;
    assert.deepEqual(Object.keys((await db.doc('reports/' + id).get()).data()!).sort(), ['createdAt', 'kind', 'reason', 'revision', 'status']);
    const evidence = 'reports/' + id + '/evidence/submission';
    for (const uid of ['ReportAlice', 'ReportBob', 'ReportOperator']) {
      await assertFails(getDoc(doc(verified(uid), evidence)));
      await assertFails(setDoc(doc(verified(uid), evidence), { excerpt: '改変' }));
    }
    assert.equal((await handler(request('ReportVisitor', { op: 'open', id }, true))).status, 403);
    const op = (payload: object) => handler(request('ReportOperator', payload, true));
    const listed = await (await op({ op: 'list', status: 'open' })).json() as import('../../../src/types/reports').ReportPage;
    assert.ok(listed.entries.some((row) => row.id === id));
    assert.doesNotMatch(JSON.stringify(listed), /通報者が提供|ReportAlice|ReportBob/);
    const detail = await (await op({ op: 'open', id })).json();
    assert.equal(detail.target.excerpt, target.excerpt);
    assert.deepEqual(detail.context, [context]);
    assert.doesNotMatch(JSON.stringify(detail), /ciphertext-never-copied/);
    assert.equal(detail.history[0].action, 'opened');
    await db.doc(root + '/encryptedMessages/' + target.id).delete();
    assert.equal((await (await op({ op: 'open', id })).json()).target.excerpt, target.excerpt);
    const change = { op: 'update', id, revision: 0, status: 'reviewing' };
    assert.equal((await op(change)).status, 403);
    await db.doc('platformAdmins/ReportOperator').set({ active: true,
      permissions: { [reportPermissions.read]: true, [reportPermissions.manage]: true } });
    const changed = await Promise.all([op(change), secondWorker(request('ReportOperator', change, true))]);
    assert.deepEqual(changed.map(({ status }) => status).sort(), [204, 409]);
    const reviewed = await (await op({ op: 'open', id })).json() as import('../../../src/types/reports').ReportDetail;
    assert.equal(reviewed.status, 'reviewing');
    assert.equal(reviewed.history.filter((item) => item.action === 'updated').length, 1);
    await db.doc('platformAdmins/ReportOperator').update({ active: false });
    assert.equal((await op({ op: 'open', id })).status, 403);

    await db.doc('servers/report-server/members/ReportAlice').update({ roleIds: [] });
    assert.equal((await handler(request('ReportAlice', group))).status, 404);
    await db.doc('servers/report-server/members/ReportAlice').update({ roleIds: ['report-access'] });
    await db.doc(channel + '/mls/state').update({ roster: [{ uid: 'ReportAlice', since: 5 }] });
    assert.equal((await handler(request('ReportAlice', group))).status, 404);
    await db.doc(channel + '/mls/state').update({ roster: [{ uid: 'ReportAlice', since: 3 }] });
    assert.equal((await handler(request('ReportAlice', group))).status, 201);
    assert.equal((await secondWorker(request('ReportAlice', { ...dm, target: otherTarget }))).status, 201);
    await db.doc(channel + '/mls/state/events/' + context.id).set({ kind: 'message', id: context.id, author: 'ReportBob', seq: 5 });
    const over = await createSecurityHandler(auth, store, origin)(request('ReportAlice', { ...group, target: { ...group.target, id: context.id } }));
    assert.equal(over.status, 429);
    assert.equal((await over.json()).error, 'report-daily-limit');
  } finally {
    await deleteApp(app);
  }
});

test('registration and account controls enforce verified access in Rules and the Worker together', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createSecurityHandler } = await import('../security-server/http');
  const { accessPermissions } = await import('../../../src/types/accountAccess');
  const app = initializeApp({ projectId }, 'account-policy-test');
  const origin = 'https://covo.example.test';
  try {
    const db = getFirestore(app);
    const rest = restSecurityStore({ project: projectId, token: async () => 'owner',
      emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST });
    const auth = {
      async verifyIdToken(token: string) {
        const [uid, type] = token.split(':');
        return { uid, email: uid.toLowerCase() + '@example.test', email_verified: type !== 'unverified',
          auth_time: Math.floor(Date.now() / 1000) - (type === 'stale' ? 400 : 0) };
      },
    } as unknown as Parameters<typeof createSecurityHandler>[0];
    const handler = createSecurityHandler(auth, rest, origin);
    const send = (token: string, path: string, data?: object, call = handler) => call(new Request(origin + '/security/v1/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { Origin: origin, Authorization: 'Bearer ' + token, ...(data && { 'Content-Type': 'application/json' }) },
      ...(data && { body: JSON.stringify(data) }),
    }));
    const admin = (token: string, op: object) => send(token, 'platform/access', { requestId: randomUUID(), reason: '検証用', ...op });
    const publicPath = 'users_public/ExistingAccessUser';
    const settingsPath = 'registrationSettings/current';
    const accountPath = 'accountRestrictions/ExistingAccessUser';
    const registrationAdmin = 'RegistrationOperator';
    const safetyAdmin = 'SafetyOperator';
    await Promise.all([
      db.doc(publicPath).set({ uid: 'ExistingAccessUser', displayName: '登録済み' }),
      db.doc('deviceLifecycle/ExistingAccessUser').set({ revision: 0, activeEpoch: 0, activeDeviceId: 'test', devices: {} }),
      db.doc('platformAdmins/' + registrationAdmin).set({ active: true, permissions: { [accessPermissions.registration]: true } }),
      db.doc('platformAdmins/' + safetyAdmin).set({ active: true, permissions: { [accessPermissions.accounts]: true } }),
    ]);
    const readProfile = (uid: string) => getDoc(doc(verified(uid), publicPath));
    assert.equal((await admin(registrationAdmin, {op:'users'})).status,403);
    const directory = await admin(safetyAdmin, {op:'users', after:'ExistingAccessUse'});
    assert.equal(directory.status,200);
    const directoryBody = await directory.json();
    assert.equal(directoryBody.users[0].uid, 'ExistingAccessUser');
    assert.equal(directoryBody.users.length <= 12, true);
    assert.equal(Object.hasOwn(directoryBody.users[0],'email'),false);
    assert.equal((await admin(registrationAdmin, { op: 'mode', mode: 'open', revision: 0 })).status, 400);
    await assertSucceeds(readProfile('ExistingAccessUser'));
    await assertFails(readProfile('UnregisteredAccessUser'));
    await assertFails(setDoc(doc(verified('UnregisteredAccessUser'), 'registrationAdmissions/UnregisteredAccessUser'), { at: Date.now() }));
    assert.equal((await send('UnregisteredAccessUser', 'lifecycle')).status, 403);
    assert.equal((await send('ExistingAccessUser', 'lifecycle')).status, 200);
    const second = createSecurityHandler(auth, rest, origin);
    const freshAdmin = (op: object) => send(registrationAdmin, 'platform/access', { requestId: randomUUID(), reason: '検証用', ...op }, second);
    assert.equal((await freshAdmin({op:'allowEmail',email:'a@example.test',enabled:true})).status,400);
    assert.equal((await freshAdmin({op:'invite',hours:24,code:randomUUID().replaceAll('-','')})).status,400);
    assert.equal((await send('AllowedUser:unverified','registration',{op:'status'})).status,403);
    await db.doc(settingsPath).set({mode:'open',revision:1});
    const apply=async(op='status')=>(await send('ApplicantAccessUser','registration',{op})).json();
    assert.equal((await apply()).requested,true);
    assert.equal((await apply()).admitted,false);
    await assertFails(readProfile('ApplicantAccessUser'));
    const pending = await db.doc('registrationApplications/ApplicantAccessUser').get();
    const decision={op:'resolveApplication',uid:'ApplicantAccessUser',enabled:false,at:pending.data()?.at};
    assert.equal((await admin(registrationAdmin+':stale',decision)).status,403);
    assert.equal((await admin(safetyAdmin,decision)).status,403);
    assert.equal((await freshAdmin(decision)).status,204);
    assert.equal((await apply()).rejected,true);
    assert.equal((await apply('apply')).requested,true);
    assert.equal((await freshAdmin({...decision,enabled:true})).status,409);
    const queue = await (await send(registrationAdmin, 'platform/access', { op: 'settings' }, second)).json();
    assert.equal(queue.applications[0].uid, 'ApplicantAccessUser');
    assert.equal((await freshAdmin({ op: 'resolveApplication', uid: 'ApplicantAccessUser',at:queue.applications[0].at, enabled: true })).status, 204);
    assert.equal((await send('ApplicantAccessUser', 'registration', { op: 'admit' })).status, 200);
    await assertSucceeds(readProfile('ApplicantAccessUser'));
    {
      const uid='ApplicantAccessUser';
      const {accountKeyFingerprint}=await import('../../../src/crypto/deviceKeys');
      const keys=(await createDeviceVault(uid,testPassphrase)).publicKeys;
      const body={op:'checkContact',uid,device:keys.deviceId,fingerprint:(await accountKeyFingerprint(keys)).replaceAll(' ','')};
      const verifier='RegistrationVerifier';
      await db.doc('platformAdmins/'+verifier).set({active:true,permissions:{[accessPermissions.registration]:true}});
      const check=(data=body,actor=verifier)=>send(actor,'platform/access',data,second);
      assert.equal((await check()).status,404);
      const root='cryptoIdentities/'+uid;
      await db.doc(root).set({uid,firstDeviceId:keys.deviceId,accountSigningPublicKey:keys.accountSigningPublicKey});
      await db.doc(root+'/devices/'+keys.deviceId).set(keys);
      assert.equal((await check()).status,200);
      assert.equal((await check(body,safetyAdmin)).status,403);
      assert.equal((await check({...body,fingerprint:'F'.repeat(64)})).status,409);
      const roster=db.doc('deviceLifecycle/'+uid);
      await roster.set({activeDeviceId:keys.deviceId,accountPublicKey:keys.accountSigningPublicKey,
        devices:{[keys.deviceId]:{keys,revoked:false}}});
      assert.equal((await check()).status,200);
      {
        const {createAccountAccessService}=await import('../security-server/accountAccess');
        const {generateSigner,descriptor,signContact,verifyContact}=await import('../../../src/crypto/contactProof');
        const {contactBinding}=await import('../../../src/crypto/firstContact');
        const pair=await generateSigner(), device='T'.repeat(22), scope='local', reader='ProofReader';
        const anchor=await descriptor(scope,verifier,device,pair.publicKey);
        const at=Date.now(), time=Math.floor(at/1000);
        const proof=await signContact(anchor,pair.privateKey,{...await contactBinding(scope,uid,body.fingerprint),issued:at});
        const service=createAccountAccessService(rest,()=>at,[anchor]);
        const publish={...body,op:'publishContact',scope,proof};
        const read=()=>service.manage(reader,time,{op:'peerConfirmation',uid}) as Promise<{proof:typeof proof}>;
        await db.doc('cryptoIdentities/'+verifier).set({firstDeviceId:device});
        await db.doc('registrationAdmissions/'+reader).set({at});
        await db.doc('dmThreads/'+uid+'__'+reader).set({participantIds:[uid,reader]});
        await assert.rejects(service.manage(verifier,time-310,publish));
        await assert.rejects(service.manage(verifier,time,{...publish,proof:{...proof,binding:'d'.repeat(64)}}));
        assert.deepEqual(await service.manage(verifier,time,publish),{published:true});
        assert.equal(await verifyContact(scope,uid,body.fingerprint,(await read()).proof,at,[anchor]),'verified');
        const path='contactProofs/'+uid;
        await assertFails(getDoc(doc(verified(reader),path)));
        await assertFails(setDoc(doc(verified(verifier),path),{proof}));
        const block=db.doc('users_private/'+uid+'/blocked/'+reader);
        await block.set({uid:reader});assert.equal((await read()).proof,null);await block.delete();
        await db.doc('platformAdmins/'+verifier).update({active:false});
        assert.equal((await read()).proof,null);
        await db.doc('platformAdmins/'+verifier).update({active:true});
        await db.doc('deviceLifecycle/'+verifier).set({devices:{[device]:{revoked:true}},activeDeviceId:device});
        assert.equal((await read()).proof,null);
        await assert.rejects(service.manage(verifier,time,publish));

        const {inviteTag,invitationApproval}=await import('../../../src/crypto/invitation');
        const {encode}=await import('../../../src/crypto/deviceKeys');
        const {createFirestoreDeviceDirectory}=await import('../../../src/services/firestoreDeviceDirectory');
        const inviteUid='InvitedAccessUser',email='invited@example.test';
        const inviteKeys=(await createDeviceVault(inviteUid,testPassphrase)).publicKeys;
        const fakeKeys=(await createDeviceVault(inviteUid,testPassphrase)).publicKeys;
        const id=randomUUID(),secret=encode(crypto.getRandomValues(new Uint8Array(32)).buffer);
        const invitation={id,keys:inviteKeys,tag:await inviteTag(secret,scope,id,email,inviteKeys)};
        assert.equal(Reflect.get(await service.enter(inviteUid,email,{op:'prepareInvite'}),'invitationReady'),true);
        assert.equal((await db.doc('registrationApplications/'+inviteUid).get()).exists,false);
        await service.enter(inviteUid,email,{op:'applyInvite',invitation});
        await service.enter(inviteUid,email,{op:'applyInvite',invitation});
        const editedUid='EditedInviteAccessUser';
        const editedKeys=(await createDeviceVault(editedUid,testPassphrase)).publicKeys;
        const edited={...invitation,keys:editedKeys,tag:await inviteTag(secret,scope,id,email,editedKeys)};
        await service.enter(editedUid,email,{op:'applyInvite',invitation:edited},false);
        await service.enter(editedUid,email,{op:'status'});
        const editedApp=db.doc('registrationApplications/'+editedUid);
        assert.equal((await editedApp.get()).get('invitation.tag'),edited.tag);
        assert.equal((await editedApp.get()).get('unverified'),false);
        const freshId=randomUUID();
        const fresh={...edited,id:freshId,tag:await inviteTag(secret,scope,freshId,email,editedKeys)};
        await service.enter(editedUid,email,{op:'applyInvite',invitation:fresh});
        assert.equal((await editedApp.get()).get('invitation.id'),freshId);
        const application={uid:inviteUid,email,at,unverified:false,invitation};
        await db.doc('deviceLifecycle/'+verifier).delete();
        const inviteProof=await signContact(anchor,pair.privateKey,{...await contactBinding(scope,inviteUid,await accountKeyFingerprint(inviteKeys)),issued:at,inviteDevice:inviteKeys.deviceId});
        const seal=async(app:typeof application)=>encode(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,invitationApproval(scope,app)));
        const approve={op:'resolveApplication',uid:inviteUid,enabled:true,at,requestId:randomUUID(),reason:'試験招待',scope,inviteProof,inviteSignature:await seal(application)};
        await assert.rejects(service.manage(verifier,time,{...approve,inviteSignature:await seal({...application,email:'wrong@example.test'})}));
        await assert.rejects(service.manage(verifier,time,{...approve,inviteProof:undefined}));
        await Promise.all([service.manage(verifier,time,approve),service.manage(verifier,time,approve)]);
        assert.equal((await db.doc('registrationAdmissions/'+inviteUid).get()).get('approvedDevice'),inviteKeys.deviceId);
        assert.equal((await db.doc('usedContactInvites/'+id).get()).exists,true);
        assert.equal((await db.doc('contactProofs/'+inviteUid).get()).get('proof.binding'),inviteProof.binding);
        const directory=createFirestoreDeviceDirectory(verified(inviteUid) as unknown as Firestore,inviteUid,()=>true);
        await assertFails(directory.registerFirst(fakeKeys));
        await assertSucceeds(directory.registerFirst(inviteKeys));
        const later=at+8*86400000;
        const proofReads=new Set<string>();
        let proofWrites=0;
        const aged=createAccountAccessService({
          transaction:work=>rest.transaction(tx=>work({...tx,
            read:path=>{proofReads.add(path);return tx.read(path);},
            create:(path,value)=>{proofWrites++;tx.create(path,value);},
            set:(path,value)=>{proofWrites++;tx.set(path,value);},
            delete:path=>{proofWrites++;tx.delete(path);}
          }))
        },()=>later,[anchor]);
        const look=(target:string)=>aged.manage(reader,Math.floor(later/1000),{op:'peerConfirmation',uid:target}) as Promise<{proof:typeof inviteProof|null}>;
        const invitedThread=db.doc('dmThreads/'+[inviteUid,reader].sort().join('__'));
        await invitedThread.set({participantIds:[inviteUid,reader]});
        assert.equal((await look(uid)).proof,null,'ordinary QR proof still expires');
        proofReads.clear();
        assert.deepEqual((await look(inviteUid)).proof,inviteProof);
        assert.ok(proofReads.size<=15);
        assert.equal(proofWrites,0);
        const legacyDeviceReads=proofReads.size;
        assert.equal(await verifyContact(scope,inviteUid,await accountKeyFingerprint(inviteKeys),inviteProof,later,[anchor]),'verified');
        assert.equal(await verifyContact(scope,inviteUid,await accountKeyFingerprint(fakeKeys),inviteProof,later,[anchor]),'conflict');
        assert.equal(await verifyContact(scope,inviteUid,await accountKeyFingerprint(inviteKeys),{...inviteProof,inviteDevice:fakeKeys.deviceId},later,[anchor]),'unknown');
        const targetRoster=db.doc('deviceLifecycle/'+inviteUid);
        const approvedRoster={accountPublicKey:inviteKeys.accountSigningPublicKey,activeDeviceId:inviteKeys.deviceId,
          deliveryDevices:[inviteKeys.deviceId],devices:{[inviteKeys.deviceId]:{keys:inviteKeys,revoked:false}}};
        await targetRoster.set(approvedRoster);
        proofReads.clear();
        assert.deepEqual((await look(inviteUid)).proof,inviteProof);
        assert.equal(proofReads.size,legacyDeviceReads-1);
        assert.equal(proofWrites,0);
        console.log('26C first-DM document paths',legacyDeviceReads,proofReads.size,'writes',proofWrites);
        await targetRoster.update({['devices.'+inviteKeys.deviceId+'.revoked']:true});
        assert.equal((await look(inviteUid)).proof,null,'revoked invited device');
        await targetRoster.set({...approvedRoster,accountPublicKey:fakeKeys.accountSigningPublicKey});
        assert.equal((await look(inviteUid)).proof,null,'rotated account key despite old proof still in storage');
        await targetRoster.set(approvedRoster);
        await db.doc('platformAdmins/'+verifier).update({active:false});
        assert.equal((await look(inviteUid)).proof,null,'revoked administrator');
        await db.doc('platformAdmins/'+verifier).update({active:true});
        await db.doc('deviceLifecycle/'+verifier).set({activeDeviceId:device,devices:{[device]:{revoked:true}}});
        assert.equal((await look(inviteUid)).proof,null,'revoked signer device');
        await db.doc('deviceLifecycle/'+verifier).delete();
        await db.doc('contactProofs/'+inviteUid).update({'proof.issued':at-1});
        assert.equal((await look(inviteUid)).proof,null,'tampered or substituted proof');
        const other=(await createDeviceVault('AnotherInviteUser',testPassphrase)).publicKeys;
        await assert.rejects(service.enter(other.uid,email,{op:'applyInvite',invitation:{...invitation,keys:other}}));
      }
      await roster.update({['devices.'+keys.deviceId+'.revoked']:true});
      assert.equal((await check()).status,409);
    }

    const restrict = (fields: object) => admin(safetyAdmin, { op: 'restrict', uid: 'ExistingAccessUser', ...fields });
    assert.equal((await restrict({ revision: 0, feature: 'friend', hours: 2 })).status, 204);
    const friends = 'friendships/ExistingAccessUser__FriendAccessUser';
    await assertFails(getDoc(doc(verified('ApplicantAccessUser'),friends)));
    assert.equal((await assertSucceeds(getDoc(doc(verified('ExistingAccessUser'),friends)))).exists(),false);
    const friendship = { id: 'ExistingAccessUser__FriendAccessUser', users: ['ExistingAccessUser', 'FriendAccessUser'],
      requesterId: 'ExistingAccessUser', recipientId: 'FriendAccessUser', status: 'pending', createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    await assertFails(setDoc(doc(verified('ExistingAccessUser'), friends), friendship));
    assert.equal((await restrict({ revision: 1, feature: 'friend', hours: 0 })).status, 204);
    await assertSucceeds(setDoc(doc(verified('ExistingAccessUser'), friends), friendship));
    await assertFails(getDoc(doc(verified('ApplicantAccessUser'),friends)));
    assert.equal((await restrict({ revision: 2, mode: 'suspended', hours: 1 })).status, 204);
    await assertFails(readProfile('ExistingAccessUser'));
    assert.equal((await send('ExistingAccessUser', 'lifecycle')).status, 403);
    assert.equal((await send('ExistingAccessUser', 'registration', { op: 'status' })).status, 200);
    await db.doc(accountPath).update({ until: Date.now() - 1000 });
    await assertSucceeds(readProfile('ExistingAccessUser'));
    assert.equal((await send('ExistingAccessUser', 'lifecycle')).status, 200);
    assert.equal((await restrict({ revision: 3, mode: 'locked', hours: 0 })).status, 204);
    await assertFails(readProfile('ExistingAccessUser'));
    assert.equal((await send('ExistingAccessUser', 'lifecycle')).status, 403);
    assert.equal((await restrict({ revision: 4, mode: 'active', hours: 0 })).status, 204);
    await assertSucceeds(readProfile('ExistingAccessUser'));
    assert.equal((await restrict({ revision: 3, mode: 'active', hours: 0 })).status, 409);
    const audit = await db.collection('platformAudit').where('action', '==', 'accountAccessChanged').get();
    assert.equal(audit.docs.filter((doc) => doc.data().targetId === 'ExistingAccessUser').length, 5);

    await db.doc('deviceLifecycle/ExistingAccessUser').delete();
    const memberThread = 'ExistingAccessUser__FriendAccessUser';
    const threadPath = 'dmThreads/' + memberThread;
    const messageId = randomUUID();
    await db.doc(threadPath).set({ participantIds: ['ExistingAccessUser', 'FriendAccessUser'] });
    const draft = { version: 1, id: messageId, sender: 'ExistingAccessUser', recipient: 'FriendAccessUser',
      sessionId: 'A'.repeat(43), messageType: 0, ciphertext: 'encrypted', createdAt: serverTimestamp() };
    const saved = doc(verified('ExistingAccessUser'), threadPath + '/encryptedMessages/' + messageId);
    await db.doc(accountPath).update({ limits: { send: Date.now() + 60_000, attachment: Date.now() + 60_000 } });
    await assertFails(setDoc(saved, draft));
    let puts = 0;
    const attachment = createSecurityHandler(auth, rest, origin, {
      async get() { return null; },
      async put() { puts++; },
    });
    const upload = () => attachment(new Request(origin + '/security/v1/attachments/' + memberThread, {
      method: 'POST', body: new Uint8Array(32),
      headers: { Origin: origin, Authorization: 'Bearer ExistingAccessUser', 'Content-Type': 'application/octet-stream', 'Content-Length': '32' },
    }));
    assert.equal((await upload()).status, 403);
    assert.equal(puts, 0);
    await db.doc(accountPath).update({ limits: { send: Date.now() - 1000, attachment: Date.now() - 1000 } });
    await assertSucceeds(setDoc(saved, draft));
    assert.equal((await upload()).status, 201);
    assert.equal(puts, 1);
    await db.doc(settingsPath).delete();
  } finally {
    await deleteApp(app);
  }
});

test('service operations enforce scheduled notices, feature audiences and maintenance across Rules and Worker', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createSecurityHandler } = await import('../security-server/http');
  const { defaultServiceStatus, operationsPermission } = await import('../../../src/types/serviceOperations');
  const app = initializeApp({ projectId }, 'service-operations-test');
  try {
    const db = getFirestore(app);
    const store = restSecurityStore({ project: projectId, token: async () => 'owner',
      emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST });
    const origin = 'https://covo.example.test';
    const tester = 'OpsTester';
    const other = 'OpsVisitor';
    const operator = 'OpsManager';
    const device = 'A'.repeat(22);
    const auth = {
      async verifyIdToken(token: string) {
        const [uid, kind] = token.split(':');
        return { uid, email_verified: true, auth_time: Math.floor(Date.now() / 1000) - (kind === 'stale' ? 600 : 0),
          ...(kind === 'device' && { covoDevice: device }) };
      },
    } as unknown as Parameters<typeof createSecurityHandler>[0];
    let uploads = 0;
    const makeHandler = () => createSecurityHandler(auth, store, origin, {
      async put() { uploads++; },
      async get() { return new Blob(['encrypted fixture']).stream(); },
    });
    const handler = makeHandler();
    const request = (uid: string, path: string, body?: object, handle = handler) => handle(new Request(origin + '/security/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: origin, ...(uid && { Authorization: 'Bearer ' + uid }), ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    }));
    const operations = 'platform/operations';
    const now = Date.now();
    const notice = { title: '試験告知', text: '指定アカウントへのお知らせ', audience: 'test', start: now + 60_000, end: now + 120_000 };
    const base = defaultServiceStatus();
    const testPeer = 'OpsTestPeer';
    const thread = tester + '__' + testPeer;
    const dmPath = 'dmThreads/' + thread;
    await Promise.all([
      db.doc('platformAdmins/' + operator).set({ active: true, permissions: {
        [operationsPermission]: true, 'global.registration.manage': true, 'global.audit.read': true,
      } }),
      db.doc('users_public/' + tester).set({ uid: tester, displayName: 'Test account' }),
      db.doc('users_public/' + other).set({ uid: other, displayName: 'Other account' }),
      db.doc(dmPath).set({ participantIds: [tester, testPeer] }),
      db.doc('dmThreads/' + tester + '__' + other).set({ participantIds: [tester, other] }),
    ]);
    const initial = { ...base, testers: [tester, testPeer], notice, rollout: { ...base.rollout, dm: 'test', groups: 'off' } };
    const change = (settings: object, requestId = randomUUID()) => ({ op: 'save', requestId, reason: '検証用', settings });
    const first = change(initial);
    assert.equal((await request(other, operations, first)).status, 403);
    assert.equal((await request(operator + ':stale', operations, first)).status, 403);
    assert.equal((await request(operator, operations, first)).status, 204);
    assert.equal((await request(operator, operations, first)).status, 204);
    assert.equal((await request(operator, operations, change(initial))).status, 409);
    assert.equal((await request('', 'operations/status')).status, 401);
    const publicDb = env.unauthenticatedContext().firestore();
    const summary = await assertSucceeds(getDoc(doc(publicDb, 'serviceStatus/current')));
    assert.doesNotMatch(JSON.stringify(summary.data()), /OpsTester|指定アカウントへのお知らせ|試験告知/);
    assert.equal((await (await request(tester, 'operations/status')).json()).tester, true);
    assert.equal((await (await request(other, 'operations/status')).json()).tester, false);
    await assertFails(getDoc(doc(verified(tester), 'serviceAnnouncements/current')));
    await assertSucceeds(getDoc(doc(verified(tester), dmPath)));
    const outsidePath = 'dmThreads/' + tester + '__' + other;
    await assertFails(getDoc(doc(verified(other), outsidePath)));
    const outsideMessage = doc(verified(tester), outsidePath + '/encryptedMessages/' + randomUUID());
    await assertFails(setDoc(outsideMessage, { version: 1, id: outsideMessage.id, sender: tester, recipient: other,
      sessionId: 'A'.repeat(43), messageType: 0, ciphertext: 'encrypted', createdAt: serverTimestamp() }));
    const group = await request(tester + ':device', 'mls/ops-server/general');
    assert.equal((await group.json()).error, 'service-feature-unavailable');

    const control = makeHandler();
    const maintenance = { ...base.maintenance, send: true, attachment: true, registration: true, serverCreate: true };
    const active = { ...initial, revision: 1, maintenance, notice: { ...notice, start: now - 60_000 } };
    assert.equal((await request(operator, operations, change(active), control)).status, 204);
    await assertSucceeds(getDoc(doc(verified(tester), 'serviceAnnouncements/current')));
    await assertFails(getDoc(doc(verified(other), 'serviceAnnouncements/current')));
    await assertFails(getDoc(doc(publicDb, 'serviceAnnouncements/current')));
    await assertSucceeds(getDoc(doc(verified(tester), dmPath)));
    await assertFails(getDoc(doc(verified('OpsNewAccount'), 'users_public/' + tester)));
    const testedServer = 'operations-maintenance-server';
    const ownerDb = verified(tester);
    const ledger = doc(ownerDb, 'serverOwnership', tester);
    await db.doc(ledger.path).set({ serverIds: [], changedServer: '' });
    const createServer = () => {
      const batch = writeBatch(ownerDb);
      batch.update(ledger, { serverIds: arrayUnion(testedServer), changedServer: testedServer });
      batch.set(doc(ownerDb, 'servers', testedServer), { id: testedServer, name: '運用検証', shortName: '運', accentColor: '#354961',
        description: '', ownerId: tester, memberCount: 1, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      batch.set(doc(ownerDb, 'servers', testedServer, 'members', tester), { uid: tester, role: 'owner', joinedAt: serverTimestamp() });
      batch.set(doc(ownerDb, 'users_private', tester, 'joinedServers', testedServer), {
        serverId: testedServer, role: 'owner', joinedAt: serverTimestamp(),
      });
      return batch.commit();
    };
    await assertFails(createServer());
    assert.deepEqual((await db.doc(ledger.path).get()).data()?.serverIds, []);
    const membership = doc(verified(tester), dmPath + '/encryptedMessages/' + randomUUID());
    const payload = { version: 1, id: membership.id, sender: tester, recipient: testPeer,
      sessionId: 'A'.repeat(43), messageType: 0, ciphertext: 'encrypted', createdAt: serverTimestamp() };
    await assertFails(setDoc(membership, payload));
    const upload = () => handler(new Request(origin + '/security/v1/attachments/' + thread, {
      method: 'POST', body: new Uint8Array(32),
      headers: { Origin: origin, Authorization: 'Bearer ' + tester, 'Content-Type': 'application/octet-stream', 'Content-Length': '32' },
    }));
    assert.equal((await upload()).status, 503);
    assert.equal(uploads, 0);
    assert.equal((await request(tester, 'attachments/' + thread + '/' + randomUUID())).status, 200);
    const expired = { ...active, revision: 2, notice: { ...notice, start: now - 120_000, end: now - 60_000 },
      maintenance: { ...maintenance, all: true } };
    assert.equal((await request(operator, operations, change(expired), control)).status, 204);
    await assertFails(getDoc(doc(verified(tester), 'serviceAnnouncements/current')));
    await assertFails(getDoc(doc(verified(tester), dmPath)));
    assert.equal((await request(tester, 'attachments/' + thread + '/' + randomUUID())).status, 503);
    const during = await (await request(operator, operations, { op: 'read' }, control)).json();
    assert.equal(during.maintenance.all, true);
    assert.equal(during.notice.text, notice.text);
    const register = { op: 'mode', mode: 'email', revision: 0, requestId: randomUUID(), reason: '登録設定変更' };
    assert.equal((await request(operator, 'platform/access', register, control)).status, 400);
    const restore = { ...base, revision: 3, testers: [] };
    assert.equal((await request(operator, operations, change(restore), control)).status, 204);
    assert.equal((await db.doc('registrationSettings/current').get()).data()?.mode, 'approval');
    assert.equal((await db.doc('serviceAnnouncements/current').get()).exists, false);
    await assertSucceeds(createServer());
    await assertSucceeds(setDoc(membership, payload));
    assert.equal((await upload()).status, 201);
    assert.equal(uploads, 1);
    const audited = await (await request(operator, 'platform/audit?action=serviceOperationsChanged')).json();
    assert.equal(audited.entries.length, 4);
    assert.doesNotMatch(JSON.stringify(audited), /OpsTester|指定アカウントへのお知らせ/);
  } finally {
    await deleteApp(app);
  }
});

test('account deletion locks writes, resumes bounded cleanup and deletes Firebase Auth last', async () => {
  const { initializeApp, deleteApp } = await import('firebase-admin/app');
  const { getAuth } = await import('firebase-admin/auth');
  const { getFirestore } = await import('firebase-admin/firestore');
  const { createAccountDeletion, AccountDeletionError } = await import('../security-server/accountDeletion');
  const { accountDeletionConfirmation } = await import('../../../src/types/accountDeletion');
  const app = initializeApp({ projectId }, 'account-deletion-test');
  const uid = 'DeletionFixture';
  try {
    const db = getFirestore(app);
    const auth = getAuth(app);
    await auth.createUser({ uid, email: 'deletion-fixture@example.test', emailVerified: true });
    const store = restSecurityStore({ project: projectId, token: async () => 'owner',
      emulatorOrigin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST });
    const now = Math.floor(Date.now() / 1000);
    let authAttempts = 0;
    const removeAuth = async (target: string) => {
      assert.equal(target, uid);
      if (++authAttempts === 1) throw new Error('temporary Auth failure');
      await auth.deleteUser(target);
    };
    const removedFiles=new Set<string>();
    const attachments={
      async get(){return null;},
      async put(){},
      async list({prefix}:{prefix?:string}){
        assert.equal(prefix,'DeletionFixture__DeletionPeer/');
        return {keys:[{name:prefix+'fixture-file'}],list_complete:true};
      },
      async delete(path:string){removedFiles.add(path);}
    };
    const worker = createAccountDeletion(store, removeAuth,attachments);
    const resumed = createAccountDeletion(store, removeAuth,attachments);
    const profile = 'users_public/' + uid;
    const privatePath = 'users_private/' + uid;
    const bundle = 'olmBundles/' + uid;
    const peer = 'DeletionPeer';
    const thread = 'dmThreads/' + uid + '__' + peer;
    const retained = thread + '/encryptedMessages/' + randomUUID();
    const joined = privatePath + '/joinedServers/existing';
    const documents = [profile, privatePath, bundle, 'deviceLifecycle/' + uid,
      'cryptoIdentities/' + uid, 'handles/deletionfixture', 'invites/deletion-fixture', 'registrationAdmissions/' + uid];
    await Promise.all([
      ...documents.map((path) => db.doc(path).set({ uid, createdBy: uid, backup: { encrypted: 'fixture' } })),
      db.doc(joined).set({ serverId: 'existing' }),
      db.doc('serverOwnership/' + uid).set({ serverIds: [], changedServer: '' }),
      db.doc(thread).set({participantIds:[uid,peer]}),
      db.doc(retained).set({ ciphertext: 'to-delete' }),
      db.doc('olmBundles/'+peer+'/claims/shared').set({threadId:uid+'__'+peer}),
      db.doc('deviceLifecycle/'+peer+'/peerProofs/'+uid+'__'+peer).set({wire:'fixture'}),
      db.doc('friendships/' + uid + '__' + peer).set({ users: [uid, peer] }),
      ...Array.from({ length: 21 }, (_, i) => db.doc(privatePath + '/blocked/fixture' + i).set({ uid: 'fixture' + i })),
      db.doc('deviceLifecycle/' + uid + '/peerProofs/example').set({wire:'fixture'}),
      db.doc('deviceLifecycle/' + uid + '/previousBundles/1').set({ expired: true }),
      db.doc('cryptoIdentities/' + uid + '/devices/a').set({ revoked: true }),
      db.doc(bundle + '/claims/1').set({ used: true }),
    ]);
    const start = { op: 'start', confirmation: accountDeletionConfirmation };
    await assert.rejects(worker(uid, now - 900, start), { code: 'reauthentication-required' });
    await assert.rejects(worker(uid, now, start), (error) => error instanceof AccountDeletionError && error.code === 'deletion-server-membership');
    assert.equal((await db.doc('accountRestrictions/' + uid).get()).exists, false);
    await db.doc(joined).delete();
    const begun = await worker(uid, now, start);
    assert.deepEqual(await resumed(uid, now, { op: 'status' }), begun);
    await assertFails(getDoc(doc(verified(uid), profile)));
    await assertFails(setDoc(doc(verified(uid), privatePath + '/blocked/new'), { uid: 'new', createdAt: serverTimestamp() }));
    const advance = (revision: number) => ({ op: 'advance', revision });
    const concurrent = await Promise.all([worker(uid, now, advance(begun.revision)), resumed(uid, now, advance(begun.revision))]);
    assert.deepEqual(concurrent[0], concurrent[1]);
    assert.equal((await db.collection(privatePath + '/blocked').get()).size, 1);
    let state = concurrent[0];
    for (let i = 0; i < 30 && state.stage === 'data'; i++) state = await resumed(uid, now, advance(state.revision));
    assert.equal(state.stage, 'auth');
    assert.equal((await auth.getUser(uid)).uid, uid);
    assert.equal(authAttempts, 0);
    for (const path of documents) assert.equal((await db.doc(path).get()).exists, false, path);
    assert.equal((await db.collection('deviceLifecycle/' + uid + '/previousBundles').get()).size, 0);
    assert.equal((await db.doc('friendships/' + uid + '__' + peer).get()).exists, false);
    assert.equal((await db.doc(retained).get()).exists,false);
    assert.equal((await db.doc('olmBundles/'+peer+'/claims/shared').get()).exists,false);
    assert.equal((await db.doc(thread).get()).exists,false);
    assert.equal((await db.doc('deviceLifecycle/'+peer+'/peerProofs/'+uid+'__'+peer).get()).exists,false);
    assert.deepEqual([...removedFiles],['DeletionFixture__DeletionPeer/fixture-file']);
    await assert.rejects(worker(uid, now, advance(state.revision)), /temporary Auth failure/);
    assert.deepEqual(await resumed(uid, now, { op: 'status' }), state);
    assert.equal((await resumed(uid, now, advance(state.revision))).stage, 'complete');
    assert.equal((await db.doc('deviceLifecycle/' + uid + '/peerProofs/example').get()).exists,false);
    await assert.rejects(auth.getUser(uid), { code: 'auth/user-not-found' });
    await assertFails(getDoc(doc(verified(uid), profile)));
  } finally {
    await deleteApp(app);
  }
});

test('profile image bounds and concurrent handle changes are enforced together', async () => {
  const ids = ['firstuser','otheruser'];
  const avatarColor = '#112233';
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    for(const uid of ids) {
      await setDoc(doc(db,'users_public',uid), {uid, username:uid, displayName:uid, avatarColor, bannerColor:avatarColor, status:'online', createdAt:serverTimestamp(), updatedAt:serverTimestamp()});
      await setDoc(doc(db,'handles',uid), {uid, handle:uid, displayName:uid, avatarColor, updatedAt:serverTimestamp()});
    }
  });
  const db = verified(ids[0]);
  const profile = doc(db,'users_public',ids[0]);
  await assertFails(updateDoc(profile,{username:'unclaimed',updatedAt:serverTimestamp()}));
  await assertFails(deleteDoc(doc(db,'handles',ids[0])));
  await assertFails(updateDoc(profile,{avatarUrl:'data:image/jpeg;base64,'+'A'.repeat(8192),updatedAt:serverTimestamp()}));
  await assertSucceeds(updateDoc(profile,{avatarUrl:'data:image/jpeg;base64,AAAA',updatedAt:serverTimestamp()}));
  const results = await Promise.allSettled(ids.map(uid=>{
    const client=verified(uid);
    const batch=writeBatch(client);
    batch.delete(doc(client,'handles',uid));
    batch.set(doc(client,'handles','newhandle'),{uid,handle:'newhandle',displayName:uid,avatarColor,updatedAt:serverTimestamp()});
    batch.update(doc(client,'users_public',uid),{username:'newhandle',updatedAt:serverTimestamp()});
    return batch.commit();
  }));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const winner = ids[results.findIndex(result => result.status === 'fulfilled')];
  const viewer = verified(ids[1]);
  assert.equal((await getDoc(doc(viewer,'handles',winner))).exists(),false);
  const replacement = (await getDoc(doc(viewer,'handles','newhandle'))).data();
  assert.equal(replacement?.uid,winner);
  const otherProfile = (await getDoc(doc(viewer,'users_public',ids[0]))).data();
  assert.equal(otherProfile?.avatarUrl,'data:image/jpeg;base64,AAAA');
  for(const [i,uid] of ids.entries()) {
    assert.equal((await getDoc(doc(db,'handles',uid))).exists(), results[i].status==='rejected');
  }
});


test('server expressions validate uploads, permissions, slot replacement and removal', { timeout: 30_000 }, async () => {
  const root = 'servers/expression-test';
  const uid = 'ExpressionMaker';
  const reader = 'ExpressionReader';
  const manager = 'ExpressionManager';
  const outsider = 'ExpressionOutsider';
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await setDoc(doc(db, root), { ownerId: 'ExpressionOwner' });
    for (const [member, extras] of [
      [uid, { createExpressions: true }], [reader, {}], [manager, { manageExpressions: true }],
    ] as const) {
      await setDoc(doc(db, 'users_public', member), { uid: member });
      await setDoc(doc(db, root, 'members', member), { permissions: { ...DEFAULT_MEMBER_PERMISSIONS, ...extras } });
    }
  });
  const id = 'a'.repeat(32);
  const data = { id, name: 'test_smile', author: uid, emoji: '', description: '' };
  const image = Bytes.fromUint8Array(Buffer.from('RIFFabcdWEBPVP8Lframe-data'));
  const upload = (db: ReturnType<typeof verified>, slot: string, author: string, artwork = image) => {
    const batch = writeBatch(db);
    batch.set(doc(db, root, 'expressions', slot), { ...data, author });
    batch.set(doc(db, root, 'expressionImages', slot), { id, image: artwork });
    return batch.commit();
  };
  const maker = verified(uid);
  const read = verified(reader);
  const admin = verified(manager);
  await assertFails(upload(read, 'e0', reader));
  await assertFails(upload(admin, 'e0', manager));
  await assertFails(upload(maker, 'e50', uid));
  const dual = writeBatch(maker);
  for (const slot of ['e49','s49']) {
    dual.set(doc(maker,root,'expressions',slot),{...data,emoji:slot==='s49'?'🎉':''});
    dual.set(doc(maker,root,'expressionImages',slot),{id,image});
  }
  await assertSucceeds(dual.commit());
  await assertFails(upload(maker, 's50', uid));
  await assertFails(upload(maker, 'e0', uid, Bytes.fromUint8Array(Buffer.alloc(30))));
  await assertFails(upload(maker, 'e0', uid, Bytes.fromUint8Array(Buffer.alloc(26000))));
  await assertSucceeds(upload(maker, 'e0', uid));
  await assertSucceeds(getDocs(collection(read, root, 'expressions')));
  await assertSucceeds(getDoc(doc(read, root, 'expressionImages', 'e0')));
  await assertFails(getDoc(doc(verified(outsider), root, 'expressionImages', 'e0')));
  await assertFails(getDocs(collection(read, root, 'expressionImages')));
  await assertFails(updateDoc(doc(read, root, 'expressions', 'e0'), { name: 'changed' }));
  await assertFails(updateDoc(doc(admin, root, 'expressions', 'e0'), { author: manager }));
  await assertSucceeds(updateDoc(doc(admin, root, 'expressions', 'e0'), { name: 'changed' }));
  await assertFails(deleteDoc(doc(admin, root, 'expressions', 'e0')));
  await assertFails(upload(maker, 'e0', uid));
  const batch = writeBatch(admin);
  batch.delete(doc(admin, root, 'expressions', 'e0'));
  batch.delete(doc(admin, root, 'expressionImages', 'e0'));
  await assertSucceeds(batch.commit());
  assert.equal((await getDoc(doc(read, root, 'expressionImages', 'e0'))).exists(), false);
  const firstTab = verified(uid);
  const secondTab = verified(uid);
  const raced = await Promise.allSettled([upload(firstTab, 'e1', uid), upload(secondTab, 'e1', uid)]);
  assert.equal(raced.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await getDoc(doc(read, root, 'expressionImages', 'e1'))).data()?.id, id);
  await env.withSecurityRulesDisabled(context =>
    updateDoc(doc(context.firestore(), root, 'members', uid), { 'permissions.createExpressions': false }));
  await assertFails(upload(firstTab, 'e2', uid));
  await assertFails(updateDoc(doc(secondTab, root, 'expressions', 'e1'), { name: 'late_edit' }));
  const lateDelete = writeBatch(secondTab);
  lateDelete.delete(doc(secondTab, root, 'expressions', 'e1'));
  lateDelete.delete(doc(secondTab, root, 'expressionImages', 'e1'));
  await assertFails(lateDelete.commit());
  assert.equal((await getDoc(doc(firstTab, root, 'expressionImages', 'e1'))).exists(), true);
});

