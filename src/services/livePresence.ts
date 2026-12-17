import type { FirebaseApp } from 'firebase/app';
import { getDatabase, goOffline, goOnline, onDisconnect, onValue, push, ref, remove, set, type Database } from 'firebase/database';
import type { UserStatus } from '../types/covo';

export const presenceUrl: string | undefined = import.meta.env.VITE_COVO_PRESENCE_DATABASE_URL || undefined;
const account = (uid: string) => 'presenceV2/accounts/' + uid;

export function presenceDatabase(app: FirebaseApp) {
  return presenceUrl ? getDatabase(app, presenceUrl) : null;
}

export function observePresenceMode(db: Database, uid: string, receive: (mode: UserStatus | undefined) => void, denied = () => receive(undefined)) {
  return onValue(ref(db, account(uid) + '/mode'), snapshot => {
    const mode = snapshot.val();
    receive(mode === 'online' || mode === 'idle' || mode === 'dnd' || mode === 'offline' ? mode : undefined);
  }, denied);
}

export function savePresenceMode(db: Database, uid: string, mode: UserStatus) {
  return set(ref(db, account(uid) + '/mode'), mode);
}

export function observeOwnPresenceMode(db: Database, uid: string, preferred: () => UserStatus | undefined,
  receive: (mode: UserStatus | undefined) => void, denied: () => void) {
  let initial = true;
  return observePresenceMode(db, uid, selected => {
    const fallback = initial && !selected ? preferred() : undefined;
    initial = false;
    if (fallback) {
      // A local RTDB write can synchronously deliver the new value. Do not
      // emit the superseded empty snapshot after the new mode was reported.
      void savePresenceMode(db, uid, fallback).catch(() => undefined);
      return;
    }
    receive(selected);
  }, denied);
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
    stopSessions = onValue(ref(db, account(uid) + '/sessions'), snapshot => {
      let visible = false;
      snapshot.forEach(child => { if (child.val() === true) visible = true; });
      connectionStatus = visible ? 'online' : snapshot.exists() ? 'idle' : 'offline';
      update();
    }, () => { stopSessions = undefined; connectionStatus = 'offline'; update(); });
  });
  return () => { stopMode(); stopSessions?.(); };
}

