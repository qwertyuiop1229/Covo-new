import {
  ATTACHMENT_TAG_BYTES, DM_ATTACHMENT_MAX_BYTES, DM_ATTACHMENT_TTL_SECONDS, attachmentIdPattern,
} from '../../../src/security/attachmentLimits';
import { usesLegacyDmSession } from '../../../src/crypto/deviceLifecycle';
import { ServiceOperationError } from './serviceOperations';
import { AccountAccessError } from './accountAccess';
import type { SecurityStore } from './store';
import { createMlsGroupService, GroupAccessError } from './mlsGroups';

export interface AttachmentPutOptions {
  expiration: number;
  metadata: { v: 1; bytes: number; storedAt: number; ownerUid?: string };
}

export interface AttachmentStorage {
  put(key: string, value: ArrayBuffer | ReadableStream<Uint8Array>, options: AttachmentPutOptions): Promise<void>;
  get(key: string, type: 'stream'): Promise<ReadableStream<Uint8Array> | null>;
  getWithMetadata?(key: string, type: 'stream'): Promise<{ value: ReadableStream<Uint8Array> | null; metadata: unknown }>;
  list?(options: { limit: number; cursor?: string; prefix?:string }): Promise<{
    keys: { name: string; expiration?: number; metadata?: unknown }[];
    list_complete: boolean;
    cursor?: string;
  }>;
  delete?(key: string): Promise<void>;
}

const maxCiphertext = DM_ATTACHMENT_MAX_BYTES + ATTACHMENT_TAG_BYTES;
const WorkerFixedLengthStream = (globalThis as typeof globalThis & {
  FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array>;
}).FixedLengthStream;

async function readCiphertext(body: ReadableStream<Uint8Array>, expected: number): Promise<ArrayBuffer | undefined> {
  const reader = body.getReader();
  const buffer = new Uint8Array(expected);
  let length = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      if (length + part.value.byteLength > expected) {
        void reader.cancel().catch(() => undefined);
        return;
      }
      buffer.set(part.value, length);
      length += part.value.byteLength;
    }
    return length === expected ? buffer.buffer : undefined;
  } finally {
    reader.releaseLock();
  }
}

export async function storeAttachmentStream(storage: AttachmentStorage, path: string, input: ReadableStream<Uint8Array>,
  sizeChecked: TransformStream<Uint8Array, Uint8Array>, options: AttachmentPutOptions) {
  const stop = new AbortController();
  const abort = (error: unknown) => { stop.abort(); throw error; };
  const transfer = input.pipeTo(sizeChecked.writable, { signal: stop.signal }).catch(abort);
  const write = Promise.resolve().then(() => storage.put(path, sizeChecked.readable, options)).catch(abort);
  const [sent, stored] = await Promise.allSettled([transfer, write]);
  if (sent.status === 'fulfilled' && stored.status === 'fulfilled') return true;
  // The upload has not returned an ID. If KV confirmed an incomplete upload,
  // this fresh path was never sent in a message and can be removed on failure.
  if (stored.status === 'fulfilled' && storage.delete) await storage.delete(path).catch(() => undefined);
  return false;
}

