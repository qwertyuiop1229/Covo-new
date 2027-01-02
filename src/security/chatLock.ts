import { useCallback, useSyncExternalStore } from 'react';
import { firebaseConfig } from '../firebase';

const prefix = JSON.stringify([firebaseConfig.projectId, firebaseConfig.firestoreDatabaseId ?? '(default)', 'covo-chat-lock']);
const eventName = 'covo-chat-lock-changed';
const storageKey = (uid: string) => prefix + ':' + uid;

export function readChatLock(uid: string) {
  try { return window.localStorage.getItem(storageKey(uid)); }
  catch { return 'pin:storage-unavailable'; }
}

function subscribe(refresh: () => void) {
  window.addEventListener('storage', refresh);
  window.addEventListener('pageshow', refresh);
  window.addEventListener(eventName, refresh);
  document.addEventListener('visibilitychange', refresh);
  return () => {
    window.removeEventListener('storage', refresh);
    window.removeEventListener('pageshow', refresh);
    window.removeEventListener(eventName, refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}

export function useChatLock(uid?: string) {
  const snapshot = useCallback(() => uid ? readChatLock(uid) : null, [uid]);
  return useSyncExternalStore(subscribe, snapshot);
}

export async function lockChat(uid: string, shouldLock?: () => boolean) {
  const key = storageKey(uid);
  await navigator.locks.request(key, () => {
    if (shouldLock && (window.localStorage.getItem(key) || !shouldLock())) return;
    window.localStorage.setItem(key, 'pin:' + crypto.randomUUID());
    window.dispatchEvent(new Event(eventName));
  });
}

export async function finishChatUnlock(uid: string, marker: string, isCurrent: () => boolean) {
  const key = storageKey(uid);
  await navigator.locks.request(key, () => {
    if (!isCurrent() || window.localStorage.getItem(key) !== marker) throw new Error('Chat lock changed');
    window.localStorage.removeItem(key);
    window.dispatchEvent(new Event(eventName));
  });
}
