// Reuse the same Vite module URL as the diagnostic preview.
export * as diagnosticsFixture from '../../../../src/security/diagnostics';
import type { MlsLine, MlsRoom } from '../../../../src/crypto/mlsGroup';
import type { Server } from '../../../../src/types/covo';
import { openDeviceVaultStore as realVaultStore } from '../../../../src/crypto/deviceStore';
import { rememberedDeviceStore } from '../../../../src/crypto/rememberedDevice';
import type { DeviceVault } from '../../../../src/crypto/deviceKeys';

import { dmUser } from './dmInboxFixture';

const device = 'test-device';
const fixtureMode = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
const sameChatAccount = fixtureMode.has('sameChatAccount');
const actor = { uid: sameChatAccount ? dmUser.uid : fixtureMode.has('lock') ? 'me' : 'test-user', device, packageId: 'own-package', signatureKey: '', since: 0 };
const peer = { ...actor, uid: 'test-peer', device: 'test-peer-device', packageId: 'peer-package' };
export const groupUser = sameChatAccount ? dmUser : { uid: actor.uid, async getIdToken() { return 'account-test-token'; } };
export const fixtureGroupAuth = { currentUser: groupUser };
export function forgetGroupConnection() {}

export async function measureWarmRoomKey() {
  const { openEncryptedStore, clearEncryptedStoreKeys } = await import('../../../../src/crypto/encryptedStore');
  const keys = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const original = crypto.subtle.importKey.bind(crypto.subtle);
  let aesImports = 0;
  Object.defineProperty(crypto.subtle, 'importKey', { configurable: true, value: (...args: Parameters<SubtleCrypto['importKey']>) => {
    if ((typeof args[2] === 'string' ? args[2] : args[2].name) === 'AES-GCM') aesImports++;
    return original(...args);
  } });
  async function open(passphrase: string) {
    const start = performance.now();
    const store = await openEncryptedStore('MLS', 'warm-test', 'qa:device:room', passphrase, keys);
    try { await store.update(async value => ({ state: value ?? {saved:true}, result: undefined })); }
    finally { store.close(); }
    return Math.round(performance.now() - start);
  }
  const correct = 'correct one test passphrase';
  try {
    const cold = await open(correct);
    const warm = await open(correct);
    const beforeWrong = aesImports;
    let wrongRejected = false;
    try { await open('different passphrase for test'); } catch { wrongRejected = true; }
    clearEncryptedStoreKeys();
    const cleared = await open(correct);
    return { cold, warm, cleared, beforeWrong, imports: aesImports, wrongRejected };
  } finally { Reflect.deleteProperty(crypto.subtle, 'importKey'); }
}

let room: MlsRoom = { epoch: 0, revision: 0, seq: 1, roster: [actor], joins: [], removals: [], bans: [], closed: false };
let lines: MlsLine[] = [{ id: '10000000-0000-4000-8000-000000000000', author: actor.uid, text: '同期テストの最初の投稿' }];
let waiting: MlsLine[] = [];
let uncertain: string | undefined;
let pendingLine: MlsLine | undefined;
const removedIds: string[] = [];
let canSend = true;
let readError = 0;
let sendError = 0;
let readCount = 0;
let closeCount = 0;
let sendCount = 0;
let inFlight = 0;
let readDelay = 20;
let partialReads = 0;
let sendDelay = 0;
let loseSendResponse = false;
let maxInFlight = 0;
let lifecycle: object | undefined;
let signalStarts = 0;
let signalCached = false;
let hidden = false;
let browserOnline = true;
const listeners = new Map<string, Set<(value: unknown, cached: boolean) => void>>();
let renderServer: (server: Server) => void;
const initialServer: Server = {
  id: 'test-server', name: 'Covo QA', shortName: 'QA', description: '', accentColor: '#666666',
  ownerId: actor.uid, channels: [], categories: [], memberIds: [actor.uid, peer.uid],
  memberJoinedAt: { [actor.uid]: 1000, [peer.uid]: 1000 },
};

