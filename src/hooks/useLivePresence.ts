import { useCallback, useEffect, useRef, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import type { User, UserStatus } from '../types/covo';
import { observeLivePresence, observePresenceMode, presenceDatabase, presenceUrl, publishPresence, savePresenceMode, trackPresenceActivity } from '../services/livePresence';

export function useLivePresence(user: FirebaseUser | null, app: Parameters<typeof presenceDatabase>[0], ids: string[], mode?: UserStatus) {
  const [statuses, setStatuses] = useState<{ owner: FirebaseUser; users: Record<string, UserStatus> }>();
  const [sharedMode, setSharedMode] = useState<{ owner: FirebaseUser; mode: UserStatus }>();
  const stopPublishing = useRef<() => void>(() => undefined);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const listeners = useRef(new Map<string, () => void>());
  const wanted = ids.filter(id => id !== user?.uid && /^[A-Za-z0-9_-]{1,128}$/.test(id)).sort().join(',');
  const db = presenceDatabase(app);

  useEffect(() => {
    if (!db || !user) return;
    return () => { listeners.current.forEach(stop => stop()); listeners.current.clear(); };
  }, [db, user]);

  useEffect(() => {
    if (!db || !user) return;
    const subscriptions = listeners.current;
    const visibleIds = new Set(wanted ? wanted.split(',') : []);
    for (const [id, stop] of subscriptions) {
      if (visibleIds.has(id)) continue;
      stop();
      subscriptions.delete(id);
    }
    for (const id of visibleIds) {
      if (subscriptions.has(id)) continue;
      const stop = observeLivePresence(db, id, status => {
        setStatuses(previous => {
          const users = previous?.owner === user ? previous.users : {};
          return users[id] === status ? previous : { owner: user, users: { ...users, [id]: status } };
        });
      });
      subscriptions.set(id, stop);
    }
    setStatuses(previous => {
      if (previous?.owner !== user || Object.keys(previous.users).every(id => visibleIds.has(id))) return previous;
      return { owner: user, users: Object.fromEntries(Object.entries(previous.users).filter(([id]) => visibleIds.has(id))) };
    });
  }, [db, user, wanted]);

  const update = useCallback(async (newMode: UserStatus) => {
    if (!user || !db) return;
    await savePresenceMode(db, user.uid, newMode);
  }, [db, user]);

  useEffect(() => {
    if (!db || !user) return;
    let session: ReturnType<typeof publishPresence> | undefined;
    let active = true;
    let pagePresent = true;
    let initial = true;
    const activity = trackPresenceActivity(() => { void session?.refresh(); });
    const leave = () => { pagePresent = false; void session?.close(); session = undefined; };
    let enabled = false;
    const start = () => {
      if (active && enabled && pagePresent && !session) session = publishPresence(db, user.uid, activity.available);
    };
    const resume = () => { pagePresent = true; start(); };
    const stopMode = observePresenceMode(db, user.uid, selected => {
      if (!active) return;
      if (!selected && initial && modeRef.current) {
        initial = false;
        void savePresenceMode(db, user.uid, modeRef.current).catch(() => undefined);
      }
      if (selected) {
        initial = false;
        setSharedMode({ owner: user, mode: selected });
      }
      enabled = Boolean(selected && selected !== 'offline');
      if (enabled) start();
      else { void session?.close(); session = undefined; }
    }, () => { enabled = false; void session?.close(); session = undefined; });
    stopPublishing.current = leave;
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', resume);
    return () => {
      active = false;
      leave();
      stopMode();
      stopPublishing.current = () => undefined;
      activity.stop();
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', resume);
    };
  }, [db, user]);

  const project = (users: Record<string, User>) => {
    if (!presenceUrl || !user) return users;
    return Object.fromEntries(Object.entries(users).map(([id, profile]) => {
      const status = id === user.uid
        ? (sharedMode?.owner === user ? sharedMode.mode : profile.status)
        : (statuses?.owner === user ? statuses.users[id] : undefined) ?? 'offline';
      return [id, status === profile.status ? profile : { ...profile, status }];
    }));
  };
  const close = useCallback(() => stopPublishing.current(), []);
  return { project, update, close };
}
