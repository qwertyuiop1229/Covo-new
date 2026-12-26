import { decode, encode } from './deviceKeys';
import type { DmAttachment } from './dmAttachment';

const context = new TextEncoder().encode('Covo legacy channel export v1');
export const exportLimit = 16 * 1024 * 1024;
type SourceLine = { id: string; author: string; text: string; confirmedAt?: number; replyTo?: string; files: DmAttachment[] };

export async function exportLegacyChannel(
  source: { server: string; channel: string; uid: string },
  lines: SourceLine[],
  download: (file: DmAttachment, signal: AbortSignal) => Promise<ArrayBuffer>,
  signal: AbortSignal,
  now = Date.now(),
) {
  if (lines.length > 100) throw new Error('history-size');
  let total = 0;
  const posts = [];
  for (const line of lines) {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(line.confirmedAt)) continue;
    const files = [];
    for (const file of line.files) {
      signal.throwIfAborted();
      const expires = file.expiresAt;
      if (!expires || !Number.isSafeInteger(expires)) {
        files.push({ id: file.id, name: file.name, expires: now, status: 'unknown-expiry' });
        continue;
      }
      const record = { id: file.id, name: file.name, expires };
      if (expires <= now) { files.push({ ...record, status: 'expired' }); continue; }
      if (file.bytes > exportLimit - total) throw new Error('history-size');
      let bytes: ArrayBuffer | undefined;
      try { bytes = await download(file, signal); } catch { signal.throwIfAborted(); }
      if (bytes && bytes.byteLength === file.bytes) {
        total += bytes.byteLength;
        files.push({ ...record, status: 'ready', data: encode(bytes) });
      } else files.push({ ...record, status: 'missing' });
    }
    posts.push({ id: line.id, authorId: line.author, createdAt: line.confirmedAt, content: line.text,
      replyToId: line.replyTo, readers: [source.uid], files });
  }
  if (!posts.length) throw new Error('history-empty');
  const key = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ source, posts }));
  try {
    signal.throwIfAborted();
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context },
      await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']), plain);
    signal.throwIfAborted();
    return { file: new Blob([JSON.stringify({ version: 1, iv: encode(iv.buffer), data: encode(encrypted) })],
      { type: 'application/json' }), code: encode(key.buffer) };
  } finally { plain.fill(0); key.fill(0); }
}

export async function openLegacyChannelExport(file: Blob, code: string) {
  if (!/^[\w-]{43}$/.test(code) || file.size > 35 * 1024 * 1024) throw new Error('history-file');
  const pack = JSON.parse(await file.text());
  if (pack.version !== 1 || typeof pack.iv !== 'string' || typeof pack.data !== 'string') throw new Error('history-file');
  const iv = decode(pack.iv);
  if (iv.length !== 12) throw new Error('history-file');
  const key = decode(code);
  try {
    const secret = await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: context }, secret, decode(pack.data));
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)); }
    finally { new Uint8Array(plain).fill(0); }
  } finally { key.fill(0); }
}
