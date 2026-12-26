import { arrayUnion, collection, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, writeBatch, where, type DocumentSnapshot, type Firestore } from 'firebase/firestore';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useOnlineStatus } from './useOnlineStatus';

const idPattern = /^[a-f0-9-]{36}$/;
const visibleLimit = 16;
const rememberedLimit = 512;
const acknowledged = new Set<string>();
// Cover a complete 200-row timeline plus its reply context and a second room.
// Only hashes of confirmed receipts are persisted, never a reader list or text.
const storedLimit = 512;
function storedIds(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id)).slice(-storedLimit) : [];
  } catch { return []; }
}

async function recordRead(key: string, id: string, write: () => Promise<void>) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  const stamp = Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
  const commit = async () => {
    if (storedIds(key).includes(stamp)) return;
    await write();
    try {
      localStorage.setItem(key, JSON.stringify([...new Set([...storedIds(key), stamp])].slice(-storedLimit)));
    } catch { /* In-memory deduplication remains available. */ }
  };
  // Each message has its own lock so an interrupted write cannot block other receipts.
  if (navigator.locks) await navigator.locks.request(key + ':' + stamp, commit);
  else await commit();
}

// Only coalesce receipts already visible together. An invalid source must not
// prevent valid neighbours from being marked read.
function receiptWriter(database: Firestore) {
  type Entry = { allowed: () => boolean; ref: ReturnType<typeof doc>; data: Record<string, unknown>; resolve: () => void; reject: (reason: unknown) => void };
  let queue: Entry[] = [];
  const single = (e: Entry) => setDoc(e.ref, e.data, { merge: true }).then(e.resolve, e.reject);
  const flush = () => {
    const items = queue.filter(e => {
      if (e.allowed()) return true;
      e.reject(new DOMException('Receipt is no longer visible', 'AbortError'));
      return false;
    });
    queue = [];
    for (let i = 0; i < items.length; i += 4) {
      const group = items.slice(i, i + 4);
      if (group.length === 1) { void single(group[0]); continue; }
      const batch = writeBatch(database);
      for (const e of group) batch.set(e.ref, e.data, { merge: true });
      void batch.commit().then(() => group.forEach(e => e.resolve()), error => {
        if (error.code === 'permission-denied') group.forEach(e => e.allowed() ? single(e) : e.reject(new DOMException('Hidden', 'AbortError')));
        else group.forEach(e => e.reject(error));
      });
    }
  };
  return (ref: Entry['ref'], data: Entry['data'], allowed: Entry['allowed']) => new Promise<void>((resolve, reject) => {
    if (!queue.length) window.setTimeout(flush, 16);
    queue.push({ allowed, ref, data, resolve, reject });
  });
}

type Row = { id: string; author: string; delivery?: string; confirmedAt?: number };

