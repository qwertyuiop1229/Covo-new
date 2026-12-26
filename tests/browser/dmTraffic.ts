import type { Page, Request } from 'playwright';

type ListenCommand = { addTarget?: {
  documents?: { documents?: string[] };
  query?: { structuredQuery?: { from?: Array<{collectionId: string}>; startAt?: { values?: unknown[] } } };
  resumeToken?: string;
} };
type RequestBody = {
  documents?: string[];
  writes?: Array<{ update?: { name?: string }; verify?: string }>;
};

function counters() {
  return { bundleLookups: 0, inboxTargets: 0, inboxCursorTargets: 0, inboxResumeTargets: 0, receiptLookups: 0,
    batchGets: 0, reservationReads: 0, messageReads: 0,
    commits: 0, verifyOnlyCommits: 0, reservationWrites: 0, claimWrites: 0, messageWrites: 0, payloadBytes: 0 };
}

export function observeDmTraffic(page: Page, firestorePort: string) {
  let measured = counters();
  let readerFeeds = 0;

  function collect(request: Request) {
    const url = new URL(request.url());
    if (url.hostname !== '127.0.0.1' || url.port !== firestorePort || request.method() !== 'POST') return;
    // Classify Firestore request paths without logging payloads, tokens, document IDs, or message contents.
    const data = request.postData();
    if (!data) return;
    const before = measured.bundleLookups + measured.inboxTargets + measured.receiptLookups + measured.batchGets + measured.commits;
    if (url.pathname.endsWith('/Listen/channel')) {
      for (const [key, value] of new URLSearchParams(data)) {
        if (!key.endsWith('__data__')) continue;
        const { addTarget } = JSON.parse(value) as ListenCommand;
        if (addTarget?.query?.structuredQuery?.from?.[0]?.collectionId === 'readReceipts') {
          readerFeeds++;
        } else if (addTarget?.query) {
          measured.inboxTargets++;
          if (addTarget.query.structuredQuery?.startAt?.values?.length) measured.inboxCursorTargets++;
          if (addTarget.resumeToken) measured.inboxResumeTargets++;
        }
        measured.bundleLookups += (addTarget?.documents?.documents ?? [])
          .filter((path) => /\/documents\/olmBundles\/[^/]+$/.test(path)).length;
        measured.receiptLookups += (addTarget?.documents?.documents ?? [])
          .filter((path) => /\/documents\/dmThreads\/[^/]+\/encryptedMessages\/[^/]+$/.test(path)).length;
      }
    } else if (url.pathname.endsWith('/documents:batchGet')) {
      const { documents = [] } = JSON.parse(data) as RequestBody;
      measured.batchGets++;
      for (const document of documents) {
        if (document.includes('/olmReservations/')) measured.reservationReads++;
        if (document.includes('/encryptedMessages/')) measured.messageReads++;
        if (/\/documents\/olmBundles\/[^/]+$/.test(document)) measured.bundleLookups++;
      }
    } else if (url.pathname.endsWith('/documents:commit')) {
      const { writes = [] } = JSON.parse(data) as RequestBody;
      measured.commits++;
      if (writes.length && writes.every((write) => write.verify)) measured.verifyOnlyCommits++;
      for (const { update } of writes) {
        const path = update?.name;
        if (path?.includes('/olmReservations/')) measured.reservationWrites++;
        if (path?.includes('/claims/')) measured.claimWrites++;
        if (path?.includes('/encryptedMessages/')) measured.messageWrites++;
      }
    }
    if (before !== measured.bundleLookups + measured.inboxTargets + measured.receiptLookups + measured.batchGets + measured.commits) {
      measured.payloadBytes += Buffer.byteLength(data);
    }
  }

  page.on('request', collect);
  return {
    reset() { measured = counters(); },
    readerFeeds() { return readerFeeds; },
    totals() { return { ...measured }; },
    stop() { page.off('request', collect); },
  };
}