export const firebaseConfig = { projectId: 'demo-covo-ui' };
export const lifecycleConfigured = true;
export const MLS_SEND_QUEUE_LIMIT = 20;
export const securityEndpoint = (path: string) => '/test-platform/' + path;
export async function openActiveDmConnection() { return { database: {}, deviceUser: { ...actor, async getIdToken() { return 'device-test-token'; } } }; }
export function openDeviceVaultStore() { return { read: async (uid: string) => ({ uid, registered: true, publicKeys: { deviceId: !sameChatAccount && uid === 'local' ? 'mock-device' : device } }) }; }
export async function unlockDeviceVault() { return { deviceSigningKey: {} }; }
export const openSessionDeviceKeys = unlockDeviceVault;
export function clearSessionDeviceKeys() {}
export function createMlsTransport() { return {}; }
export class MlsTransportError extends Error { constructor(readonly status: number) { super(String(status)); } }

function snapshot() {
  return {
    view: { canBan: canSend, canSend, canModerate: true, room: structuredClone(room), events: [] },
    local: { state: 'test-state', cursor: room.seq, lines: structuredClone(lines),
      waiting: structuredClone(waiting), pending: pendingLine ? { line: pendingLine } : undefined,
      moderationCursor: room.moderationSeq, removedIds: [...removedIds] },
    conflict: false,
  };
}
export async function openMlsRoom() {
  const client = {
    close() { closeCount++; },
    async leave() {
      room = { ...room, closed: true, removals: [actor.uid], revision: room.revision + 1 };
      return { ...snapshot(), local: { ...snapshot().local, state: undefined, cursor: 0 } };
    },
    async join() {
      if (!room.closed || !canSend) throw new Error('Expected restart');
      room = { ...room, closed: false, removals: [], revision: room.revision + 1 };
      return snapshot();
    },
    async sync() {
      readCount++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, readDelay));
        if (readError) throw new MlsTransportError(readError);
        if (partialReads) {
          const result = snapshot();
          result.local.cursor -= (partialReads-- - 1) * 40 + 1;
          return { ...result, view: { ...result.view, events: [{ seq: result.local.cursor }] } };
        }
        return snapshot();
      } finally { inFlight--; }
    },
    async send(text: string, id: string = crypto.randomUUID()) {
      if (lines.some((line) => line.id === id)) return snapshot();
      sendCount++;
      if (sendDelay) await new Promise((resolve) => setTimeout(resolve, sendDelay));
      if (sendError) {
        const code = sendError;
        if (code === 503) {
          sendError = 0;
          uncertain = id;
          pendingLine = { id, author: actor.uid, text };
        }
        throw new MlsTransportError(code);
      }
      appendLine(text, actor.uid, id, !loseSendResponse);
      if (loseSendResponse) {
        loseSendResponse = false;
        uncertain = id;
        pendingLine = { id, author: actor.uid, text };
        throw new MlsTransportError(503);
      }
      return snapshot();
    },
    async enqueue(text: string, id: string) {
      waiting = [...waiting, { id, author: actor.uid, text }];
      return client.outgoing();
    },
    async enqueueMany(posts: {id: string; text: string}[]) {
      for (const post of posts) await client.enqueue(post.text, post.id);
      return client.outgoing();
    },
    async outgoing() { return { waiting: structuredClone(waiting), uncertain }; },
    async deliverNext(active: () => boolean) {
      const item = pendingLine ?? waiting[0];
      if (!item || !active()) return undefined;
      if (!canSend || room.joins.length || room.removals.length) return { ...snapshot(), held: true };
      await client.send(item.text, item.id);
      waiting = waiting.filter((line) => line.id !== item.id);
      uncertain = undefined;
      pendingLine = undefined;
      return { ...snapshot(), held: false };
    },
  };
  return client;
}

