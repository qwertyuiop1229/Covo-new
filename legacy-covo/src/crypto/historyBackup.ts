import { decodeSecureMessageAction, readSecureMessageActions } from '../utils/secureMessageActions';
import { parseAttachments } from './dmAttachment';
import { maxHistoryBytes, packHistory, transferable, unpackHistory, validateHistoryRows } from './historyTransfer';
import type { HistoryLine } from './historyTransfer';
import type { MlsView } from './mlsGroup';

const lifetime = 7 * 86400000;
const header = new Uint8Array([67, 79, 86, 72, 1]);
const prefix = header.length + 32 + 12;
export type BackupKey = (salt: Uint8Array<ArrayBuffer>, context: Uint8Array<ArrayBuffer>) => Promise<CryptoKey>;
export type ChatBackup = { save(): Promise<Uint8Array<ArrayBuffer>>; restore(file: File): Promise<number> };
export type GroupCheckpoint = { seq: number; moderation: number; member: number };
export type DmCheckpoint = { linked:boolean;head:string|null;legacy:string|null };
type Checkpoint = DmCheckpoint | GroupCheckpoint;

export function backupRows(rows: HistoryLine[], now = Date.now(), since = 0) {
  const retained = transferable(rows);
  const visible = readSecureMessageActions(retained, item => item.author).messages.filter(item =>
    Number.isSafeInteger(item.confirmedAt) && item.confirmedAt! >= Math.max(since, now - lifetime)
    && item.confirmedAt! <= now + 60_000 && !parseAttachments(item.text).length);
  const ids = new Set(visible.map(item => item.id));
  return retained.filter(item => {
    const action = decodeSecureMessageAction(item.text);
    return !action || action.type === 'reply' ? ids.has(item.id)
      : action.type === 'retract' || ids.has(action.target);
  });
}

function historyContext(scope: string) {
  return new TextEncoder().encode(JSON.stringify(['Covo history backup v1', scope]));
}

export async function sealHistoryBackup(key: BackupKey, scope: string, checkpoint: Checkpoint,
    rows: HistoryLine[], now = Date.now()) {
  const lines = backupRows(rows, now);
  if (!lines.some(item => {
    const action = decodeSecureMessageAction(item.text);
    return !action || action.type === 'reply';
  })) throw Error('history-empty');
  const plain = await packHistory({ at: now, checkpoint, lines });
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const context = historyContext(scope);
  try {
    if (plain.byteLength + prefix + 16 > maxHistoryBytes) throw Error('history-size');
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, await key(salt, context), plain);
    const result = new Uint8Array(prefix + cipher.byteLength);
    result.set(header);
    result.set(salt, header.length);
    result.set(iv, header.length + salt.length);
    result.set(new Uint8Array(cipher), prefix);
    return result;
  } finally { plain.fill(0); }
}

export async function openHistoryBackup(key: BackupKey, scope: string, file: Blob, now = Date.now()) {
  if (file.size <= prefix + 16 || file.size > maxHistoryBytes) throw Error('history-size');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!header.every((value, index) => value === bytes[index])) throw Error('history-file');
  const context = historyContext(scope);
  const secret = await key(bytes.slice(header.length, header.length + 32), context);
  const plain = await crypto.subtle.decrypt({
    name: 'AES-GCM', iv: bytes.slice(header.length + 32, prefix), additionalData: context,
  }, secret, bytes.subarray(prefix)).catch(() => { throw Error('history-file'); });
  try {
    const decoded = await unpackHistory(plain);
    try {
      const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
      if (!Number.isSafeInteger(value?.at) || value.at > now + 60_000) throw Error('history-file');
      if (value.at <= now - lifetime) throw Error('history-expired');
      return { checkpoint: value.checkpoint as unknown, lines: backupRows(validateHistoryRows(value.lines), now) };
    } finally { new Uint8Array(decoded).fill(0); }
  } finally { new Uint8Array(plain).fill(0); }
}

export function canRestoreDmBackup(saved: unknown, current: DmCheckpoint) {
  if (!saved || typeof saved !== 'object') return false;
  const checkpoint = saved as Partial<DmCheckpoint>;
  if (checkpoint.linked === current.linked) return checkpoint.head === current.head && checkpoint.legacy === current.legacy;
  // Once linked delivery starts, the legacy stream becomes read-only.
  return checkpoint.linked === false && checkpoint.legacy === null && current.linked
    && current.head === null && checkpoint.head === current.legacy;
}

export function canRestoreGroupBackup(saved: unknown, view: MlsView, uid: string, device: string): boolean {
  if (!saved || typeof saved !== 'object' || !view.room) return false;
  const checkpoint = saved as GroupCheckpoint;
  const room = view.room;
  const current = room.roster.find(entry => entry.uid === uid && entry.device === device);
  if (room.closed || room.bans.includes(uid) || room.joins.length || room.removals.length || !current
    || !Number.isSafeInteger(checkpoint.member) || checkpoint.member <= 0 || current.membershipStarted !== checkpoint.member
    || !Number.isSafeInteger(checkpoint.seq) || checkpoint.seq < 0 || checkpoint.seq > room.seq
    || checkpoint.moderation !== (room.moderationSeq ?? 0)) return false;
  // A device may have joined after the snapshot. Every intervening event must
  // be visible, preserve the account's membership, and carry no application data.
  return view.events.length === room.seq - checkpoint.seq && view.events.every((event, index) =>
    event.seq === checkpoint.seq + index + 1 && event.kind === 'commit'
    && event.roster?.some(entry => entry.uid === uid && entry.membershipStarted === checkpoint.member));
}
