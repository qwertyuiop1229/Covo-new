import {
  documentId, doc, getDocFromServer, limit, onSnapshot, orderBy, query, startAfter, startAt, Timestamp,
  type CollectionReference, type DocumentData, type DocumentSnapshot, type QuerySnapshot,
} from 'firebase/firestore';
import { advanceDmInboxCursor, type DmInboxCursor, type DmInboxStart } from '../crypto/dmInboxCursor';
import type { DmEnvelope, DmInboxRecord } from '../crypto/olmDm';

const pageSize = 100;

function getCursor(item: DocumentSnapshot): DmInboxCursor {
  const created = item.get('createdAt');
  if (!(created instanceof Timestamp)) throw new Error('Missing message server timestamp');
  return { seconds: created.seconds, nanoseconds: created.nanoseconds, id: item.id };
}

export function subscribeOlmDmInbox(
  messages: CollectionReference<DocumentData>, peerId: string, requireIdentities: boolean, active: () => boolean, start: DmInboxStart,
  receive: (records: DmInboxRecord[], complete: boolean) => Promise<void>,
  error: (reason: { code: string }) => void,
) {
  let live = true;
  let unsubscribe: (() => void) | undefined;
  let processed = start.cursor;
  let migrationCursor: DmInboxCursor | undefined;
  function close() {
    live = false;
    unsubscribe?.();
  }
  function fail(reason: unknown) {
    if (!live || !active()) return;
    close();
    const code = reason && typeof reason === 'object' && 'code' in reason ? reason.code : undefined;
    error({ code: typeof code === 'string' ? code : 'inbox-sync' });
  }
  function listen(pageBoundary?: DmInboxCursor) {
    unsubscribe?.();
    if (!live || !active()) return;
    const boundary = pageBoundary ?? processed;
    const from = boundary && new Timestamp(boundary.seconds, boundary.nanoseconds);
    // Restore only the last timestamp to catch late arrivals with a lower ID.
    const cursor = boundary && from && (!pageBoundary && boundary.idsAtTime ? startAt(from) : startAfter(from, boundary.id));
    const page = query(messages, orderBy('createdAt'), orderBy(documentId()),
      ...(cursor ? [cursor] : []), limit(pageSize));
    let queued: { snapshot: QuerySnapshot<DocumentData>; useFullSnapshot: boolean } | undefined;
    let needsFullSnapshot = true;
    let processing = false;
    let reportedComplete = false;
    async function drain() {
      if (processing || !queued || !live || !active()) return;
      processing = true;
      try {
        while (queued && live && active()) {
          const { snapshot, useFullSnapshot } = queued;
          queued = undefined;
          const documents = useFullSnapshot ? snapshot.docs : snapshot.docChanges()
            .filter((change) => change.type !== 'removed')
            .sort((a, b) => a.newIndex - b.newIndex)
            .map((change) => change.doc);
          let nextProcessed = processed;
          const records = documents.flatMap((item): DmInboxRecord[] => {
            const cursor = getCursor(item);
            const next = advanceDmInboxCursor(nextProcessed, cursor);
            if (!next) return [];
            nextProcessed = next;
            const belongsToPeer = item.get('sender') === peerId;
            // Rules accept unlabelled envelopes only while both endpoints are at epoch zero.
            const hasIdentities = typeof item.get('senderIdentity') === 'string' && typeof item.get('recipientIdentity') === 'string';
            const envelope = belongsToPeer && (!requireIdentities || hasIdentities) ? item.data() as DmEnvelope : undefined;
            return [{ cursor, envelope }];
          });
          if (migrationCursor) records.unshift({ cursor: migrationCursor, legacyAnchor: true });
          const full = snapshot.size === pageSize;
          const complete = !full;
          if (records.length || (complete && !reportedComplete)) {
            await receive(records, complete);
            if (!live || !active()) return;
            migrationCursor = undefined;
            processed = nextProcessed;
            reportedComplete = complete;
          }
          if (full) {
            // Keep the final timestamp in the next listener so a lower ID arriving
            // at this boundary is still seen. Only use the ID when the entire
            // page shares one timestamp, otherwise we would loop on that page.
            const first = getCursor(snapshot.docs[0]);
            const last = getCursor(snapshot.docs.at(-1)!);
            const tiedPage = first.seconds === last.seconds && first.nanoseconds === last.nanoseconds;
            listen(tiedPage || !processed?.idsAtTime ? last : undefined);
            return;
          }
        }
      } catch (reason) { fail(reason); }
      finally { processing = false; }
    }
    unsubscribe = onSnapshot(page, { includeMetadataChanges: true }, (snapshot) => {
      if (!live || !active()) return;
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        needsFullSnapshot = true;
        return;
      }
      // Changes are relative to the previous SDK snapshot, including any snapshot we skipped.
      queued = { snapshot, useFullSnapshot: needsFullSnapshot || queued !== undefined };
      needsFullSnapshot = false;
      void drain();
    }, fail);
  }
  void (async () => {
    if (!processed && start.previousReceivedId) {
      const anchor = await getDocFromServer(doc(messages, start.previousReceivedId));
      if (!live || !active()) return;
      if (anchor.exists() && !anchor.metadata.hasPendingWrites && anchor.get('sender') === peerId) {
        migrationCursor = processed = getCursor(anchor);
      }
    }
    listen();
  })().catch(fail);
  return close;
}
