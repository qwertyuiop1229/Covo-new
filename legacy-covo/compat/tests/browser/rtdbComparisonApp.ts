import { initializeApp } from 'firebase/app';
import { connectDatabaseEmulator, getDatabase, goOffline, goOnline, onDisconnect, onValue, ref, remove, set } from 'firebase/database';

const params = new URLSearchParams(location.search);
const uid = params.get('uid')!;
const device = params.get('device')!;
const projectId = params.get('project')!;
const port = Number(params.get('port'));
if (location.hostname !== '127.0.0.1' || !projectId.startsWith('demo-') || !port) throw new Error('Local emulator required');
const db = getDatabase(initializeApp({ projectId, databaseURL: 'https://' + projectId + '.firebaseio.com' }));
connectDatabaseEmulator(db, '127.0.0.1', port, { mockUserToken: { sub: uid, email_verified: true, covoDevice: device } });

const output = (name: string, value: string) => { document.getElementById(name)!.textContent = value; };
const ready = document.getElementById('connected')!;
onValue(ref(db, '.info/connected'), (snapshot) => { ready.textContent = snapshot.val() === true ? 'online' : 'offline'; });
const watch = new Map<string, () => void>();
let typingTimer: number | undefined;

export const probe = {
  async presence(session: string) {
    const connection = ref(db, 'presence/' + uid + '/' + session);
    await onDisconnect(connection).remove();
    await set(connection, true);
  },
  async typing(session: string, duration: number) {
    const path = ref(db, 'typing/qa/' + uid + '/' + session);
    await onDisconnect(path).remove();
    await set(path, Date.now() + duration);
  },
  stopTyping(session: string) { return remove(ref(db, 'typing/qa/' + uid + '/' + session)); },
  observe(name: 'presence' | 'typing' | 'wake') {
    const path = { presence: 'presence/Alice', typing: 'typing/qa', wake: 'wake/' + uid + '/' + device }[name];
    watch.get(name)?.();
    watch.set(name, onValue(ref(db, path), (snapshot) => {
      if (name === 'presence') { output(name, String(snapshot.size)); return; }
      if (name === 'wake') { output(name, String(snapshot.val() ?? 'none')); return; }
      // Expiry is a local presentation update, so it can clear even during a disconnection.
      const expires = Math.max(0, ...Object.values(snapshot.val()?.Alice ?? {}).map(Number));
      window.clearTimeout(typingTimer);
      output(name, expires > Date.now() ? 'typing' : 'quiet');
      if (expires > Date.now()) typingTimer = window.setTimeout(() => output(name, 'quiet'), expires - Date.now());
    }, () => {
      if (name === 'typing') window.clearTimeout(typingTimer);
      output(name, 'denied');
    }));
  },
  stop(name: string) {
    watch.get(name)?.();
    watch.delete(name);
    if (name === 'typing') window.clearTimeout(typingTimer);
  },
  async write(path: string, value: unknown) {
    try { await set(ref(db, path), value); return 'allowed'; }
    catch { return 'denied'; }
  },
  offline() { goOffline(db); },
  online() { goOnline(db); },
};

Object.assign(window, { rtdbProbe: probe });
