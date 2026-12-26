import {peerTrust,singleStatus,type PeerTrust,type LegacyPin} from './peerTrust';
import {notifyForMessage} from '../utils/secureMessageActions';
import * as wasm from '@kinsh/vodozemac-wasm';
const { Account, Session } = wasm;
import { historySender, rememberHistory, type HistoryQueue, type HistorySubmit } from '../utils/historyConsent';
import { expireLocalPosts, trimSecureHistory } from '../utils/secureHistory';
import { openEncryptedStore } from './encryptedStore';
import { verifyDevicePublicKeys, type DevicePublicKeys } from './deviceKeys';
import { advanceDmInboxCursor, type DmInboxCursor, type DmInboxStart } from './dmInboxCursor';
import { recordDiagnostic } from '../security/diagnostics';
import { mergeTransferred, transferable, type HistoryLine } from './historyTransfer';

const encoder = new TextEncoder();
const signing = { name: 'ECDSA', hash: 'SHA-256' };
let initialized: Promise<unknown> | undefined;
export async function loadOlm() {
  const init = Reflect.get(wasm, 'default');
  if (typeof init === 'function') {
    initialized ??= Promise.resolve().then(() => init()).catch((error) => { initialized = undefined; throw error; });
  }
  await initialized;
}
const b64 = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data)));
const unb64 = (data: string) => Uint8Array.from(atob(data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export interface OlmBundle {
  version: 1;
  device: DevicePublicKeys;
  identity: string;
  prekeys: string;
  signature: string;
  epoch?: number;
}
export interface DmEnvelope {
  version: 1;
  id: string;
  sender: string;
  recipient: string;
  sessionId: string;
  messageType: 0 | 1;
  ciphertext: string;
  senderIdentity?: string;
  recipientIdentity?: string;
}
export type DmLine = Pick<DmEnvelope, 'id' | 'sender'> & { text: string; confirmedAt?: number; backupSource?: 'linked'; delivery?: 'queued' | 'pending' | 'stopped' };
export const DM_SEND_QUEUE_LIMIT = 20;
export interface DmInboxRecord { cursor: DmInboxCursor; envelope?: DmEnvelope; legacyAnchor?: true }
type Room = HistoryQueue & { peerSignature: string; trust?:PeerTrust; sessions: Record<string, string>; preferred?: string; lines: DmLine[]; outbox?: DmEnvelope; waiting?: DmLine[]; hiddenIds?: string[];
  inboxCursor?: DmInboxCursor; previousReceivedId?: string };
export type LocalState = { bundle: OlmBundle; account: string; rooms: Record<string, Room> };

function bundleBytes(bundle: Omit<OlmBundle, 'signature'>) {
  return encoder.encode(JSON.stringify(['Covo Olm v1', bundle.device.uid, bundle.device.deviceId, bundle.identity, bundle.prekeys]));
}

export function prekeysOf(bundle: OlmBundle): string[] {
  const keys: unknown = JSON.parse(bundle.prekeys);
  if (!Array.isArray(keys) || keys.length !== 32 || new Set(keys).size !== 32
    || !keys.every((key) => typeof key === 'string' && /^[A-Za-z0-9+/]{43}$/.test(key))) throw new Error('Invalid prekeys');
  return keys;
}

export async function verifyOlmBundle(bundle: OlmBundle, uid: string) {
  if (bundle.version !== 1 || bundle.device.uid !== uid || !/^[A-Za-z0-9+/]{43}$/.test(bundle.identity)
    || !await verifyDevicePublicKeys(bundle.device)) throw new Error('Invalid device');
  prekeysOf(bundle);
  const key = await crypto.subtle.importKey('spki', unb64(bundle.device.deviceSigningPublicKey),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (!await crypto.subtle.verify(signing, key, unb64(bundle.signature), bundleBytes(bundle))) throw new Error('Invalid device signature');
}

export async function createOlmIdentity(device: DevicePublicKeys, key: CryptoKey): Promise<LocalState> {
  await loadOlm();
  const account = new Account();
  try {
    account.generateOneTimeKeys(32);
    const identity: string = JSON.parse(account.identityKeys()).curve25519;
    const prekeys = JSON.stringify(Object.values(JSON.parse(account.oneTimeKeys()).curve25519));
    const fields = { version: 1 as const, device, identity, prekeys };
    const signature = b64(await crypto.subtle.sign(signing, key, bundleBytes(fields)));
    account.markKeysAsPublished();
    return { bundle: { ...fields, signature }, account: account.pickle(), rooms: {} };
  } finally { account.free(); }
}

export async function refreshOlmKeys(previous:OlmBundle,pickle:string,key:CryptoKey){
  await loadOlm();
  const account=Account.fromPickle(pickle);
  try{
    if(JSON.parse(account.identityKeys()).curve25519!==previous.identity) throw new Error('Identity changed');
    account.generateOneTimeKeys(32);
    const prekeys=JSON.stringify(Object.values(JSON.parse(account.oneTimeKeys()).curve25519));
    const fields={...previous,prekeys};
    const signature=b64(await crypto.subtle.sign(signing,key,bundleBytes(fields)));
    account.markKeysAsPublished();
    return {bundle:{...fields,signature},account:account.pickle()};
  }finally{account.free();}
}

function encodeMessage(thread: string, message: Omit<DmEnvelope, 'sessionId' | 'messageType' | 'ciphertext'>, text: string) {
  return JSON.stringify([1, thread, message.id, message.sender, message.recipient, text]);
}

export function encryptOlm(accountPickle: string, sessionPickle: string | undefined, peer: OlmBundle, oneTimeKey: string | undefined,
  thread: string, fields: Omit<DmEnvelope, 'sessionId' | 'messageType' | 'ciphertext'>, body: string) {
  const account = Account.fromPickle(accountPickle);
  let session: ReturnType<typeof Session.fromPickle> | undefined;
  try {
    if (!sessionPickle && !oneTimeKey) throw new Error('Prekey required');
    session = sessionPickle ? Session.fromPickle(sessionPickle) : account.createOutboundSession(peer.identity, oneTimeKey!);
    const encrypted = JSON.parse(session.encrypt(encodeMessage(thread, fields, body)));
    const message: DmEnvelope = { ...fields, sessionId: session.sessionId(), messageType: encrypted.type, ciphertext: encrypted.body };
    if (!validEnvelope(message)) throw new Error('Invalid ciphertext');
    return { message, session: session.pickle() };
  } catch (error) {
    recordDiagnostic('crypto', 'encrypt-failed');
    throw error;
  } finally { session?.free(); account.free(); }
}

function validEnvelope(message: DmEnvelope) {
  return message.version === 1 && /^[0-9a-f-]{36}$/.test(message.id) && /^[A-Za-z0-9+/]{43}$/.test(message.sessionId)
    && (message.messageType === 0 || message.messageType === 1) && message.ciphertext.length <= 24_000
    && /^[A-Za-z0-9+/]+$/.test(message.ciphertext);
}

export function decryptOlm(accountPickle: string, sessionPickle: string | undefined, peer: OlmBundle, thread: string, message: DmEnvelope) {
  if (!validEnvelope(message) || message.sender !== peer.device.uid) throw new Error('Invalid envelope');
  const account = Account.fromPickle(accountPickle);
  let session: ReturnType<typeof Session.fromPickle> | undefined;
  try {
    let plaintext: string;
    if (sessionPickle) {
      session = Session.fromPickle(sessionPickle);
      plaintext = session.decrypt(message.messageType, message.ciphertext);
    } else {
      if (message.messageType !== 0) throw new Error('Initial message required');
      const inbound = account.createInboundSession(message.ciphertext);
      try {
        if (inbound.senderIdentityKey !== peer.identity) throw new Error('Unexpected identity');
        session = inbound.takeSession();
        plaintext = inbound.plaintext;
      } finally { inbound.free(); }
    }
    if (session.sessionId() !== message.sessionId) throw new Error('Unexpected session');
    const fields = JSON.parse(plaintext);
    const text = fields[5];
    if (typeof text !== 'string' || text.length > 2000 || plaintext !== encodeMessage(thread, message, text)) throw new Error('Misrouted message');
    return { text, account: account.pickle(), session: session.pickle() };
  } catch (error) {
    recordDiagnostic('crypto', 'decrypt-failed');
    throw error;
  } finally { session?.free(); account.free(); }
}

export function openOlmStore(namespace: string, uid: string, passphrase: string) {
  return openEncryptedStore<LocalState>('Olm', namespace, uid, passphrase);
}

// Only the existing, locally decrypted archive may be carried forward. No legacy outbox is replayed.
export async function legacyDmArchive(namespace:string,uid:string,secret:string,thread:string,device:string){
  const store=await openOlmStore(namespace,uid,secret);
  try{
    return await store.update(async state=>{
      if(!state) throw new Error('Legacy store unavailable');
      const room=state.bundle.device.deviceId===device?state.rooms[thread]:undefined;
      const hidden=new Set(room?.hiddenIds);
      const result:DmLine[]=room?[...room.lines,...(room.waiting??[])].filter(line=>!hidden.has(line.id))
        .map(line=>line.id===room.outbox?.id || line.delivery || room.waiting?.some(w=>w.id===line.id)
          ? {...line,delivery:'stopped' as const}:line):[];
      const pin:LegacyPin|undefined=room && {peerSignature:room.peerSignature,trust:room.trust};
      return {state,result:{lines:result,pin}};
    },()=>({lines:[] as DmLine[],pin:undefined as LegacyPin|undefined}));
  }finally{store.close();}
}

export type OlmStore = Awaited<ReturnType<typeof openOlmStore>>;
export interface DmTransport {
  submitHistory?: HistorySubmit;
  reserve(peer: OlmBundle): Promise<string>;
  send(envelope: DmEnvelope, firstAttempt?: boolean, notify?:boolean): Promise<void>;
}

type PendingSend = { envelope: DmEnvelope; firstAttempt: boolean; notify:boolean };

export function createOlmConversation(store: Pick<OlmStore, 'update'>, transport: DmTransport, thread: string, peer: OlmBundle) {
  function useRoom(state: LocalState | undefined) {
    const room = state?.rooms[thread];
    if (!state || !room || singleStatus(room,state.bundle.device,peer)!=='confirmed') throw new Error('Peer confirmation required');
    return { state, room };
  }
  const submit = historySender(transport.submitHistory, ids => store.update(async value => {
    const { state, room } = useRoom(value);
    room.historyCandidates = room.historyCandidates?.filter(([id]) => !ids.includes(id)) ?? [];
    return { state: { ...state }, result: undefined };
  }));
  function trim(room: Room) {
    const prior = room.lines;
    room.lines = trimSecureHistory(room.lines, (line) => line.sender, {
      pending: room.outbox?.id, hidden: room.hiddenIds, queued: room.waiting,
    });
    if (transport.submitHistory && prior !== room.lines) rememberHistory(room, prior, room.lines, line => line.sender, room.hiddenIds, room.outbox?.id);
  }
  function visibleLines(room: Room) {
    const hidden = new Set(room.hiddenIds);
    const pending = room.outbox && room.lines.find((line) => line.id === room.outbox?.id);
    if (!hidden.size && !pending && !room.waiting?.length) return room.lines;
    return [
      ...room.lines.filter((line) => !hidden.has(line.id))
        .map((line) => line.id === pending?.id ? { ...line, delivery: 'pending' as const } : line),
      ...(room.waiting ?? []).map((line) => ({ ...line, delivery: 'queued' as const })),
    ];
  }
  function accept(state: LocalState, room: Room, message: DmEnvelope) {
    if (message.recipient !== state.bundle.device.uid
      || (message.recipientIdentity && message.recipientIdentity !== state.bundle.identity)
      || (message.senderIdentity && message.senderIdentity !== peer.identity) || room.lines.some((line) => line.id === message.id)) return false;
    const result = decryptOlm(state.account, room.sessions[message.sessionId], peer, thread, message);
    state.account = result.account;
    room.sessions[message.sessionId] = result.session;
    // Simultaneous first sends converge on the same session identifier.
    if (!room.preferred || message.sessionId < room.preferred) room.preferred = message.sessionId;
    room.lines.push({ id: message.id, sender: message.sender, text: result.text });
    room.previousReceivedId = message.id;
    return true;
  }
  async function deliver(pending: PendingSend | undefined, active: () => boolean) {
    if (!pending || !active()) return undefined;
    const { envelope, firstAttempt } = pending;
    await transport.send(envelope, firstAttempt, pending.notify);
    return store.update(async (value) => {
      const { state, room } = useRoom(value);
      if (room.outbox?.id === envelope.id) {
        delete room.outbox;
        return { state: { ...state }, result: visibleLines(room) };
      }
      return { state, result: visibleLines(room) };
    });
  }
  async function flush(expectedId?: string) {
    const pending = await store.update(async (value) => {
      const { state, room } = useRoom(value);
      return { state, result: expectedId && room.outbox?.id !== expectedId ? undefined : room.outbox && {envelope:room.outbox,firstAttempt:false,
        notify:notifyForMessage(room.lines.find(l=>l.id===room.outbox!.id)?.text??'')} };
    });
    return Boolean(await deliver(pending, () => true));
  }
  function prepare(state: LocalState, room: Room, { id, sender, text }: DmLine, prekey?: string) {
    const { message, session } = encryptOlm(state.account, room.preferred ? room.sessions[room.preferred] : undefined,
      peer, prekey, thread, { version: 1, id, sender, recipient: peer.device.uid }, text);
    room.sessions[message.sessionId] = session;
    room.preferred = message.sessionId;
    room.outbox = { ...message, senderIdentity: state.bundle.identity, recipientIdentity: peer.identity };
    room.lines = [...room.lines, { id, sender, text }];
    trim(room);
    return room.outbox;
  }
  function validateSend(body: string, id: string) {
    if (!body.trim() || body.length > 2000 || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid message');
  }
  return {
    async confirm(replacePeerKey = false,expectedSignature?:string|null,source:'manual'|'qr'='manual') {
      await store.update(async (state) => {
        if (!state) throw new Error('Local identity required');
        const previous = state.rooms[thread];
        if (singleStatus(previous,state.bundle.device,peer)==='confirmed') return { state, result: undefined };
        if (expectedSignature!==undefined && (previous?.peerSignature??null)!==expectedSignature)
          throw new Error('Confirmation changed in another tab');
        if (previous && !replacePeerKey) throw new Error('Peer key change requires explicit confirmation');
        const history = previous ? [...previous.lines.map((line) => line.id === previous.outbox?.id
          ? { ...line, delivery: 'stopped' as const } : line),
        ...(previous.waiting ?? []).map((line) => ({ ...line, delivery: 'stopped' as const }))] : [];
        state.rooms[thread] = { peerSignature: peer.signature, trust:peerTrust(state.bundle.device,peer.device,source), sessions: {}, lines: history, hiddenIds: previous?.hiddenIds,
          previousReceivedId: previous?.previousReceivedId };
        trim(state.rooms[thread]);
        return { state: { ...state }, result: undefined };
      });
    },
    async lines() {
      return store.update(async (state) => {
        const data = useRoom(state);
        return { state: data.state, result: visibleLines(data.room) };
      });
    },
    backupHistory(input?: { head:string|null; lines: HistoryLine[]; current: () => boolean }) {
      return store.update<{head:string|null;lines:HistoryLine[];added:number}>(async (value) => {
        if (input && !input.current()) throw Error('history-changed');
        const {state,room} = useRoom(value);
        if (room.outbox || room.waiting?.length) throw Error('history-changed');
        const local = room.lines.map(line => ({ ...line, author: line.sender }));
        const head = room.inboxCursor?.id ?? null;
        if (!input) return {state, result: {head, lines: transferable(local, room.hiddenIds), added: 0}};
        if (input.head !== head) throw Error('history-changed');
        const merged = mergeTransferred(local, input.lines, room.hiddenIds, room.historyCandidates?.map(([id]) => id));
        const existing = new Map(room.lines.map(line => [line.id,line]));
        const added = merged.filter(line => !existing.has(line.id)).length;
        if (added) room.lines = merged.map(({author, id, text, confirmedAt}) => existing.get(id) ?? ({sender: author, id, text, confirmedAt}));
        return {state: added ? {...state} : state, result: {head, lines: merged, added}};
      });
    },
    async inboxStart(): Promise<DmInboxStart> {
      return store.update(async (value) => {
        const { state, room } = useRoom(value);
        return { state, result: { cursor: room.inboxCursor, previousReceivedId: room.previousReceivedId
          ?? room.lines.filter((line) => line.sender === peer.device.uid).at(-1)?.id } };
      });
    },
    async receiveInbox(records: readonly DmInboxRecord[], active: () => boolean, complete = false) {
      let ready: HistoryQueue | undefined;
      const result = await store.update(async (value) => {
        const { state, room } = useRoom(value);
        if (!active()) throw new Error('DM sync was closed');
        ready = undefined;
        let advanced = false;
        const initial = room.lines;
        for (const { cursor, envelope, legacyAnchor } of records) {
          const next = legacyAnchor ? (room.inboxCursor ? undefined : cursor) : advanceDmInboxCursor(room.inboxCursor, cursor);
          if (!next) continue;
          const confirmedAt = cursor.seconds * 1000 + Math.ceil(cursor.nanoseconds / 1e6);
          if (envelope) {
            if (envelope.id !== cursor.id) throw new Error('DM document identity mismatch');
            if (initial === room.lines) room.lines = initial.slice();
            if (accept(state, room, envelope)) {
              room.lines[room.lines.length - 1].confirmedAt = confirmedAt;
            }
          } else if (!legacyAnchor) {
            // Our own committed message is present in the same ordered snapshot.
            // A retry or an offline queue can be much older than its server timestamp.
            const own = room.lines.findIndex(line => line.id === cursor.id && line.sender === state.bundle.device.uid);
            if (own >= 0) {
              if (initial === room.lines) room.lines = initial.slice();
              room.lines[own] = { ...room.lines[own], confirmedAt };
            }
          }
          room.inboxCursor = next;
          advanced = true;
        }
        if (room.lines.length > initial.length) trim(room);
        if (complete && !room.outbox && !room.waiting?.length) {
          const retained = expireLocalPosts(room.lines, line => line.sender, room.hiddenIds);
          if (transport.submitHistory) {
            if (rememberHistory(room, room.lines, retained, line => line.sender, room.hiddenIds)) advanced = true;
            ready = room;
          }
          if (retained !== room.lines) {
            room.lines = retained;
            advanced = true;
          }
        }
        return { state: advanced ? { ...state } : state, result: visibleLines(room) };
      });
      if (ready && active()) submit(ready);
      return result;
    },
    async hide(id: string) {
      await store.update(async (value) => {
        const { state, room } = useRoom(value);
        if (!room.lines.some((line) => line.id === id) || room.hiddenIds?.includes(id)) return { state, result: undefined };
        room.hiddenIds = [...(room.hiddenIds ?? []), id];
        return { state: { ...state }, result: undefined };
      });
    },
    flush,
    async enqueue(body: string, id: string) {
      return this.enqueueMany([{ text: body, id }]);
    },
    async enqueueMany(posts: {text: string; id: string}[]) {
      posts.forEach(({text, id}) => validateSend(text, id));
      return store.update(async (value) => {
        const { state, room } = useRoom(value);
        const sender = state.bundle.device.uid;
        const indexed = new Map([...room.lines, ...room.waiting ?? []].map(line => [line.id, line]));
        const queued = posts.flatMap(({id, text}) => {
          const previous = indexed.get(id);
          if (previous && (previous.sender !== sender || previous.text !== text)) throw new Error('Message conflict');
          if (previous) return [];
          const item = { id, sender, text };
          indexed.set(id, item);
          return [item];
        });
        if (!queued.length) return { state, result: visibleLines(room) };
        if ((room.waiting?.length ?? 0) + Number(Boolean(room.outbox)) + queued.length > DM_SEND_QUEUE_LIMIT) throw new Error('Send queue full');
        room.waiting = [...(room.waiting ?? []), ...queued];
        return { state: { ...state }, result: visibleLines(room) };
      });
    },
    async deliverNext(active: () => boolean) {
      async function next(prekey?: string) {
        return store.update<PendingSend | 'reserve' | undefined>(async (value) => {
          const { state, room } = useRoom(value);
          if (!active()) return { state, result: undefined };
          if (room.outbox) return { state, result: { envelope: room.outbox, notify:notifyForMessage(room.lines.find(l=>l.id===room.outbox!.id)?.text??''), firstAttempt: false } };
          const waiting = room.waiting?.[0];
          if (!waiting) return { state, result: undefined };
          if (!room.preferred && !prekey) return { state, result: 'reserve' };
          const envelope = prepare(state, room, waiting, prekey);
          room.waiting?.shift();
          return { state: { ...state }, result: { envelope, notify:notifyForMessage(waiting.text), firstAttempt: true } };
        });
      }
      let pending = await next();
      if (pending === 'reserve' && active()) pending = await next(await transport.reserve(peer));
      return pending === 'reserve' ? undefined : deliver(pending, active);
    },
    async send(body: string, id: string = crypto.randomUUID()) {
      validateSend(body, id);
      function next(prekey?: string) {
        return store.update<PendingSend | 'reserve' | undefined>(async (value) => {
          const { state, room } = useRoom(value);
          const previous = room.lines.find((line) => line.id === id);
          if (previous) {
            if (previous.sender !== state.bundle.device.uid || previous.text !== body) throw new Error('Message conflict');
            const envelope = room.outbox?.id === id ? room.outbox : undefined;
            return { state, result: envelope && { envelope, notify:notifyForMessage(body), firstAttempt: false } };
          }
          if (room.outbox || room.waiting?.length) throw new Error('Pending delivery');
          if (!room.preferred && !prekey) return { state, result: 'reserve' };
          const envelope = prepare(state, room, { id, sender: state.bundle.device.uid, text: body }, prekey);
          return { state: { ...state }, result: { envelope, notify:notifyForMessage(body), firstAttempt: true } };
        });
      }
      let pending = await next();
      if (pending === 'reserve') pending = await next(await transport.reserve(peer));
      if (pending === 'reserve') throw new Error('Prekey required');
      await deliver(pending, () => true);
    },
    async receive(message: DmEnvelope) {
      await store.update(async (value) => {
        const { state, room } = useRoom(value);
        room.lines = room.lines.slice();
        if (!accept(state, room, message)) return { state, result: undefined };
        trim(room);
        return { state: { ...state }, result: undefined };
      });
    },
  };
}
