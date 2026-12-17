import { collection, doc, getDocFromServer, runTransaction, serverTimestamp, type DocumentSnapshot, type Firestore, type Transaction } from 'firebase/firestore';
import { createOlmIdentity, openOlmStore, prekeysOf, verifyOlmBundle, type DmInboxRecord, type DmTransport, type OlmBundle, type OlmStore } from '../crypto/olmDm';
import { deviceKeysEqual, type DevicePublicKeys } from '../crypto/deviceKeys';
import type { DmInboxStart } from '../crypto/dmInboxCursor';
import { subscribeOlmDmInbox } from './olmDmInbox';

export class OlmPeerChangedError extends Error {
  constructor(readonly replacement: OlmBundle | null) { super('Peer key changed'); }
}

export class OlmDmAccessError extends Error {
  constructor(cause: unknown) { super('DM document access denied', { cause }); }
}

function firestoreCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

export async function ensureOlmIdentity(directory: ReturnType<typeof createOlmDmDirectory>, store: OlmStore,
  device: DevicePublicKeys, signingKey: CryptoKey, epoch: number) {
  const own = await directory.read(device.uid);
  const bundle = await store.update(async (current) => {
    if (!current && own) throw new Error('Existing Olm key missing locally');
    const state = current ?? await createOlmIdentity(device, signingKey);
    if (!deviceKeysEqual(state.bundle.device, device)
      || (own && (own.signature !== state.bundle.signature || (own.epoch ?? 0) !== epoch))) {
      throw new Error('Local identity mismatch');
    }
    return { state, result: state.bundle };
  });
  if (own) await verifyOlmBundle(bundle, device.uid);
  else await directory.publish(bundle);
  return bundle;
}

export async function prepareFirstOlmIdentity(db: Firestore, namespace: string, device: DevicePublicKeys,
  secret: string, signingKey: CryptoKey, current: () => boolean) {
  const marker = 'covo-olm-ready:' + namespace + ':' + device.deviceId;
  const saved = () => {
    try { return localStorage.getItem(marker) === '1'; } catch { return false; }
  };
  if (!navigator.locks || saved()) return;
  await navigator.locks.request(marker, async () => {
    if (!current() || saved()) return;
    const store = await openOlmStore(namespace, device.uid, secret);
    try {
      await ensureOlmIdentity(createOlmDmDirectory(db, device.uid, current), store, device, signingKey, 0);
      if (current()) {
        try { localStorage.setItem(marker, '1'); } catch { /* Optional performance hint. */ }
      }
    } finally { store.close(); }
  });
}

