import { openEncryptedStore } from '../../../../src/crypto/encryptedStore';
import { decodeSecureMessageAction, encodeSecureMessageAction } from '../../../../src/utils/secureMessageActions';

type Entry = { id: string; sender: string; text: string; position: number };
type Reference = { id: string; sender: string; target: string };
type State = {
  position: number;
  pins: Record<string, string>;
  replies: Reference[];
  retractions: Reference[];
};

// The positions model a complete, ordered stream with a known end for this fixture.
// The current DM cursor does not provide such a completeness guarantee.
const purpose = 'DMRetentionFixture';
const account = 'retention-fixture';
const thread = account + ':peer';
const passphrase = 'local retention fixture passphrase';
const oldPost = '00000000-0000-4000-8000-000000000001';
const replyId = '00000000-0000-4000-8000-000000000002';
const textMarker = 'private body of the reply';
const eventId = (position: number) => 'aa000000-0000-4000-8000-' + String(position).padStart(12, '0');
export const fixtureIds = { oldPost, replyId, eventId };

function entry(position: number, id: string, text: string): Entry {
  return { id, sender: account, text, position };
}

export async function runRetentionStore(namespace: string, phase: 'seed' | 'resume' | 'empty') {
  const store = await openEncryptedStore<State>(purpose, namespace, thread, passphrase);
  const read = (knownEnd: number) => store.update(async (existing) => {
    const state = existing ?? { position: 0, pins: {}, replies: [], retractions: [] };
    return { state, result: { ...state, complete: state.position !== 0 && state.position === knownEnd } };
  });
  const append = (entries: Entry[], interrupt = false) => store.update(async (existing) => {
    const state = existing ?? { position: 0, pins: {}, replies: [], retractions: [] };
    for (const record of entries) {
      // The verified stream replays the same content at each position.
      if (record.position <= state.position) continue;
      if (record.position !== state.position + 1) throw new Error('Missing history');
      const action = decodeSecureMessageAction(record.text);
      if (action?.type === 'pin') {
        if (action.on) state.pins[action.target] = record.id;
        else delete state.pins[action.target];
      } else if (action?.type === 'reply' || action?.type === 'retract') {
        const list = action.type === 'reply' ? state.replies : state.retractions;
        list.push({ id: record.id, sender: record.sender, target: action.target });
      }
      state.position = record.position;
    }
    if (interrupt) throw new Error('Interrupted before commit');
    return { state: { ...state }, result: undefined };
  });

  try {
    if (phase === 'empty') return { after: await read(205) };
    if (phase === 'seed') {
      await append([
        entry(1, oldPost, 'private original post'),
        entry(2, eventId(2), encodeSecureMessageAction({ type: 'pin', target: oldPost, on: true })),
        entry(3, replyId, encodeSecureMessageAction({ type: 'reply', target: oldPost, text: textMarker })),
        ...Array.from({ length: 201 }, (_, i) => entry(i + 4, eventId(i + 4), 'new message')),
      ]);
      const after = await read(204);
      const rawDb = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('covo-' + purpose.toLowerCase() + '-' + namespace);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const persisted = await new Promise<{ ciphertext: ArrayBuffer }>((resolve, reject) => {
          const request = rawDb.transaction('accounts').objectStore('accounts').get(thread);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const raw = new TextDecoder().decode(persisted.ciphertext);
        return { after, sealedBytes: persisted.ciphertext.byteLength,
          leaks: [oldPost, replyId, textMarker].some((value) => raw.includes(value)),
          bodyInState: JSON.stringify(after).includes(textMarker) };
      } finally { rawDb.close(); }
    }
    const before = await read(205);
    const retract = entry(205, eventId(205), encodeSecureMessageAction({ type: 'retract', target: replyId }));
    const rejectAppend = async (entries: Entry[], interrupt = false) => {
      try { await append(entries, interrupt); } catch (error) { return (error as Error).message; }
      throw new Error('Expected append to fail');
    };
    const gap = await rejectAppend([entry(206, eventId(206), 'out of order')]);
    const interrupted = await rejectAppend([retract], true);
    const afterFailure = await read(205);
    await append([retract]);
    await append([retract]);
    return { before, afterFailure, gap, interrupted, after: await read(205) };
  } finally { store.close(); }
}