export function publishPresence(db: Database, uid: string, foreground: () => boolean) {
  let active = true;
  let connection: ReturnType<typeof push> | undefined;
  let currentValue: boolean | undefined;
  let generation = 0;
  let latestWrite = 0;
  let pendingWrite: ReturnType<typeof push> | undefined;

  const refresh = () => {
    if (!active || !connection) return;
    const value = foreground();
    if (value === currentValue) return;
    currentValue = value;
    const path = connection;
    const write = ++latestWrite;
    pendingWrite = path;
    return set(path, value).catch(() => {
      if (connection === path && write === latestWrite) currentValue = undefined;
    }).finally(() => {
      if (write === latestWrite) pendingWrite = undefined;
    });
  };

  const stop = onValue(ref(db, '.info/connected'), snapshot => {
    const epoch = ++generation;
    const previous = connection;
    connection = undefined;
    // RTDB can replay an unacknowledged set on the next transport. Queue its
    // removal behind it so a retired connection cannot appear online again.
    if (previous && previous === pendingWrite) void remove(previous).catch(() => undefined);
    currentValue = undefined;
    if (!snapshot.val()) return;
    const path = push(ref(db, account(uid) + '/sessions'));
    void onDisconnect(path).remove().then(() => {
      if (epoch !== generation) return;
      if (!active) return onDisconnect(path).cancel();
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
      if (path) return remove(path).then(() => onDisconnect(path).cancel()).catch(() => undefined);
    },
  };
}

const idleAfter = 5 * 60 * 1000;
const pauseAfter = 15 * 60 * 1000;
const blurGrace = 400;
type Activity = 'active' | 'away' | 'paused';
const isPrerendering = () => (document as Document & { prerendering?: boolean }).prerendering === true;

export function trackPresenceActivity(changed: (state: Activity) => void) {
  let lastInput = Date.now();
  let hiddenSince: number | undefined;
  let blurTimer: ReturnType<typeof setTimeout> | undefined;
  let obscured = document.hidden || !document.hasFocus();
  let suspended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: Activity | undefined;

  const setActivity = (next: Activity) => {
    if (state === next) return;
    state = next;
    changed(next);
  };
  const check = () => {
    clearTimeout(timer);
    const now = Date.now();
    if (document.hidden || obscured) hiddenSince ??= now;
    else hiddenSince = undefined;
    const remaining = hiddenSince === undefined ? idleAfter - (now - lastInput) : pauseAfter - (now - hiddenSince);
    const paused = suspended || isPrerendering();
    const next = paused || hiddenSince !== undefined && remaining <= 0 ? 'paused'
      : hiddenSince !== undefined || remaining <= 0 ? 'away' : 'active';
    timer = !paused && remaining > 0 ? setTimeout(check, remaining) : undefined;
    setActivity(next);
  };

  const foreground = () => {
    if (document.hidden || isPrerendering()) return;
    clearTimeout(blurTimer);
    // A suspended WebKit process may never run the background expiry timer.
    // Retire that connection once before resuming if its deadline passed.
    if (hiddenSince !== undefined && Date.now() - hiddenSince >= pauseAfter) setActivity('paused');
    suspended = false;
    obscured = false;
    lastInput = Date.now();
    check();
  };
  const input = () => {
    if (document.hidden || isPrerendering()) return;
    clearTimeout(blurTimer);
    lastInput = Date.now();
    if (suspended || obscured || state !== 'active') foreground();
  };
  const focus = () => { if (!suspended || document.hasFocus()) foreground(); };
  const blur = () => {
    clearTimeout(blurTimer);
    // Native popovers and fast window changes can emit a brief blur only.
    blurTimer = setTimeout(() => { obscured = true; check(); }, blurGrace);
  };
  const visibility = () => {
    clearTimeout(blurTimer);
    if (document.hidden) check();
    else foreground();
  };
  const pause = () => { clearTimeout(blurTimer); suspended = true; check(); };
  const resume = () => foreground();
  const events = ['pointerdown', 'touchstart', 'keydown', 'wheel', 'scroll', 'mousemove'] as const;
  for (const event of events) window.addEventListener(event, input, { passive: true, capture: true });
  window.addEventListener('focus', focus);
  window.addEventListener('blur', blur);
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', visibility);
  document.addEventListener('freeze', pause);
  document.addEventListener('resume', resume);
  document.addEventListener('prerenderingchange', visibility);
  // A background page may get pageshow before visibilitychange. Wait until it
  // is visible before clearing suspension or reopening the connection.
  check();
  return () => {
    clearTimeout(timer);
    clearTimeout(blurTimer);
    for (const event of events) window.removeEventListener(event, input, true);
    window.removeEventListener('focus', focus);
    window.removeEventListener('blur', blur);
    window.removeEventListener('pagehide', pause);
    window.removeEventListener('pageshow', resume);
    document.removeEventListener('visibilitychange', visibility);
    document.removeEventListener('freeze', pause);
    document.removeEventListener('resume', resume);
    document.removeEventListener('prerenderingchange', visibility);
  };
}

export function followPresenceLifecycle(db: Database, uid: string) {
  let enabled = false;
  let stopped = false;
  let activity: Activity = 'paused';
  let session: ReturnType<typeof publishPresence> | undefined;

  const reconcile = () => {
    if (!enabled || activity === 'paused') {
      void session?.close();
      session = undefined;
    } else if (session) {
      void session.refresh();
    } else {
      session = publishPresence(db, uid, () => activity === 'active');
    }
  };
  // The RTDB connection is dedicated to presence. Release it on page
  // suspension or prolonged backgrounding without interrupting chat.
  const syncTransport = () => {
    if (activity === 'paused' || !navigator.onLine) goOffline(db);
    else goOnline(db);
  };
  const stopTracking = trackPresenceActivity(next => {
    const pausedBefore = activity === 'paused';
    activity = next;
    reconcile();
    if (pausedBefore || next === 'paused') syncTransport();
  });
  window.addEventListener('offline', syncTransport);
  window.addEventListener('online', syncTransport);
  return {
    setEnabled(next: boolean) {
      if (stopped || enabled === next) return;
      enabled = next;
      reconcile();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      enabled = false;
      reconcile();
      stopTracking();
      window.removeEventListener('offline', syncTransport);
      window.removeEventListener('online', syncTransport);
      goOffline(db);
    },
  };
}
