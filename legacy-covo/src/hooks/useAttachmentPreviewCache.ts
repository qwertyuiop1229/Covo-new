import { useLayoutEffect, useMemo, useRef } from 'react';
import type { DmAttachment } from '../crypto/dmAttachment';

import { CHAT_ATTACHMENT_MAX_BYTES } from '../security/attachmentLimits';
import { attachmentPreviewType } from '../utils/attachmentPreview';

const MiB = 1024 * 1024;
const capacity = 48 * MiB;
const maxEntries = 64;
const maxUnseen = 8;
type Entry = { speculative?: boolean; room: string; data: ArrayBuffer; expires: number };

function createPreviewStorage() {
  const entries = new Map<string, Entry>();
  // Keep only opaque identifiers after eviction, never bytes or key material.
  // A repeat visit should only refetch an expired image when actually visible.
  const recent = new Map<string,string>();
  const recentKey = (room: string, file: DmAttachment) => JSON.stringify([room,file.id]);
  let used = 0;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const key = (room: string, attachment: DmAttachment) =>
    JSON.stringify([room, attachment.id, attachment.key, attachment.iv, attachment.bytes, attachment.continuation]);
  function drop(id: string) {
    const entry = entries.get(id);
    if (entry) used -= entry.data.byteLength;
    entries.delete(id);
  }
  function hasSpareCapacity(bytes: number) {
    if (entries.size >= maxEntries || used + bytes > capacity) return false;
    let unseen = 0;
    for (const entry of entries.values()) {
      if (entry.speculative && ++unseen >= maxUnseen) return false;
    }
    return true;
  }
  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    if (!entries.size) return;
    const next = Math.min(...[...entries.values()].map(entry => entry.expires));
    expiryTimer = setTimeout(() => {
      for (const [id, entry] of entries) if (entry.expires <= Date.now()) drop(id);
      scheduleExpiry();
    }, Math.max(0, next - Date.now()));
  }
  return {
    canWarm(room:string,file:DmAttachment){
      if (recent.has(recentKey(room,file))) return false;
      const entry=entries.get(key(room,file));
      if(entry && entry.expires>Date.now())return false;
      // Only fill spare capacity. Cycling speculative entries on each scroll
      // event can fetch the same set repeatedly when fewer than 8 slots remain.
      return hasSpareCapacity(file.bytes);
    },
    get(room: string, attachment: DmAttachment) {
      const id = key(room, attachment);
      const entry = entries.get(id);
      if (!entry) return;
      drop(id);
      if (entry.expires <= Date.now()) return;
      entry.speculative=false;
      entries.set(id, entry);
      used += entry.data.byteLength;
      return entry.data;
    },
    put(room: string, attachment: DmAttachment, data: ArrayBuffer, speculative=false) {
      const expires = Math.min(attachment.expiresAt ?? Infinity, Date.now() + 3 * 60_000);
      if (expires <= Date.now() || data.byteLength > capacity) return;
      const id = key(room, attachment);
      if (speculative && (entries.has(id) || !hasSpareCapacity(data.byteLength))) return;
      drop(id);
      while (entries.size && (entries.size >= maxEntries || used + data.byteLength > capacity)) {
        const unused=[...entries].find(([,v])=>v.speculative);
        drop(unused?.[0] ?? entries.keys().next().value!);
      }
      const seen = recentKey(room,attachment);
      recent.delete(seen);
      recent.set(seen,room);
      if (recent.size > 128) recent.delete(recent.keys().next().value!);
      entries.set(id, { room, data, expires, speculative });
      used += data.byteLength;
      scheduleExpiry();
    },
    evict(room: string, attachment: DmAttachment) { recent.delete(recentKey(room,attachment)); drop(key(room, attachment)); },
    clear(room?: string) {
      if (room !== undefined) {
        for (const [id, ownerRoom] of recent) if (ownerRoom === room) recent.delete(id);
        for (const [id, entry] of entries) if (entry.room === room) drop(id);
        scheduleExpiry();
      } else { recent.clear(); entries.clear(); used = 0; clearTimeout(expiryTimer); }
    },
  };
}