export function createOlmDmDirectory(db: Firestore, uid: string, active: () => boolean) {
  const bundleRef = (userId: string) => doc(db, 'olmBundles', userId);
  function check() { if (!active()) throw new Error('Verified account required'); }
  async function read(userId: string) {
    check();
    const snap = await getDocFromServer(bundleRef(userId));
    check();
    return decodeBundle(snap, userId);
  }
  async function decodeBundle(snap: DocumentSnapshot, userId: string) {
    if (snap.metadata.hasPendingWrites) throw new Error('Pending directory write');
    if (!snap.exists()) return null;
    const { version, device, identity, prekeys, signature, epoch } = snap.data();
    const bundle: OlmBundle = { version, device, identity, prekeys, signature, ...(Number.isInteger(epoch) && { epoch }) };
    await verifyOlmBundle(bundle, userId);
    return bundle;
  }
  return {
    read,
    async publish(bundle: OlmBundle) {
      check();
      await verifyOlmBundle(bundle, uid);
      await runTransaction(db, async (txn) => {
        const current = await txn.get(bundleRef(uid));
        check();
        if (current.exists()) {
          if (current.data().signature !== bundle.signature) throw new Error('Olm identity changed');
          return;
        }
        const { version, device, identity, prekeys, signature } = bundle;
        txn.set(bundleRef(uid), { version, device, identity, prekeys, signature, createdAt: serverTimestamp() });
      });
    },
    conversation(threadId: string, peer: OlmBundle, ownEpoch = 0): DmTransport & {
      invalidatePeer(): void;
      subscribe(start: DmInboxStart, receive: (records: DmInboxRecord[], complete: boolean) => Promise<void>,
        error: (reason: { code: string }) => void): () => void;
    } {
      const room = doc(db, 'dmThreads', threadId);
      const messages = collection(room, 'encryptedMessages');
      const epoch = peer.epoch ?? 0;
      const reservationId = epoch || ownEpoch ? peer.device.uid + '-' + epoch + '-' + ownEpoch : peer.device.uid;
      const reservation = doc(room, 'olmReservations', reservationId);
      let generation = 0;
      let checkedGeneration = 0;

      function confirmPeer(current: OlmBundle | null) {
        if (!current || current.signature !== peer.signature || (current.epoch ?? 0) !== epoch) {
          throw new OlmPeerChangedError(current);
        }
      }
      async function checkPeerAfterReconnect(txn: Transaction, legacy = false) {
        const observed = generation;
        if (legacy || observed !== checkedGeneration) {
          confirmPeer(await decodeBundle(await txn.get(bundleRef(peer.device.uid)), peer.device.uid));
          check();
        }
        return observed;
      }
      async function checkPeerAfterDenial() {
        const observed = generation;
        confirmPeer(await read(peer.device.uid));
        checkedGeneration = Math.max(checkedGeneration, observed);
      }
      return {
        invalidatePeer() { generation++; },
        async reserve() {
          const keys = prekeysOf(peer);
          let checkedAfterDenial = false;
          for (const [index, key] of keys.entries()) {
            let readable = false;
            try {
              const reserved = await runTransaction(db, async (txn) => {
                readable = false;
                const existing = await txn.get(reservation);
                readable = true;
                check();
                const observed = await checkPeerAfterReconnect(txn);
                if (existing.exists()) {
                  const value = existing.data();
                  if (value.sender !== uid || !Number.isInteger(value.index) || !keys[value.index]) throw new Error('Invalid reservation');
                  return { key: keys[value.index], observed };
                }
                const claim = doc(bundleRef(peer.device.uid), 'claims', epoch ? epoch + '-' + index : String(index));
                txn.set(claim, { threadId, sender: uid, recipient: peer.device.uid, index, epoch, senderEpoch: ownEpoch, createdAt: serverTimestamp() });
                txn.set(reservation, { sender: uid, recipient: peer.device.uid, index, epoch, senderEpoch: ownEpoch, createdAt: serverTimestamp() });
                return { key, observed };
              }, { maxAttempts: 2 });
              checkedGeneration = Math.max(checkedGeneration, reserved.observed);
              return reserved.key;
            } catch (error) {
              const code = firestoreCode(error);
              if (code === 'unauthenticated' || (code === 'permission-denied' && !readable)) throw new OlmDmAccessError(error);
              if (code !== 'permission-denied') throw error;
              if (!checkedAfterDenial) {
                await checkPeerAfterDenial();
                checkedAfterDenial = true;
              }
            }
          }
          throw new Error('No one-time keys available');
        },
        async send(envelope, firstAttempt = false) {
          check();
          const { version, id, sender, recipient, sessionId, messageType, ciphertext, senderIdentity, recipientIdentity } = envelope;
          if (sender !== uid || recipient !== peer.device.uid || (recipientIdentity && recipientIdentity !== peer.identity)
            || Boolean(senderIdentity) !== Boolean(recipientIdentity)) throw new Error('Invalid DM message identity');
          const messageRef = doc(messages, envelope.id);
          async function hasReceipt() {
            let snapshot: DocumentSnapshot;
            try {
              check();
              snapshot = await getDocFromServer(messageRef);
              check();
            } catch (error) {
              const code = firestoreCode(error);
              if (code === 'unauthenticated' || code === 'permission-denied') throw new OlmDmAccessError(error);
              throw error;
            }
            if (snapshot.metadata.hasPendingWrites) throw new Error('Pending DM receipt');
            if (!snapshot.exists()) return false;
            const saved = snapshot.data();
            if (saved.version !== version || saved.id !== id || saved.sender !== sender || saved.recipient !== recipient
              || saved.ciphertext !== ciphertext || saved.sessionId !== sessionId || saved.messageType !== messageType
              || saved.senderIdentity !== senderIdentity || saved.recipientIdentity !== recipientIdentity
              || (saved.recipientEpoch !== undefined && saved.recipientEpoch !== epoch)) throw new Error('Message conflict');
            return true;
          }
          if (!firstAttempt && await hasReceipt()) return;
          try {
            const observed = await runTransaction(db, async (txn) => {
              check();
              // Labelled ciphertext is checked against the current keys by Rules at commit.
              const observed = await checkPeerAfterReconnect(txn, !senderIdentity);
              // The document is create-only in Rules. A competing write cannot replace an existing ID.
              txn.set(messageRef, { version, id, sender, recipient, sessionId, messageType, ciphertext,
                ...(senderIdentity && { senderIdentity, recipientIdentity, recipientEpoch: epoch }), createdAt: serverTimestamp() });
              return observed;
            }, { maxAttempts: 1 });
            checkedGeneration = Math.max(checkedGeneration, observed);
          } catch (error) {
            const code = firestoreCode(error);
            if (code === 'unauthenticated') throw new OlmDmAccessError(error);
            if (code === 'permission-denied') {
              if (await hasReceipt()) return;
              await checkPeerAfterDenial();
            }
            throw error;
          }
        },
        subscribe(start, receive, error) {
          return subscribeOlmDmInbox(messages, peer.device.uid, epoch > 0 || ownEpoch > 0, active, start, receive, error);
        },
      };
    },
  };
}
