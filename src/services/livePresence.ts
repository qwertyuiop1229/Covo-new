import type { FirebaseApp } from 'firebase/app';
import { getDatabase, onDisconnect, onValue, push, ref, remove, set, type Database } from 'firebase/database';
import type { UserStatus } from '../types/covo';

export const presenceUrl: string | undefined = import.meta.env.VITE_COVO_PRESENCE_DATABASE_URL || undefined;
const root = 'presenceV2';

export function presenceDatabase(app: FirebaseApp) {
  return presenceUrl ? getDatabase(app, presenceUrl) : null;
}

export function observePresenceMode(db: Database, uid: string, receive: (mode: UserStatus | undefined) => void, denied = () => receive(undefined)) {
  return onValue(ref(db, root + '/modes/' + uid), snapshot => {
    const mode = snapshot.val();
    receive(mode === 'online' || mode === 'idle' || mode === 'dnd' || mode === 'offline' ? mode : undefined);
  }, denied);
}

export function savePresenceMode(db: Database, uid: string, mode: UserStatus) {
  return set(ref(db, root + '/modes/' + uid), mode);
}

export function observeLivePresence(db: Database, uid: string, receive: (status: UserStatus) => void) {
  let stopSessions: (() => void) | undefined;
  let selected: UserStatus | undefined;
  let connectionStatus: 'online' | 'idle' | 'offline' = 'offline';
  const update = () => receive(connectionStatus === 'offline' || !selected || selected === 'offline'
    ? 'offline' : selected === 'online' ? connectionStatus : selected);
  const stopMode = observePresenceMode(db, uid, mode => {
    selected = mode;
    if (!mode || mode === 'offline') {
      stopSessions?.();
      stopSessions = undefined;
      connectionStatus = 'offline';
      update();
      return;
    }
    if (stopSessions) {
      update();
      return;
    }
    stopSessions = onValue(ref(db, root + '/sessions/' + uid), snapshot => {
      let visible = false;
      snapshot.forEach(child => { if (child.val() === true) visible = true; });
      connectionStatus = visible ? 'online' : snapshot.exists() ? 'idle' : 'offline';
      update();
    }, () => { connectionStatus = 'offline'; update(); });
  });
  return () => { stopMode(); stopSessions?.(); };
}

export function publishPresence(db: Database, uid: string, foreground: () => boolean) {
  let active = true;
  let connection: ReturnType<typeof push> | undefined;
  let currentValue: boolean | undefined;
  let generation = 0;

  const refresh = () => {
    if (!active || !connection) return;
    const value = foreground();
    if (value === currentValue) return;
    currentValue = value;
    const path = connection;
    return set(path, value).catch(() => { if (connection === path) currentValue = undefined; });
  };

  const stop = onValue(ref(db, '.info/connected'), snapshot => {
    const epoch = ++generation;
    connection = undefined;
    currentValue = undefined;
    if (!snapshot.val()) return;
    const path = push(ref(db, root + '/sessions/' + uid));
    void onDisconnect(path).remove().then(() => {
      if (!active || epoch !== generation) return;
      connection = path;
      return refresh();
    }).catch(() => undefined);
  });
  return {
    refresh,
    close() {
      if (!active) return;
      active = false;
      stop();
      const path = connection;
      connection = undefined;
      if (path) return remove(path).catch(() => undefined);
    },
  };
}

export function trackPresenceActivity(changed: () => void) {
  const idleAfter = 5 * 60 * 1000;
  let lastInput = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let available = !document.hidden;

  const check = () => {
    clearTimeout(timer);
    timer = undefined;
    if (!document.hidden) {
      const remaining = idleAfter - (performance.now() - lastInput);
      if (remaining > 0) timer = setTimeout(check, remaining);
    }
    const next = timer !== undefined;
    if (available === next) return;
    available = next;
    changed();
  };
  const input = () => {
    lastInput = performance.now();
    if (timer === undefined) check();
  };
  const events = ['pointerdown', 'keydown', 'wheel'] as const;
  for (const event of events) window.addEventListener(event, input, { passive: true });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  check();
  return {
    available: () => available,
    stop() {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, input);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pageshow', check);
    },
  };
}
