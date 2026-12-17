import type { SignedAction } from './deviceLifecycle';
import { getMlsCiphersuite } from './mlsCiphersuite';
import { recordDiagnostic } from '../security/diagnostics';
import {
  clientStateDecoder, clientStateEncoder, createApplicationMessage, createCommit, createGroup, decode,
  defaultCredentialTypes, defaultProposalTypes, encode as encodeMls, generateKeyPackage,
  getGroupMembers, getLeafNodeAt, joinGroup, keyPackageDecoder, keyPackageEncoder,
  mlsMessageDecoder, mlsMessageEncoder, privateKeyPackageDecoder, privateKeyPackageEncoder,
  processKeyPackage, processMessage, wireformats, type ClientState, type Credential, type MlsContext,
} from 'ts-mls';
import { decode as unbase, encode as base } from './deviceKeys';

const text = new TextEncoder();
const strings = new TextDecoder('utf-8', { fatal: true });
export const MLS_LIMIT = 12;
export const MLS_DEVICE_LIMIT = 2;
export function removed(room:MlsRoom,member:Pick<MlsMember,'uid'|'device'>){
  return room.removals.includes(member.uid) || room.removals.includes(member.uid+':'+member.device);
}
export function canAddMlsDevice(room:MlsRoom,uid:string,device:string){
  const rows=[...room.roster,...room.joins];
  const mine=rows.filter(m=>m.uid===uid);
  return !room.removals.includes(uid) && !mine.some(m=>m.device===device)
    && mine.length<MLS_DEVICE_LIMIT && (mine.length>0 || new Set(rows.map(m=>m.uid)).size<MLS_LIMIT);
}
export interface MlsMember {
  uid: string;
  device: string;
  packageId: string;
  signatureKey: string;
  since: number;
  membershipStarted?: number;
  initializesRoom?: boolean;
}
export interface MlsJoin extends MlsMember { keyPackage: string; expiresAt?: number }
export interface MlsEvent {
  confirmedAt?: number;
  id: string;
  seq: number;
  epoch: number;
  author: string;
  authorDevice?: string;
  kind: 'commit' | 'message';
  wire: string;
  roster?: MlsMember[];
  welcome?: string;
  joins?: string[];
}
export interface MlsRoom {
  epoch: number;
  revision: number;
  seq: number;
  roster: MlsMember[];
  joins: MlsJoin[];
  removals: string[];
  bans: string[];
  closed: boolean;
  moderationSeq?: number;
}
export interface MlsRemoval { id: string; seq: number }
export interface MlsView { room: MlsRoom | null; events: MlsEvent[]; canBan: boolean; canSend: boolean; canModerate?: boolean; moderated?: MlsRemoval[] }
export interface MlsSendReceipt {
  event: MlsEvent;
  revision: number;
  moderationSeq: number;
  canBan: boolean;
  canModerate: boolean;
}
export type MlsCommand =
  | { op: 'init' | 'join'; id: string; keyPackage: string; proof: SignedAction }
  | { op: 'leave' }
  | { op: 'ban'; target: string }
  | { op: 'commit'; id: string; seq: number; revision: number; epoch: number; wire: string; welcome?: string }
  | { op: 'send'; silent?:true; id: string; seq: number; epoch: number; wire: string };
export interface MlsLine { confirmedAt?: number; id: string; author: string; text: string }

function packed(data: Uint8Array) { return base(new Uint8Array(data).buffer); }
function identity(member: Pick<MlsMember, 'uid' | 'device' | 'packageId'>) {
  return JSON.stringify([member.uid, member.device, member.packageId]);
}
function credentialId(credential: Credential) {
  if (!('identity' in credential) || credential.credentialType !== defaultCredentialTypes.basic) throw new Error('Unsupported MLS credential');
  return strings.decode(credential.identity);
}
function memberFor(credential: Credential, roster: MlsMember[]) {
  const id = credentialId(credential);
  return roster.find((member) => identity(member) === id);
}
async function context(roster: MlsMember[]): Promise<MlsContext> {
  return {
    cipherSuite: await getMlsCiphersuite(),
    authService: {
      batchSize: MLS_LIMIT,
      async validateCredentialBatch(batches) {
        return batches.flat().every(({ credential, signaturePublicKey }) => {
          const member = memberFor(credential, roster);
          return member && member.signatureKey === packed(signaturePublicKey);
        }) ? { kind: 'ok' } : { kind: 'error', error: 'Unapproved group credential' };
      },
    },
  };
}
function stateFrom(value: string) {
  const state = decode(clientStateDecoder, unbase(value));
  if (!state) throw new Error('Invalid MLS state');
  return state;
}
function stored(state: ClientState) { return packed(encodeMls(clientStateEncoder, state)); }

