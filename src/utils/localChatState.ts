import { openDB } from 'idb';
import { openBrowserSecret, sealBrowserSecret, type SealedBrowserSecret } from '../crypto/browserSecret';

export type ChatLocation = { kind: 'dm'; thread: string } | { kind: 'server'; server: string; channel: string };
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,260}$/.test(value);
const locationKey = (namespace: string, uid: string) => JSON.stringify(['covo-chat-location', namespace, uid]);

export function readChatLocation(namespace: string, uid: string): ChatLocation | undefined {
  try {
    const item = JSON.parse(localStorage.getItem(locationKey(namespace, uid)) ?? 'null');
    if (item?.kind === 'dm' && validId(item.thread)) return { kind: 'dm', thread: item.thread };
    if (item?.kind === 'server' && validId(item.server) && validId(item.channel)) {
      return { kind: 'server', server: item.server, channel: item.channel };
    }
  } catch { /* Storage can be disabled by the browser. */ }
}

export function saveChatLocation(namespace: string, uid: string, location?: ChatLocation) {
  try {
    if (location) localStorage.setItem(locationKey(namespace, uid), JSON.stringify(location));
    else localStorage.removeItem(locationKey(namespace, uid));
  } catch { /* Navigation still works without browser storage. */ }
}

export const nextChatDraftNamespace = 'next-web-v1';
const draftChange = 'covo-chat-draft-changed';
const draftChannel = 'covo-chat-drafts';
const accountDraftKeys = (uid: string) => {
  const prefix = JSON.stringify([uid]).slice(0, -1) + ',';
  return IDBKeyRange.bound(prefix, prefix + '\uffff');
};

function openDraftChannel() {
  try { return typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(draftChannel); }
  catch { return undefined; }
}

function notifyDraftChange(namespace: string, uid: string) {
  const detail = JSON.stringify([namespace, uid]);
  window.dispatchEvent(new CustomEvent(draftChange, { detail }));
  const channel = openDraftChannel();
  if (channel) { channel.postMessage(detail); channel.close(); }
}

export function observeChatDrafts(namespace: string, uid: string, refresh: () => void) {
  const key = JSON.stringify([namespace, uid]);
  const local = (event: Event) => { if ((event as CustomEvent).detail === key) refresh(); };
  const channel = openDraftChannel();
  if (channel) channel.onmessage = event => { if (event.data === key) refresh(); };
  window.addEventListener(draftChange, local);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('focus', refresh);
  return () => {
    channel?.close();
    window.removeEventListener(draftChange, local);
    window.removeEventListener('pageshow', refresh);
    window.removeEventListener('focus', refresh);
  };
}

export async function listChatDraftRooms(namespace: string, uid: string) {
  const db = await draftDatabase(namespace);
  try {
    const keys = await db.getAllKeys('drafts', accountDraftKeys(uid));
    return new Set(keys.map(key => JSON.parse(String(key))[1] as string));
  } finally { db.close(); }
}

const draftDatabase = (namespace: string) => openDB('covo-chat-drafts-' + namespace, 1, {
  upgrade(db) { db.createObjectStore('drafts'); },
});
const writes = new Map<string, Promise<void>>();

export function localChatDraft(namespace: string, uid: string, room: string, scope?: string) {
  const key = JSON.stringify([uid, room]);
  const context = ['Covo chat draft v1', namespace, key];
  const queue = JSON.stringify(context);
  if (scope !== undefined) context.push(scope);
  type Draft = SealedBrowserSecret & {scope?: string};
  return {
    async read() {
      await writes.get(queue)?.catch(() => undefined);
      const db = await draftDatabase(namespace);
      try {
        const saved = await db.get('drafts', key) as Draft | undefined;
        return saved && saved.scope === scope ? await openBrowserSecret(saved, context) : '';
      } finally { db.close(); }
    },
    async capture(expected: string) {
      await writes.get(queue);
      const db = await draftDatabase(namespace);
      try {
        const saved = await db.get('drafts', key) as Draft | undefined;
        return saved && saved.scope === scope && await openBrowserSecret(saved, context) === expected ? saved.iv : undefined;
      } finally { db.close(); }
    },
    async clearCaptured(iv: Uint8Array | undefined) {
      if (!iv) return;
      await writes.get(queue);
      const db = await draftDatabase(namespace);
      try {
        const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
        const saved = await tx.store.get(key) as Draft | undefined;
        const matches = saved?.iv.length === iv.length && iv.every((byte, index) => byte === saved.iv[index]);
        if (matches) await tx.store.delete(key);
        await tx.done;
        if (matches) notifyDraftChange(namespace, uid);
      } finally { db.close(); }
    },
    write(text: string) {
      const commit = (writes.get(queue)?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
        const sealed = text ? await sealBrowserSecret(text, context) : undefined;
        const db = await draftDatabase(namespace);
        try {
          const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
          const existed = await tx.store.getKey(key) !== undefined;
          if (sealed) await tx.store.put(scope === undefined ? sealed : {...sealed, scope}, key);
          else await tx.store.delete(key);
          await tx.done;
          if (existed !== Boolean(sealed)) notifyDraftChange(namespace, uid);
        } finally { db.close(); }
      });
      writes.set(queue, commit);
      const done = () => { if (writes.get(queue) === commit) writes.delete(queue); };
      void commit.then(done, done);
      return commit;
    },
  };
}

export async function clearChatDrafts(namespace: string, uid: string) {
  await Promise.allSettled([...writes].filter(([key]) => {
    const [, scope, draft] = JSON.parse(key);
    return scope === namespace && JSON.parse(draft)[0] === uid;
  }).map(([, commit]) => commit));
  const db = await draftDatabase(namespace);
  try {
    const tx = db.transaction('drafts', 'readwrite');
    await tx.store.delete(accountDraftKeys(uid));
    await tx.done;
    notifyDraftChange(namespace, uid);
  } finally { db.close(); }
}