export function createAttachmentHandler(db: SecurityStore, storage?: AttachmentStorage) {
  return async (request: Request, headers: Headers, uid: string, device: unknown, thread: string, id?: string, revision?:unknown,
    group?: { server: string; channel: string }) => {
    const status = (code: number) => new Response(null, { status: code, headers });
    if (!storage) return status(503);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return status(403);
    const upload = request.method === 'POST';
    if (upload === Boolean(id) || (id && !attachmentIdPattern.test(id))) return status(404);
    const mime = 'application/octet-stream';
    if (upload && request.headers.get('Content-Type') !== mime) return status(415);
    const expected = Number(request.headers.get('Content-Length'));
    if (upload && (!request.body || !Number.isSafeInteger(expected) || expected <= ATTACHMENT_TAG_BYTES)) return status(400);
    if (upload && expected > maxCiphertext) return status(413);
    try {
      const pathPrefix = group ? 'mls/' + group.server + '/' + group.channel : thread;
      if (group) {
        if (typeof device !== 'string') return status(403);
        await createMlsGroupService(db).authorizeAttachment({ uid, device, multi: true }, group.server, group.channel, upload);
      } else if (!await db.transaction(async (txn) => {
        const [threadDoc, lifecycle] = await Promise.all([
          txn.read('dmThreads/' + thread), txn.read('deviceLifecycle/' + uid),
        ]);
        const pair: unknown = threadDoc?.participantIds;
        if (threadDoc?.deleting===true || !Array.isArray(pair) || pair.length !== 2 || !pair.includes(uid)) return false;
        if(revision!==undefined){
          if(!threadDoc?.linkedDelivery || typeof device!=='string' || !Number.isSafeInteger(revision)
            || lifecycle?.revision!==revision || !lifecycle?.deliveryDevices?.includes(device)
            || lifecycle.devices?.[device]?.revoked!==false) return false;
        }else if (lifecycle && !usesLegacyDmSession(lifecycle) && (typeof device !== 'string' || lifecycle.activeDeviceId !== device
          || lifecycle.devices?.[device]?.revoked !== false)) return false;
        if (!upload) return true;
        const peer = pair.find((part: unknown) => part !== uid);
        if (typeof peer !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(peer)) return false;
        const blocks = await Promise.all([
          txn.read('users_private/' + uid + '/blocked/' + peer),
          txn.read('users_private/' + peer + '/blocked/' + uid),
        ]);
        return !blocks.some(Boolean);
      })) return status(403);
      if (upload) {
        const key = crypto.randomUUID();
        const path = pathPrefix + '/' + key;
        const ciphertext = WorkerFixedLengthStream ? undefined : await readCiphertext(request.body!, expected);
        if (!WorkerFixedLengthStream && !ciphertext) return status(400);
        const accepted = Math.floor(Date.now() / 1000);
        const options: AttachmentPutOptions = {
          expiration: accepted + DM_ATTACHMENT_TTL_SECONDS,
          metadata: { v: 1, bytes: expected, storedAt: accepted * 1000, ownerUid: uid },
        };
        if (WorkerFixedLengthStream) {
          const sizeChecked = new WorkerFixedLengthStream(expected);
          if (!await storeAttachmentStream(storage, path, request.body!, sizeChecked, options)) return status(503);
        } else {
          await storage.put(path, ciphertext!, options);
        }
        if(storage.delete){
          // A deletion can start while the body is streaming into storage.
          let roomAvailable=false;
          try{
            roomAvailable=await db.transaction(async tx=>{
              const room = await tx.read(group ? 'servers/' + group.server : 'dmThreads/' + thread);
              return !!room && room.deleting !== true && (!group || room.suspended !== true);
            });
          }finally{
            if(!roomAvailable)await storage.delete(path);
          }
          if(!roomAvailable)return status(403);
        }
        const expiresAt = options.expiration * 1000;
        return Response.json({ id: key, expiresAt, erasable: !!storage.getWithMetadata && !!storage.delete }, { status: 201, headers });
      }
      const path = pathPrefix + '/' + id;
      if (request.method === 'DELETE') {
        if (!storage.getWithMetadata || !storage.delete) return status(503);
        const { value, metadata } = await storage.getWithMetadata(path, 'stream');
        if (!value) return status(204);
        void value.cancel().catch(() => undefined);
        if ((metadata as AttachmentPutOptions['metadata'] | null)?.ownerUid !== uid) return status(403);
        await storage.delete(path);
        return status(204);
      }
      const bytes = await storage.get(path, 'stream');
      if (!bytes) return status(404);
      headers.set('Content-Type', mime);
      headers.set('Content-Disposition', 'attachment');
      return new Response(bytes, { headers });
    } catch (error) {
      return error instanceof AccountAccessError || error instanceof ServiceOperationError || error instanceof GroupAccessError
        ? status(error.status) : status(503);
    }
  };
}
