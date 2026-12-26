import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { securityEndpoint } from './deviceLifecycleClient';
import { attachmentParts, decryptAttachment, encryptAttachment, type DmAttachment } from '../crypto/dmAttachment';
import { attachmentIdPattern, CHAT_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';
import { fetchWithWorkerDiagnostics, recordDiagnostic } from '../security/diagnostics';
import { readChatLock } from '../security/chatLock';

export const attachmentUploadEnabled = import.meta.env.VITE_COVO_DM_ATTACHMENTS === '1';

export class AttachmentUnavailable extends Error {
  constructor(readonly status: number) { super('Attachment request failed'); }
}

export function dmAttachmentClient(user: User, device: User | undefined, thread: string) {
  return attachmentClient(user, device, thread, 'attachments/' + encodeURIComponent(thread));
}

export function groupAttachmentClient(user: User, device: User | undefined, server: string, channel: string) {
  return attachmentClient(user, device, 'mls/' + server + '/' + channel,
    'group-attachments/' + encodeURIComponent(server) + '/' + encodeURIComponent(channel));
}

function attachmentClient(user: User, device: User | undefined, context: string, route: string) {
  const partialUploads = new WeakMap<File, DmAttachment>();
  async function request(method: 'GET' | 'POST' | 'DELETE', path: string, bytes: number, body: ArrayBuffer | undefined, signal: AbortSignal) {
    if (auth.currentUser !== user || (device && device.uid !== user.uid) || readChatLock(user.uid)) throw new Error('Session changed');
    const token = await (device ?? user).getIdToken();
    if (auth.currentUser !== user || readChatLock(user.uid)) throw new Error('Session changed');
    const timeout = AbortSignal.timeout(Math.max(25_000, Math.ceil(bytes / (160 * 1024)) * 1000 + 15_000));
    const response = await fetchWithWorkerDiagnostics(securityEndpoint(route + path), {
      method, body, credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([signal, timeout]),
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/octet-stream' }) },
    });
    if (!response.ok) throw new AttachmentUnavailable(response.status);
    return response;
  }

  async function uploadPart(file: File, signal: AbortSignal): Promise<DmAttachment> {
      const { ciphertext, metadata } = await encryptAttachment(context, file).catch((error) => {
        recordDiagnostic('crypto', 'encrypt-failed');
        throw error;
      });
      const response = await request('POST', '', ciphertext.byteLength, ciphertext, signal);
      const { id, expiresAt, erasable } = await response.json();
      if (typeof id !== 'string' || !attachmentIdPattern.test(id)) throw new Error('Invalid attachment ID');
      return { ...metadata, id, ...(erasable === true && { erasable }), ...(Number.isSafeInteger(expiresAt) && { expiresAt }) };
  }

  async function downloadPart(attachment: DmAttachment, signal: AbortSignal) {
      const response = await request('GET', '/' + attachment.id, attachment.bytes, undefined, signal);
      return decryptAttachment(context, attachment, await response.arrayBuffer()).catch((error) => {
        recordDiagnostic('crypto', 'decrypt-failed');
        throw error;
      });
  }

  return {
    async uploadFile(file: File, signal: AbortSignal): Promise<DmAttachment> {
      if (!file.size || file.size > CHAT_ATTACHMENT_MAX_BYTES) throw new Error('Attachment size limit');
      if (file.size <= DM_ATTACHMENT_MAX_BYTES) return uploadPart(file, signal);
      let first = partialUploads.get(file);
      if (!first?.expiresAt || first.expiresAt <= Date.now()) {
        first = await uploadPart(new File([file.slice(0, DM_ATTACHMENT_MAX_BYTES)], file.name), signal);
        partialUploads.set(file, first);
      }
      signal.throwIfAborted();
      const tail = await uploadPart(new File([file.slice(DM_ATTACHMENT_MAX_BYTES)], file.name), signal);
      partialUploads.delete(file);
      const expiresAt = Math.min(first.expiresAt ?? Infinity, tail.expiresAt ?? Infinity);
      return { ...first, bytes: file.size, erasable: first.erasable && tail.erasable,
        ...(Number.isFinite(expiresAt) && { expiresAt }),
        continuation: { id: tail.id, key: tail.key, iv: tail.iv } };
    },
    async remove(attachment: DmAttachment, signal: AbortSignal) {
      if (!attachment.erasable) return;
      for (const part of attachmentParts(attachment)) await request('DELETE', '/' + part.id, 0, undefined, signal);
      if (attachment.compatibilityNotice?.erasable) {
        await request('DELETE', '/' + attachment.compatibilityNotice.id, 0, undefined, signal);
      }
    },
    async download(attachment: DmAttachment, signal: AbortSignal) {
      const parts = attachmentParts(attachment);
      const first = await downloadPart(parts[0], signal);
      if (parts.length === 1) return first;
      signal.throwIfAborted();
      const tail = await downloadPart(parts[1], signal);
      const joined = new Uint8Array(attachment.bytes);
      joined.set(new Uint8Array(first));
      joined.set(new Uint8Array(tail), first.byteLength);
      return joined.buffer;
    },
  };
}