let session: { owner: object; storage: ReturnType<typeof createPreviewStorage> } | undefined;
export function clearAttachmentPreviews(owner?: object) {
  if (owner === undefined || session?.owner === owner) session?.storage.clear();
}
export function clearChatAttachmentPreviews(owner: object, room: string) {
  if (session?.owner === owner) session.storage.clear(room);
}

function createAttachmentPreviewCache(owner: object, room: string) {
  if (session?.owner !== owner) {
    clearAttachmentPreviews();
    session = { owner, storage: createPreviewStorage() };
  }
  const storage = session.storage;
  let generation = 0;
  let automaticBytes = 0;
  let automaticActive = 0;
  const waiting = new Set<() => void>();
  function pump() {
    while (waiting.size && automaticActive < 2) {
      const next = waiting.values().next().value!;
      next();
      if (waiting.has(next)) break;
    }
  }
  return {
    canWarm: (file:DmAttachment)=> !automaticActive && !waiting.size && storage.canWarm(room,file),
    warm: (file:DmAttachment,data:ArrayBuffer)=>storage.put(room,file,data,true),
    get: (file: DmAttachment) => storage.get(room, file),
    put: (file: DmAttachment, data: ArrayBuffer) => storage.put(room, file, data),
    evict: (file: DmAttachment) => storage.evict(room, file),
    clearRoom: () => storage.clear(room),
    invalidateUploads() { generation++; },
    withImagePreview(upload: (file: File, signal: AbortSignal) => Promise<DmAttachment>) {
      const started = generation;
      return async (file: File, signal: AbortSignal) => {
        const meta = await upload(file, signal);
        const allowed = () => started === generation && session?.storage === storage && !document.hidden && !signal.aborted;
        if (file.size <= CHAT_ATTACHMENT_MAX_BYTES && meta.bytes === file.size && attachmentPreviewType(meta.name)?.kind === 'image' && allowed()) {
          // The file is the final encoded image. Preview failure must never retry an upload.
          const bytes = await file.arrayBuffer().catch(() => undefined);
          if (bytes && allowed()) storage.put(room, meta, bytes);
        }
        return meta;
      };
    },
    async startAutomatic(bytes: number, signal: AbortSignal) {
      if (signal.aborted || bytes > CHAT_ATTACHMENT_MAX_BYTES || bytes <= 0) return;
      return new Promise<(() => void) | undefined>(resolve => {
        function cancel() {
          waiting.delete(start);
          resolve(undefined);
          pump();
        }
        function start() {
          // Keep large downloads exclusive. The byte budget returns on completion.
          if (automaticActive && automaticBytes + bytes > 8 * MiB) return;
          waiting.delete(start);
          signal.removeEventListener('abort', cancel);
          automaticActive++;
          automaticBytes += bytes;
          resolve(() => {
            automaticActive--;
            automaticBytes -= bytes;
            pump();
          });
        }
        waiting.add(start);
        signal.addEventListener('abort', cancel, { once: true });
        pump();
      });
    },
  };
}

export type AttachmentPreviewCache = ReturnType<typeof createAttachmentPreviewCache>;

export function useAttachmentPreviewCache(owner: object, room: string, permitted: boolean) {
  const cache = useMemo(() => createAttachmentPreviewCache(owner, room), [owner, room]);
  const lastPermitted = useRef<AttachmentPreviewCache | undefined>(undefined);
  useLayoutEffect(() => {
    if (!permitted && lastPermitted.current === cache) cache.clearRoom();
    lastPermitted.current = permitted ? cache : undefined;
    if (!permitted) return;
    // The next render without permission must discard this room. Unmounting
    // for normal navigation retains it until access is checked on return.
    const clear = () => {
      cache.invalidateUploads();
      clearAttachmentPreviews(owner);
    };
    const clearWhenHidden = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', clearWhenHidden);
    window.addEventListener('pagehide', clear);
    return () => {
      cache.invalidateUploads();
      document.removeEventListener('visibilitychange', clearWhenHidden);
      window.removeEventListener('pagehide', clear);
    };
  }, [cache, owner, permitted]);
  return permitted ? cache : undefined;
}