export async function getDocFromServer(key:string){ if(key!=='device')throw Error('unexpected lookup');return {data:()=>lifecycle}; }
export function doc(_: unknown, ...segments: string[]) { return segments.at(-1) === 'signal' ? 'signal' : segments[0] === 'deviceLifecycle' ? 'device' : segments[0]; }
export const collection = (_: unknown, path: string) => path;
export const documentId = () => '__name__';
export const where = (_: string, __: string, ids: string[]) => ids;
export const limit = (n: number) => n;
export const query = (path: string, ids: string[], count: number) => ({path, ids: ids.slice(0, count)});
function signal() { return { seq: room.seq, revision: room.revision }; }
export function onSnapshot(source: string | ReturnType<typeof query>, _: unknown, then: (snapshot: unknown) => void) {
  const key = typeof source === 'string' ? source : source.path;
  function listener(value: unknown, cached: boolean) {
    then({ metadata: { fromCache: cached }, data: () => value,
      docs: typeof source === 'string' || value === undefined ? [] : source.ids.map(id => ({id, data: () => value})) });
  }
  if (key === 'signal') signalStarts++;
  const group = listeners.get(key) ?? new Set();
  listeners.set(key, group);
  group.add(listener);
  const deliver = () => {
    if (!group.has(listener)) return;
    const data = key === 'signal' ? signal() : key === 'device' ? lifecycle
      : key.endsWith('/members') ? { uid: peer.uid } : undefined;
    listener(data, key === 'signal' && signalCached);
  };
  if ((key === 'olmBundles' || key === 'device') && driver.peerDelay) window.setTimeout(deliver, driver.peerDelay);
  else queueMicrotask(deliver);
  return () => { group.delete(listener); };
}
function emit(key: string, data: unknown, cached = false) {
  for (const listener of listeners.get(key) ?? []) listener(data, cached);
}
function appendLine(text: string, author: string, id: string = crypto.randomUUID(), notify = true) {
  room.seq++;
  lines = [...lines, { id, author, text }];
  if (notify) emit('signal', signal(), signalCached);
}

export function setup(setServer: (server: Server) => void) {
  renderServer = setServer;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => browserOnline });
}
export { initialServer };
export const driver = {
  counts: () => ({ reads: readCount, sends: sendCount, closes: closeCount, maxInFlight,
    signal: listeners.get('signal')?.size ?? 0, device: listeners.get('device')?.size ?? 0 }),
  peerDelay: 0,
  signalStarts: () => signalStarts,
  observerCount: () => ['accountRestrictions', 'serviceStatus', 'olmBundles'].reduce((n, k) => n + (listeners.get(k)?.size ?? 0), 0),
  peerCache(value: boolean) { emit('olmBundles', undefined, value); },
  repeatPeerSnapshot() { emit('olmBundles', undefined); },
  outsideList() {
    renderServer({ ...initialServer, memberIds: [actor.uid, ...Array.from({ length: 49 }, (_, i) => 'other' + i)] });
  },
  memberObservers: () => listeners.get('servers/test-server/members')?.size ?? 0,
  unseenPeerLeft() {
    room = { ...room, removals: [peer.uid], revision: room.revision + 1 };
    emit('servers/test-server/members', undefined);
  },
  changePeerDevice() {
    room = { ...room, removals: [peer.uid], revision: room.revision + 1 };
    emit('olmBundles', { epoch: 2 });
  },
  restrictBriefly() {
    canSend = false;
    window.setTimeout(() => { canSend = true; }, 2000);
    emit('accountRestrictions', { limits: { send: Date.now() + 2000 } });
  },
  partialPages(count: number) { partialReads = count; room.seq += count * 40 + 1; },
  delayReads(milliseconds: number) { readDelay = milliseconds; },
  delaySends(milliseconds: number) { sendDelay = milliseconds; },
  loseNextSendResponse() { loseSendResponse = true; },
  announceSendReceipt() {
    if (!uncertain || !lines.some((line) => line.id === uncertain)) throw new Error('No committed send to announce');
    waiting = waiting.filter((line) => line.id !== uncertain);
    uncertain = undefined;
    pendingLine = undefined;
    emit('signal', signal());
  },
  append: (text: string, id?: string) => appendLine(text, peer.uid, id),
  hide(value: boolean) { hidden = value; document.dispatchEvent(new Event('visibilitychange')); },
  offline(value: boolean) {
    browserOnline = !value;
    signalCached = value;
    readError = value ? 503 : 0;
    window.dispatchEvent(new Event(value ? 'offline' : 'online'));
    emit('signal', signal(), value);
  },
  interruptApiAndSignal(value: boolean) {
    signalCached = value;
    readError = value ? 503 : 0;
    emit('signal', signal(), value);
  },
  denySend() { canSend = false; sendError = 403; },
  failNextSend() { sendError = 503; },
  async trustBrowser() {
    const namespace = firebaseConfig.projectId + '-(default)';
    const id = actor.uid;
    await realVaultStore(namespace).add({ uid: id, registered: true, publicKeys: { deviceId: device } } as DeviceVault);
    await rememberedDeviceStore(namespace, id, device).save('sample test passphrase only');
  },
  async forgetBrowser() {
    await rememberedDeviceStore(firebaseConfig.projectId + '-(default)', actor.uid, device).remove();
  },
  platformActions: () => [...platformActions],
  changePermissions() { canSend = false; renderServer({ ...initialServer, ownerId: peer.uid }); },
  addPeer() { room = { ...room, roster: [actor, peer], revision: room.revision + 1 }; emit('signal', signal()); },
  replacePeerMembership() {
    room = { ...room, removals: [peer.uid], revision: room.revision + 1 };
    renderServer({ ...initialServer, memberJoinedAt: { ...initialServer.memberJoinedAt, [peer.uid]: 2000 } });
  },
  startRotation() { room = { ...room, roster: [actor, peer], removals: [peer.uid], revision: room.revision + 1 }; },
  completeRotation() {
    room = { ...room, roster: [actor], removals: [], epoch: room.epoch + 1, revision: room.revision + 1, seq: room.seq + 1 };
    emit('signal', signal());
  },
  revoke() {
    readError = 403;
    lifecycle = { activeDeviceId: 'different-device', devices: { [device]: { revoked: true } } };
    emit('device', lifecycle);
  },
};

