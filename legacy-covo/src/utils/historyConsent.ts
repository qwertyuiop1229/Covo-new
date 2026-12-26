import { decodeSecureMessageAction, readSecureMessageActions } from './secureMessageActions';

export type HistoryQueue = { historyCandidates?: [string, number][] };
type Entry = { id: string; text: string; delivery?: string; confirmedAt?: number };
export type HistorySubmit = (ids: string[]) => Promise<void>;

// Keep only ids and server times in the encrypted local store. A record must
// leave the display cache AND have at least 100 newer visible posts here.
export function rememberHistory<T extends Entry>(state: HistoryQueue, before: T[], after: T[],
  author: (line: T) => string, hidden?: string[], pending?: string) {
  if (before === after && !state.historyCandidates?.length) return false;
  const saved = new Map(state.historyCandidates);
  const kept = new Set(after.map(line => line.id));
  if (before.length > after.length) {
    const { messages, pins } = readSecureMessageActions(before, author, hidden);
    const visible = messages.filter(line => !line.delivery && line.id !== pending && line.confirmedAt);
    const recent = visible.slice(-100);
    const oldest = Math.min(...recent.map(line => line.confirmedAt!));
    for (const item of visible.slice(0, -100)) {
      if (!kept.has(item.id) && !pins.has(item.id) && item.confirmedAt! < oldest)
        saved.set(item.id, item.confirmedAt!);
    }
  }
  // A later reference may arrive on another page while catching up.
  for (const line of before) {
    const action = decodeSecureMessageAction(line.text);
    if (action && (action.type === 'reply' || action.type === 'retract' || action.type === 'pin' && action.on)) saved.delete(action.target);
  }
  for (const id of hidden ?? []) saved.delete(id);
  const entries = [...saved].slice(-2048);
  if (entries.length === (state.historyCandidates?.length ?? 0)
    && entries.every(([id], i) => state.historyCandidates?.[i][0] === id)) return false;
  state.historyCandidates = entries;
  return true;
}

// No timer. A failed request may retry on the next foreground sync only.
export function historySender(submit: HistorySubmit | undefined, acknowledge: (done: string[]) => Promise<void>) {
  let busy = false;
  let next = 0;
  return (state: HistoryQueue) => {
    if (!submit || busy || !state.historyCandidates?.length || Date.now() < next || document.hidden || !navigator.onLine) return;
    const cutoff = Date.now() - 604800000;
    const batch = state.historyCandidates.filter(([, time]) => time <= cutoff).slice(0, 24).map(([id]) => id);
    if (!batch.length) return;
    busy = true;
    void Promise.resolve().then(() => submit(batch)).then(() => acknowledge(batch)).catch(() => {
      next = Date.now() + 300000;
    }).finally(() => { busy = false; });
  };
}
