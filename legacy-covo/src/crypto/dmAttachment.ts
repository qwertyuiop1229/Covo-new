import { decode, encode } from './deviceKeys';
import { ATTACHMENT_TAG_BYTES, CHAT_ATTACHMENT_BATCH, CHAT_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_MAX_BYTES, attachmentIdPattern } from '../security/attachmentLimits';

const marker = 'COVO-FILE/1\n';
const batchMarker = 'COVO-FILES/1\n';
const text = new TextEncoder();

export interface DmAttachment {
  id: string;
  name: string;
  bytes: number;
  key: string;
  iv: string;
  expiresAt?: number;
  erasable?: boolean;
  continuation?: Pick<DmAttachment, 'id' | 'key' | 'iv'>;
  compatibilityNotice?: DmAttachment;
}

export function attachmentParts(file: DmAttachment): DmAttachment[] {
  if (!file.continuation) return [file];
  return [
    { ...file, bytes: DM_ATTACHMENT_MAX_BYTES, continuation: undefined },
    { ...file, ...file.continuation, bytes: file.bytes - DM_ATTACHMENT_MAX_BYTES, continuation: undefined },
  ];
}

function albumRows(files: DmAttachment[]) {
  return files.map(({id, name, bytes, key, iv, expiresAt, erasable, continuation}) =>
    [id, name, bytes, key, iv, expiresAt ?? null, erasable === true, ...(continuation ? [continuation.id, continuation.key, continuation.iv] : [])]);
}

export function serializeAttachments(files: DmAttachment[], notice?: DmAttachment) {
  if (files.length === 1 && !files[0].continuation) return serializeAttachment(files[0]);
  const first = files.findIndex(file => !file.continuation);
  const cover = files[first] ?? notice;
  if (!cover) throw new Error('Legacy attachment notice is required');
  const suffix = /\.[^.]{1,10}$/.exec(cover.name)?.[0] ?? '';
  const label = ` (+${files.length - 1}件・要更新)`;
  const name = first >= 0 ? cover.name.slice(0, Math.min(cover.name.length - suffix.length, 140 - suffix.length - label.length)) + label + suffix : cover.name;
  return marker + JSON.stringify({ ...cover, name, ...(first >= 0 && { albumName: cover.name }),
    first, album: albumRows(files.filter((_, index) => index !== first)) });
}

export function parseAttachments(message: string): DmAttachment[] {
  try {
    const cover = parseAttachment(message);
    if (!cover && !message.startsWith(batchMarker)) return [];
    const parsed = JSON.parse(message.slice(cover ? marker.length : batchMarker.length));
    if (cover && !Object.hasOwn(parsed, 'album')) return [cover];
    const lists: unknown = cover ? parsed.album : parsed;
    if (!Array.isArray(lists) || !lists.length || lists.length > CHAT_ATTACHMENT_BATCH) return [];
    const result: DmAttachment[] = [];
    const seen = new Set<string>(cover ? [cover.id] : []);
    const position = cover ? parsed.first : -1;
    if (!Number.isInteger(position) || position < -1 || position > lists.length
      || (cover && position !== -1 && lists.length >= CHAT_ATTACHMENT_BATCH)) return [];
    for (const row of lists) {
      if (!Array.isArray(row) || (row.length !== 7 && row.length !== 10)) return [];
      const [id, name, bytes, key, iv, expiresAt, erasable, tailId, tailKey, tailIv] = row;
      if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > CHAT_ATTACHMENT_MAX_BYTES
        || typeof erasable !== 'boolean' || (row.length === 10) !== (bytes > DM_ATTACHMENT_MAX_BYTES)) return [];
      const first = parseAttachment(serializeAttachment({ id, name, bytes: Math.min(bytes, DM_ATTACHMENT_MAX_BYTES), key, iv, expiresAt, erasable }));
      const continuation = row.length === 10 ? parseAttachment(serializeAttachment({
        id: tailId, name, bytes: bytes - DM_ATTACHMENT_MAX_BYTES, key: tailKey, iv: tailIv, expiresAt,
      })) : undefined;
      if (!first || (row.length === 10 && !continuation) || seen.has(id) || (continuation && (seen.has(tailId) || tailId === id))) return [];
      seen.add(id);
      if (continuation) seen.add(tailId);
      result.push({ ...first, bytes, ...(continuation && { continuation: { id: tailId, key: tailKey, iv: tailIv } }) });
    }
    if (cover && position === -1) result[0].compatibilityNotice = cover;
    else if (cover) {
      if (typeof parsed.albumName !== 'string' || cleanName(parsed.albumName) !== parsed.albumName) return [];
      result.splice(position, 0, { ...cover, name: parsed.albumName });
    }
    return result;
  } catch { return []; }
}

function cleanName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').trim()
    .replace(/^[. ]+|[. ]+$/g, '').slice(0, 140) || 'file';
}

function additionalData(thread: string) { return text.encode(marker + thread); }

export async function encryptAttachment(thread: string, file: File) {
  if (file.size < 1 || file.size > DM_ATTACHMENT_MAX_BYTES) throw new Error('Attachment size limit');
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(thread) }, key, await file.arrayBuffer());
  const metadata = { name: cleanName(file.name), bytes: file.size, key: encode(await crypto.subtle.exportKey('raw', key)), iv: encode(iv.buffer) };
  return { ciphertext, metadata };
}

export function serializeAttachment(attachment: DmAttachment) {
  return marker + JSON.stringify(attachment);
}

export function parseAttachment(message: string): DmAttachment | undefined {
  if (!message.startsWith(marker)) return;
  try {
    const value: unknown = JSON.parse(message.slice(marker.length));
    if (typeof value !== 'object' || value === null) return;
    const { id, name, bytes, key, iv, expiresAt, erasable } = value as Partial<DmAttachment>;
    if (typeof id !== 'string' || !attachmentIdPattern.test(id)
      || typeof name !== 'string' || name !== cleanName(name)
      || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > DM_ATTACHMENT_MAX_BYTES
      || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)
      || typeof iv !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(iv)) return;
    return { id, name, bytes, key, iv, ...(erasable === true && { erasable }),
      ...(typeof expiresAt === 'number' && Number.isSafeInteger(expiresAt) && expiresAt > 0 && { expiresAt }) };
  } catch { return undefined; }
}

export async function decryptAttachment(thread: string, attachment: DmAttachment, ciphertext: ArrayBuffer) {
  if (ciphertext.byteLength !== attachment.bytes + ATTACHMENT_TAG_BYTES) throw new Error('Unexpected attachment size');
  const key = await crypto.subtle.importKey('raw', decode(attachment.key), { name: 'AES-GCM' }, false, ['decrypt']);
  return crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: decode(attachment.iv), additionalData: additionalData(thread) }, key, ciphertext,
  );
}