export const adminCommands: Array<{ server: string; action: Record<string, unknown> }> = [];
const platformActions: string[] = [];
export async function applyActionCode(_:unknown,code:string){
  if(code==='invalid')throw Object.assign(new Error('expired'),{code:'auth/expired-action-code'});
  platformActions.push('email-confirmation');
}
export const auth = { async authStateReady(){}, currentUser: {
  uid: 'me', emailVerified: true, providerData: [{ providerId: 'google.com' }],
  async getIdToken() { return 'platform-test-token'; },
  async getIdTokenResult() { return {authTime:new Date().toISOString()}; },
} };
export class GoogleAuthProvider { setCustomParameters(){} }
export async function linkWithPopup(user:any){user.providerData.push({providerId:'google.com',email:user.email});}
export async function updatePassword(user:any){user.providerData.push({providerId:'password'});}
export const googleProvider = {};
export const EmailAuthProvider = { credential: () => undefined };
export async function reauthenticateWithCredential() { platformActions.push('reauthenticate'); }
let rejectConfirmation = false;
let waitForConfirmation: Promise<void> | undefined;
let releaseConfirmation: (() => void) | undefined;
export function rejectNextConfirmation() { rejectConfirmation = true; }
export function holdConfirmation() { waitForConfirmation = new Promise((resolve) => { releaseConfirmation = resolve; }); }
export function finishConfirmation() { releaseConfirmation?.(); waitForConfirmation = undefined; releaseConfirmation = undefined; }
export async function reauthenticateWithPopup() {
  if (rejectConfirmation) {
    rejectConfirmation = false;
    throw new Error('Cancelled');
  }
  platformActions.push('reauthenticate');
  await waitForConfirmation;
}
export async function updateServerAdministration(_: unknown, server: string, action: Record<string, unknown>) {
  adminCommands.push({ server, action });
  if (action.op === 'platformModerateMessage') platformActions.push(action.op + '/' + server);
  if (action.op === 'moderateMessage' && typeof action.target === 'string') {
    removedIds.push(action.target);
    room.moderationSeq = removedIds.length;
    room.revision++;
    emit('signal', signal());
  }
}
export async function fetchServerAudit() { return [{ id: 'audit1', action: 'kick', actorId: 'me', targetId: 'u_yuki', at: 1000 }]; }
export async function fetchServerBans() { return [{ uid: 'u_yuki', rank: 20, protected: false, at: 1000 }]; }
