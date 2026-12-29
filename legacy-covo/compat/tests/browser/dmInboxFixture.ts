import { trimSecureHistory } from '../../../../src/utils/secureHistory';
import { encodeSecureMessageAction } from '../../../../src/utils/secureMessageActions';
import type { DmLine } from '../../../../src/crypto/olmDm';
import { OlmPeerChangedError } from '../../../../src/services/firestoreOlmDm';
import type { OlmBundle } from '../../../../src/crypto/olmDm';
export { OlmDmAccessError, OlmPeerChangedError } from '../../../../src/services/firestoreOlmDm';

const thread = 'local__peer';
const target = '10000000-0000-4000-8000-000000000000';
const ownSignature = 'local-signature';
const peerSignature = 'peer-signature';
const oldLine: DmLine = { id: target, sender: 'peer', text: '取り消し前の本文' };
const visibleLine: DmLine = { id: '30000000-0000-4000-8000-000000000000', sender: 'peer', text: '同期後のメッセージ' };
const ownLine: DmLine = { id: '40000000-0000-4000-8000-000000000000', sender: 'local', text: '自分から送った本文' };
let lines = [oldLine];
let releaseSend: (() => void) | undefined;
let loseReceipt = false;
let changed = false;
const accepted = new Set<string>();
let deliveryAttempts = 0;

export const dmUser = { uid: 'local', emailVerified: true, async getIdToken() { return 'dm-test-token'; } };
export const auth = { currentUser: dmUser };
export const db = {};
export const firebaseConfig = { projectId: 'demo-covo-dm-fixture' };
const ownBundle = { signature: ownSignature, device: { uid: dmUser.uid, accountSigningPublicKey: 'local-key' } };
const store = {
  close() {},
  async update(fn: (state: unknown) => Promise<{ result: unknown }>) {
    return (await fn({ bundle: ownBundle, rooms: { [thread]: { peerSignature } } })).result;
  },
};
export const openDeviceVaultStore = () => ({ read: async () => ({ registered: true, publicKeys: { deviceId: 'mock-device' } }) });
export async function unlockDeviceVault() { return { deviceSigningKey: {} }; }
export const openSessionDeviceKeys = unlockDeviceVault;
export function clearSessionDeviceKeys() {}
export async function accountKeyFingerprint() { return 'test-fingerprint'; }
export async function loadOlm() {}
export async function verifyOlmBundle() {}
export async function openOlmStore() { return store; }
export async function createOlmIdentity() { throw new Error('Expected the existing mock identity'); }
export async function ensureOlmIdentity() { return ownBundle; }
export async function openActiveDmConnection() { return { database: db, epoch: 0 }; }
export const DM_SEND_QUEUE_LIMIT = 20;

let listener: { deliver: (records: [], complete: boolean) => Promise<void>; fail: (reason: { code: string }) => void } | undefined;
let subscribes = 0;
let historyReads = 0;
export const createOlmDmDirectory = () => ({
  read: async (uid: string) => ({ signature: uid === dmUser.uid ? ownSignature : peerSignature, device: { uid,accountSigningPublicKey:uid+'-key' } }),
  publish: async () => {},
  conversation: () => ({
    async send() {},
    invalidatePeer() {},
    subscribe(_: object, deliver: NonNullable<typeof listener>['deliver'], fail: NonNullable<typeof listener>['fail']) {
      listener = { deliver, fail };
      subscribes++;
      return () => { listener = undefined; };
    },
  }),
});
async function deliver(item: DmLine) {
  lines = lines.map((line) => line.id === item.id ? { ...line, delivery: 'pending' } : line);
  if (changed) throw new OlmPeerChangedError({ signature: 'replacement', device: { uid: 'peer',accountSigningPublicKey:'replacement-key' } } as OlmBundle);
  deliveryAttempts++;
  if (loseReceipt) {
    await new Promise<void>((resolve) => { releaseSend = resolve; });
    loseReceipt = false;
    accepted.add(item.id);
    throw new Error('Response was lost');
  }
  accepted.add(item.id);
  lines = lines.map((line) => line.id === item.id ? { ...line, delivery: undefined } : line);
}

export const createOlmConversation = () => ({
  async confirm(replace: boolean) {
    if (!replace || !changed) throw new Error('Expected a key change');
    changed = false;
    lines = lines.map((line) => line.delivery ? { ...line, delivery: 'stopped' } : line);
  },
  inboxStart: async () => ({}),
  receiveInbox: async () => lines,
  lines: async () => { historyReads++; return lines; },
  async enqueue(text: string, id: string) {
    lines = [...lines, { sender: dmUser.uid, text, id, delivery: 'queued' }];
    return lines;
  },
  async enqueueMany(posts: {id: string; text: string}[]) {
    lines = [...lines, ...posts.map(post => ({ ...post, sender: dmUser.uid, delivery: 'queued' as const }))];
    return lines;
  },
  async send(text: string, id: string = crypto.randomUUID()) {
    const item = { id, text, sender: dmUser.uid };
    lines = [...lines, item];
    await deliver(item);
  },
  async deliverNext(active: () => boolean) {
    const item = lines.find((line) => line.delivery === 'pending' || line.delivery === 'queued');
    if (!item || !active()) return undefined;
    await deliver(item);
    return lines;
  },
});

export const dmInboxQa = {
  async appendAttachment(text: string) {
    lines = [...lines, { id: crypto.randomUUID(), sender: 'peer', text }];
    await listener?.deliver([], true);
  },
  async pinnedHistory(retracted: boolean) {
    const history = [oldLine, { id: crypto.randomUUID(), sender: 'peer',
      text: encodeSecureMessageAction({ type: 'pin', target, on: true }) },
      ...Array.from({ length: 220 }, (_, i) => ({ id: crypto.randomUUID(), sender: 'peer', text: '履歴 ' + i }))];
    if (retracted) history.push({ id: crypto.randomUUID(), sender: 'peer',
      text: encodeSecureMessageAction({ type: 'retract', target }) });
    lines = trimSecureHistory(history, (line) => line.sender);
    await listener?.deliver([], true);
  },
  async history(length: number) {
    lines = Array.from({ length }, (_, i) => ({ id: 'dm-' + i, sender: 'peer', text: 'DMログ ' + i + ' 番' }));
    await listener?.deliver([], true);
  },
  changeKey() { changed = true; },
  sync: () => listener?.deliver([], true),
  subscribes: () => subscribes,
  historyReads: () => historyReads,
  writes: () => accepted.size,
  deliveryAttempts: () => deliveryAttempts,
  loseNextReceipt(before: boolean) { loseReceipt = before; },
  sendStarted: () => Boolean(releaseSend),
  failReceipt() { releaseSend?.(); releaseSend = undefined; },
  partial: () => listener?.deliver([], false),
  interrupt: () => listener?.fail({ code: 'inbox-sync' }),
  async showOriginal() {
    lines = [oldLine];
    await listener?.deliver([], true);
  },
  async finish(includeOwn = false) {
    lines = [oldLine, { id: '20000000-0000-4000-8000-000000000000', sender: 'peer',
      text: encodeSecureMessageAction({ type: 'retract', target }) }, visibleLine];
    if (includeOwn) lines.push(ownLine, { id: '50000000-0000-4000-8000-000000000000', sender: 'peer',
      text: encodeSecureMessageAction({ type: 'reply', target: ownLine.id, text: '相手からの返信' }) });
    await listener?.deliver([], true);
  },
};