export function readMlsPackage(value: string, member: Pick<MlsMember, 'uid' | 'device' | 'packageId'>): MlsJoin {
  const keyPackage = decode(keyPackageDecoder, unbase(value));
  if (!keyPackage || keyPackage.cipherSuite !== 1 || credentialId(keyPackage.leafNode.credential) !== identity(member)) {
    throw new Error('Invalid MLS KeyPackage');
  }
  return { ...member, signatureKey: packed(keyPackage.leafNode.signaturePublicKey), since: 0, keyPackage: value };
}

export async function newMlsPackage(uid: string, device: string, packageId = crypto.randomUUID()) {
  const member = { uid, device, packageId };
  const { publicPackage, privatePackage } = await generateKeyPackage({
    credential: { credentialType: defaultCredentialTypes.basic, identity: text.encode(identity(member)) },
    cipherSuite: (await context([])).cipherSuite,
  });
  return {
    join: readMlsPackage(packed(encodeMls(keyPackageEncoder, publicPackage)), member),
    privatePackage: packed(encodeMls(privateKeyPackageEncoder, privatePackage)),
  };
}
export type PreparedMlsJoin = Awaited<ReturnType<typeof newMlsPackage>>;

function keyMaterial(prepared: PreparedMlsJoin) {
  const keyPackage = decode(keyPackageDecoder, unbase(prepared.join.keyPackage));
  const privateKeys = decode(privateKeyPackageDecoder, unbase(prepared.privatePackage));
  if (!keyPackage || !privateKeys) throw new Error('MLS enrollment key unavailable');
  return { keyPackage, privateKeys };
}
function assertGroup(state: ClientState, groupId: string, epoch: number, roster: MlsMember[]) {
  if (strings.decode(state.groupContext.groupId) !== groupId || state.groupContext.epoch !== BigInt(epoch)) throw new Error('MLS group or epoch mismatch');
  const leaves = getGroupMembers(state);
  const matched = new Set(leaves.map((leaf) => {
    const member = memberFor(leaf.credential, roster);
    if (!member || member.signatureKey !== packed(leaf.signaturePublicKey)) throw new Error('Unapproved MLS leaf');
    return identity(member);
  }));
  if (leaves.length !== roster.length || matched.size !== roster.length) throw new Error('MLS roster mismatch');
}

export async function newMlsGroup(groupId: string, prepared: PreparedMlsJoin) {
  const keys = keyMaterial(prepared);
  return stored(await createGroup({
    context: await context([prepared.join]), groupId: text.encode(groupId),
    keyPackage: keys.keyPackage, privateKeyPackage: keys.privateKeys,
  }));
}

export function nextMlsRoster(room: MlsRoom) {
  if (room.removals.length) return room.roster.filter((member) => !removed(room,member));
  const selected = room.joins[0];
  if (!selected) return room.roster;
  const { keyPackage: _wire, expiresAt: _expires, ...publicFields } = selected;
  return [...room.roster, { ...publicFields, since: room.seq + 1 }];
}

function commitAad(groupId: string, id: string, epoch: number, roster: MlsMember[]) {
  return text.encode(JSON.stringify([groupId, id, epoch, roster.map(identity)]));
}
function epochOf(wire: string) {
  const packet = decode(mlsMessageDecoder, unbase(wire));
  if (!packet) throw new Error('Invalid MLS message');
  return packet;
}

export async function commitMlsChange(groupId: string, current: string, room: MlsRoom, id: string) {
  const state = stateFrom(current);
  assertGroup(state, groupId, room.epoch, room.roster);
  const roster = nextMlsRoster(room);
  const engine = await context([...room.roster, ...room.joins.slice(0, 1)]);
  const proposals = [];
  if (room.removals.length) {
    for (const [index, node] of state.ratchetTree.entries()) {
      const member=node && 'leaf' in node ? memberFor(node.leaf.credential,room.roster) : undefined;
      if (member && removed(room,member)) {
        proposals.push({ proposalType: defaultProposalTypes.remove, remove: { removed: index / 2 } });
      }
    }
  } else {
    const awaiting = room.joins[0];
    const keyPackage = awaiting && decode(keyPackageDecoder, unbase(awaiting.keyPackage));
    if (!keyPackage) throw new Error('No valid pending member');
    proposals.push(await processKeyPackage({ context: engine, state, keyPackage }));
  }
  if (!proposals.length || !roster.length) throw new Error('No surviving MLS members');
  const result = await createCommit({
    context: engine, state, extraProposals: proposals, wireAsPublicMessage: true,
    ratchetTreeExtension: true, authenticatedData: commitAad(groupId, id, room.epoch + 1, roster),
  });
  try {
    assertGroup(result.newState, groupId, room.epoch + 1, roster);
    return {
      state: stored(result.newState), wire: packed(encodeMls(mlsMessageEncoder, result.commit)),
      ...(result.welcome && { welcome: packed(encodeMls(mlsMessageEncoder, result.welcome)) }),
    };
  } finally { result.consumed.forEach((secret) => secret.fill(0)); }
}

