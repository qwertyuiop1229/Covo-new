import { onSnapshot, type DocumentData, type DocumentReference, type DocumentSnapshot } from 'firebase/firestore';

type Snapshot = DocumentSnapshot<DocumentData>;
type Listener = (snapshot: Snapshot, replay?: boolean) => void;

// A retained subscription can replay counters only. A live snapshot may also carry ciphertext.
let retained: {
  ref: DocumentReference;
  device: string;
  attach: (callback: Listener, failure: () => void) => () => void;
  close: () => void;
} | undefined;

export function watchGroupSignal(ref: DocumentReference, device: string, allowed: () => boolean, callback: Listener, failure: () => void) {
  if (!allowed()) return () => {};
  if (retained && retained.device === device && (retained.ref === ref
    || (retained.ref.firestore && retained.ref.firestore === ref.firestore && retained.ref.path === ref.path))) {
    return retained.attach(callback, failure);
  }
  retained?.close();
  let listener: Listener | undefined;
  let onFailure: (() => void) | undefined;
  let latest: Snapshot | undefined;
  let timer: number | undefined;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    if (retained === entry) retained = undefined;
    window.clearTimeout(timer);
    latest = undefined;
    listener = undefined;
    onFailure = undefined;
    stop();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('covo-chat-lock-changed', checkAccess);
    window.removeEventListener('storage', checkAccess);
  };
  const onVisibility = () => { if (document.hidden && !listener) close(); };
  const onOffline = () => { if (!listener) close(); };
  const checkAccess = () => { if (!allowed()) close(); };

  function attach(next: Listener, failed: () => void) {
    window.clearTimeout(timer);
    if (retained === entry) retained = undefined;
    listener = next;
    onFailure = failed;
    const seen = latest;
    if (seen) queueMicrotask(() => { if (listener === next && latest === seen) next(seen, true); });
    return () => {
      if (listener !== next || closed) return;
      listener = undefined;
      onFailure = undefined;
      if (document.hidden || !navigator.onLine || !allowed()) { close(); return; }
      retained?.close();
      retained = entry;
      timer = window.setTimeout(close, 2500);
    };
  }
  const entry = { ref, device, attach, close };
  const stop = onSnapshot(ref, { includeMetadataChanges: true }, snapshot => {
    if (snapshot.metadata.hasPendingWrites) return;
    latest = snapshot;
    listener?.(snapshot);
  }, () => {
    const failed = onFailure;
    close();
    failed?.();
  });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('offline', onOffline);
  window.addEventListener('covo-chat-lock-changed', checkAccess);
  window.addEventListener('storage', checkAccess);
  return attach(callback, failure);
}

