import { useLayoutEffect, useMemo, useRef } from 'react';
import type { DmAttachment } from '../crypto/dmAttachment';

const MiB = 1024 * 1024;
const capacity = 48 * MiB;
export const automaticImageLimit = 2 * MiB;
type Entry = { room: string; data: ArrayBuffer; expires: number };

function createPreviewStorage() {
  const entries = new Map<string, Entry>();
  let used = 0;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const key = (room: string, attachment: DmAttachment) =>
    JSON.stringify([room, attachment.id, attachment.key, attachment.iv, attachment.bytes, attachment.continuation]);
  function drop(id: string) {
    const entry = entries.get(id);
    if (entry) used -= entry.data.byteLength;
    entries.delete(id);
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
    get(room: string, attachment: DmAttachment) {
      const id = key(room, attachment);
      const entry = entries.get(id);
      if (!entry) return;
      drop(id);
      if (entry.expires <= Date.now()) return;
      entries.set(id, entry);
      used += entry.data.byteLength;
      return entry.data;
    },
    put(room: string, attachment: DmAttachment, data: ArrayBuffer) {
      const expires = Math.min(attachment.expiresAt ?? Infinity, Date.now() + 3 * 60_000);
      if (expires <= Date.now() || data.byteLength > capacity) return;
      const id = key(room, attachment);
      drop(id);
      while (entries.size && (entries.size >= 12 || used + data.byteLength > capacity)) drop(entries.keys().next().value!);
      entries.set(id, { room, data, expires });
      used += data.byteLength;
      scheduleExpiry();
    },
    evict(room: string, attachment: DmAttachment) { drop(key(room, attachment)); },
    clear(room?: string) {
      if (room !== undefined) {
        for (const [id, entry] of entries) if (entry.room === room) drop(id);
        scheduleExpiry();
      } else { entries.clear(); used = 0; clearTimeout(expiryTimer); }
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
  let automaticBytes = 0;
  let automaticCount = 0;
  let automaticActive = 0;
  const waiting = new Set<() => void>();
  function release() {
    automaticActive--;
    waiting.values().next().value?.();
  }
  return {
    get: (file: DmAttachment) => storage.get(room, file),
    put: (file: DmAttachment, data: ArrayBuffer) => storage.put(room, file, data),
    evict: (file: DmAttachment) => storage.evict(room, file),
    clearRoom: () => storage.clear(room),
    resetAutomaticBudget() { automaticCount = 0; automaticBytes = 0; },
    async startAutomatic(bytes: number, signal: AbortSignal) {
      if (bytes > automaticImageLimit || automaticCount >= 8 || automaticBytes + bytes > 8 * MiB || signal.aborted) return;
      return new Promise<(() => void) | undefined>(resolve => {
        const finish = (permit?: () => void) => {
          waiting.delete(start);
          signal.removeEventListener('abort', cancel);
          resolve(permit);
        };
        const cancel = () => finish();
        function start() {
          if (signal.aborted || automaticCount >= 8 || automaticBytes + bytes > 8 * MiB) {
            finish();
            waiting.values().next().value?.();
            return;
          }
          automaticCount++;
          automaticBytes += bytes;
          automaticActive++;
          finish(release);
        }
        if (automaticActive < 2) start();
        else {
          waiting.add(start);
          signal.addEventListener('abort', cancel, { once: true });
        }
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
      cache.resetAutomaticBudget();
      clearAttachmentPreviews(owner);
    };
    const clearWhenHidden = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', clearWhenHidden);
    window.addEventListener('pagehide', clear);
    return () => {
      document.removeEventListener('visibilitychange', clearWhenHidden);
      window.removeEventListener('pagehide', clear);
    };
  }, [cache, owner, permitted]);
  return permitted ? cache : undefined;
}