export function validateMlsWire(group: string, epoch: number, kind: MlsEvent['kind'], wire: string) {
  const packet = epochOf(wire);
  if (kind === 'commit' && packet.wireformat === wireformats.mls_public_message) {
    const content = packet.publicMessage.content;
    return content.epoch === BigInt(epoch) && strings.decode(content.groupId) === group && 'commit' in content;
  }
  if (kind === 'message' && packet.wireformat === wireformats.mls_private_message) {
    return packet.privateMessage.epoch === BigInt(epoch) && strings.decode(packet.privateMessage.groupId) === group
      && packet.privateMessage.contentType === 1;
  }
  return false;
}
export function validateMlsWelcome(wire: string) { return epochOf(wire).wireformat === wireformats.mls_welcome; }

export async function acceptMlsWelcome(groupId: string, prepared: PreparedMlsJoin, event: MlsEvent) {
  if (!event.welcome || !event.roster) throw new Error('MLS welcome missing');
  const packet = epochOf(event.welcome);
  if (packet.wireformat !== wireformats.mls_welcome) throw new Error('Invalid MLS welcome');
  const session = await joinGroup({ context: await context(event.roster), welcome: packet.welcome, ...keyMaterial(prepared) });
  assertGroup(session, groupId, event.epoch, event.roster);
  return stored(session);
}

export async function encryptMlsMessage(groupId: string, current: string, room: MlsRoom, id: string, author: string, body: string) {
  if (!body.trim() || body.length > 2000 || room.removals.length || room.joins.length || room.closed) throw new Error('MLS room is updating');
  const state = stateFrom(current);
  assertGroup(state, groupId, room.epoch, room.roster);
  const result = await createApplicationMessage({
    context: await context(room.roster), state, message: text.encode(JSON.stringify([id, author, body])),
  }).catch((error) => {
    recordDiagnostic('crypto', 'encrypt-failed');
    throw error;
  });
  try {
    return { state: stored(result.newState), wire: packed(encodeMls(mlsMessageEncoder, result.message)) };
  } finally { result.consumed.forEach((secret) => secret.fill(0)); }
}

export async function receiveMlsEvent(groupId: string, current: string, roster: MlsMember[], event: MlsEvent) {
  const state = stateFrom(current);
  const packet = epochOf(event.wire);
  if (packet.wireformat !== (event.kind === 'commit' ? wireformats.mls_public_message : wireformats.mls_private_message)
    || (packet.wireformat !== wireformats.mls_public_message && packet.wireformat !== wireformats.mls_private_message)) throw new Error('Unexpected MLS wire type');
  const nextRoster = event.roster ?? roster;
  const allowed = [...roster, ...nextRoster.filter((next) => !roster.some((old) => identity(old) === identity(next)))];
  const result = await processMessage({ context: await context(allowed), state, message: packet }).catch((error) => {
    recordDiagnostic('crypto', 'decrypt-failed');
    throw error;
  });
  try {
    const sender = result.senderLeafIndex === undefined ? undefined : memberFor(getLeafNodeAt(state, result.senderLeafIndex).credential, roster);
    if (sender?.uid !== event.author || (event.authorDevice!==undefined && sender.device!==event.authorDevice)) throw new Error('MLS sender mismatch');
    assertGroup(result.newState, groupId, event.epoch, nextRoster);
    if (event.kind === 'commit') {
      if (result.kind !== 'newState' || packed(result.aad) !== packed(commitAad(groupId, event.id, event.epoch, nextRoster))) {
        throw new Error('MLS commit was not authorized by the roster');
      }
      return { state: stored(result.newState), roster: nextRoster };
    }
    if (result.kind !== 'applicationMessage') throw new Error('Expected MLS application data');
    const [id, author, body] = JSON.parse(strings.decode(result.message));
    if (id !== event.id || author !== event.author || typeof body !== 'string' || body.length > 2000) throw new Error('MLS envelope mismatch');
    return { state: stored(result.newState), roster: nextRoster, line: { id, author, text: body } as MlsLine };
  } finally { result.consumed.forEach((secret) => secret.fill(0)); }
}
