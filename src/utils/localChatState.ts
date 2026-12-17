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

const draftDatabase = (namespace: string) => openDB('covo-chat-drafts-' + namespace, 1, {
  upgrade(db) { db.createObjectStore('drafts'); },
});
const writes = new Map<string, Promise<void>>();

export function localChatDraft(namespace: string, uid: string, room: string) {
  const key = JSON.stringify([uid, room]);
  const context = ['Covo chat draft v1', namespace, key];
  const queue = JSON.stringify(context);
  return {
    async read() {
      await writes.get(queue)?.catch(() => undefined);
      const db = await draftDatabase(namespace);
      try {
        const saved = await db.get('drafts', key) as SealedBrowserSecret | undefined;
        return saved ? await openBrowserSecret(saved, context) : '';
      } finally { db.close(); }
    },
    write(text: string) {
      const commit = (writes.get(queue)?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
        const sealed = text ? await sealBrowserSecret(text, context) : undefined;
        const db = await draftDatabase(namespace);
        try {
          const tx = db.transaction('drafts', 'readwrite', { durability: 'strict' });
          if (sealed) await tx.store.put(sealed, key);
          else await tx.store.delete(key);
          await tx.done;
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
    let cursor = await tx.store.openKeyCursor();
    while (cursor) {
      if (typeof cursor.key === 'string' && JSON.parse(cursor.key)[0] === uid) await tx.store.delete(cursor.key);
      cursor = await cursor.continue();
    }
    await tx.done;
  } finally { db.close(); }
}