export function useReadReceipts(database: Firestore | undefined, path: string, uid: string, members?: string[]) {
  const roster = members ? JSON.stringify(members.filter(id => id !== uid).sort()) : undefined;
  const online = useOnlineStatus();
  const scope = useMemo(() => {
    if (!database) return;
    return {
      database, write: receiptWriter(database), identity: JSON.stringify([database.app.options.projectId, uid, path]),
      storageKey: 'covo-read-receipts:' + JSON.stringify([database.app.options.projectId, uid]),
      active: true,
      peers: roster ? JSON.parse(roster) as string[] : undefined,
      completed: new Set<string>(),
      stopFeed: undefined as (()=>void)|undefined,
      feedUnavailable: false, expireFeed: undefined as number|undefined,
      pending: new Set<string>(),
      subscriptions: new Map<string, () => void>(), retryAfter: new Map<string, number>(),
    };
  }, [database, path, uid, roster]);
  const [received, setReceived] = useState<{ scope?: typeof scope; entries: Record<string, string[]> }>({ entries: {} });
  useEffect(() => {
    if (!scope) return;
    scope.active = true;
    const stop = () => {
      for (const off of scope.subscriptions.values()) off();
      scope.subscriptions.clear();
      scope.pending.clear();
      scope.stopFeed?.();
      scope.stopFeed = undefined;
      window.clearTimeout(scope.expireFeed);
    };
    const visibility = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('offline', stop);
    return () => {
      scope.active = false;
      stop();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', stop);
    };
  }, [scope]);

  const observe = useCallback((visible: Row[]) => {
    if (!scope || !online || !navigator.onLine || document.hidden || !document.hasFocus()) return;
    const rows = visible.filter(row => !row.delivery && idPattern.test(row.id)).slice(-visibleLimit);
    const own = new Set(rows.filter(row => row.author === uid).map(row => row.id));
    for (const [id, off] of scope.subscriptions) {
      if (!own.has(id)) { off(); scope.subscriptions.delete(id); scope.pending.delete(id); }
    }
    if (!own.size && scope.stopFeed) {
      scope.stopFeed();
      scope.stopFeed = undefined;
      window.clearTimeout(scope.expireFeed);
    }
    function apply(snapshot: DocumentSnapshot) {
      if (!scope?.active || snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
      const id=snapshot.id;
      if (!scope.subscriptions.has(id)) return;
      const list:unknown=snapshot.data()?.readers;
      const readers = Array.isArray(list) ? [...new Set(list.filter((value): value is string => typeof value === 'string' && value !== uid))] : [];
      const complete = scope.peers ? scope.peers.length > 0 && scope.peers.every(peer => readers.includes(peer))
        : path.startsWith('dmThreads/') && readers.length > 0;
      if (complete) {
        scope.completed.add(id);
        if (scope.completed.size > rememberedLimit) scope.completed.delete(scope.completed.values().next().value!);
        scope.subscriptions.get(id)?.();
        scope.subscriptions.delete(id);
        scope.pending.delete(id);
      }
      setReceived(prior => {
        const entries = prior.scope === scope ? prior.entries : {};
        const before = entries[id] ?? [];
        if (before.length === readers.length && before.every((reader, i) => reader === readers[i])) return prior;
        return { scope, entries: { ...entries, [id]: readers } };
      });
    }
    for (const { id, author, confirmedAt } of rows) {
      const ref = doc(scope.database, path, id);
      const now = performance.now();
      if ((scope.retryAfter.get(id) ?? 0) > now) continue;
      if (author === uid) {
        if (scope.subscriptions.has(id) || scope.completed.has(id)) continue;
        const listen = () => onSnapshot(ref, { includeMetadataChanges: true }, apply, () => {
          scope.subscriptions.delete(id);
          scope.retryAfter.set(id, Infinity);
          setReceived(prior => prior.scope === scope && prior.entries[id]?.length
            ? { scope, entries: { ...prior.entries, [id]: [] } } : prior);
        });
        // Reuse one author-only stream during a conversation. An older writer,
        // a displaced update, or a partial list still needs the exact document.
        // A single-device DM can be acknowledged before its server cursor
        // arrives. A zero timestamp, on the other hand, is an archived row.
        const age = confirmedAt === undefined && path.startsWith('dmThreads/')
          ? 0 : Date.now() - (confirmedAt ?? 0);
        if (!scope.feedUnavailable && age >= -5000 && age < 5000 && (!scope.peers || scope.peers.length === 1)) {
          scope.pending.add(id);
          if (!scope.stopFeed) {
            const latest=query(collection(scope.database,path),where('author','==',uid),orderBy('markedAt','desc'),limit(1));
            scope.stopFeed=onSnapshot(latest,{includeMetadataChanges:true},snap=>{
              const row=snap.docs[0];
              if (row && scope.pending.has(row.id)) apply(row);
            }, error => {
              if (error.code === 'permission-denied') {
                scope.completed.clear();
                setReceived(prior => prior.scope === scope ? { entries: {} } : prior);
              }
              scope.stopFeed=undefined;
              scope.feedUnavailable=true;
              scope.pending.clear();
            });
          }
          window.clearTimeout(scope.expireFeed);
          scope.expireFeed=window.setTimeout(()=>{
            scope.stopFeed?.();
            scope.stopFeed=undefined;
          }, 4 * 60_000); // Short pauses in an active conversation should not reopen the feed.
          const timer=window.setTimeout(()=>{
            scope.pending.delete(id);
            if (scope.active && !document.hidden && navigator.onLine) scope.subscriptions.set(id,listen());
            else scope.subscriptions.delete(id);
          },1500);
          scope.subscriptions.set(id,()=>window.clearTimeout(timer));
        } else if (age >= -5000 && age < 400) {
          const timer = window.setTimeout(() => {
            if (scope.active && !document.hidden && navigator.onLine) scope.subscriptions.set(id, listen());
            else scope.subscriptions.delete(id);
          }, 400);
          scope.subscriptions.set(id, () => window.clearTimeout(timer));
        } else scope.subscriptions.set(id, listen());
      } else {
        const key = scope.identity + id;
        if (acknowledged.has(key)) continue;
        acknowledged.add(key);
        if (acknowledged.size > rememberedLimit) acknowledged.delete(acknowledged.values().next().value!);
        void recordRead(scope.storageKey, path + '/' + id, async () => {
          if (!scope.active || !navigator.onLine || document.hidden || !document.hasFocus()) {
            throw new DOMException('Receipt is no longer visible', 'AbortError');
          }
          const metadata = !scope.peers || (scope.peers.length===1 && scope.peers.includes(author))
            ? {author, markedAt:serverTimestamp()} : {};
          await scope.write(ref, { readers: arrayUnion(uid), ...metadata }, () => scope.active && navigator.onLine && !document.hidden && document.hasFocus());
        }).catch((error: { code?: string }) => {
          acknowledged.delete(key);
          if (error instanceof DOMException && error.name === 'AbortError') return;
          scope.retryAfter.set(id, error.code === 'permission-denied' ? Infinity : performance.now() + 30_000);
        });
      }
    }
  }, [scope, online, path, uid]);

  return { observe, readers: scope && received.scope === scope ? received.entries : undefined };
}
