import { decodeSecureMessageAction, readSecureMessageActions } from './secureMessageActions';

const recent = 200;
const contextLimit = 100;

// Only compact a synchronized local cache. Never remove transport events,
// cursors or ratchet state. Unknown ages and incomplete sync stay untouched.
export function expireLocalPosts<T extends { id: string; text: string; delivery?: string; confirmedAt?: number }>(
  lines: T[], author: (line: T) => string, hidden: readonly string[] | undefined, now = Date.now(),
): T[] {
  const cutoff = now - 7 * 86400000;
  if (lines.length <= 100 || !lines.some(item => item.confirmedAt && item.confirmedAt <= cutoff)) return lines;
  const { messages, pins } = readSecureMessageActions(lines, author, hidden);
  const visible = messages.filter(item => !item.delivery);
  const protectedIds = new Set(pins.keys());
  for (const item of messages) if (item.replyTo) protectedIds.add(item.replyTo);
  const expired = new Set<string>();
  for (let i = 0; i < visible.length - 100; i++) {
    const item = visible[i];
    const at = item.confirmedAt;
    if (at && Number.isSafeInteger(at) && at > 0 && at <= cutoff && !protectedIds.has(item.id)) expired.add(item.id);
  }
  if (!expired.size) return lines;
  return lines.filter(item => {
    if (expired.has(item.id)) return false;
    const action = decodeSecureMessageAction(item.text);
    return !action || action.type === 'reply' || action.type === 'retract' || !expired.has(action.target);
  });
}


// Local encrypted display cache only. Never use this window to authorize deletion.
export function trimSecureHistory<T extends { id: string; text: string; delivery?: string }>(
  lines: T[], author: (line: T) => string, options: {
    pending?: string; hidden?: readonly string[]; queued?: readonly T[];
  } = {},
): T[] {
  const boundary = lines.length - recent;
  if (boundary <= 0) return lines;
  const { pending, hidden, queued } = options;
  // Avoid building relationship maps for ordinary text-only pages.
  if (!queued?.length && !lines.some((line) => line.text.startsWith('COVO-MESSAGE/'))) {
    const tail = lines.slice(boundary);
    const outgoing = pending && lines.findIndex((line) => line.id === pending);
    if (typeof outgoing === 'number' && outgoing >= 0 && outgoing < boundary) tail.unshift(lines[outgoing]);
    return tail;
  }
  const keep = new Set<number>();
  const messages = new Map<string, number>();
  const parents = new Map<number, string>();
  const pins = new Map<string, number>();
  const removed = new Set(hidden);
  const retracts = new Map<string, Map<string, number>>();
  const reactions = new Map<string, { target: string; index: number }>();
  const wanted: string[] = [];

  for (const line of queued ?? []) {
    const action = decodeSecureMessageAction(line.text);
    if (action) wanted.push(action.target);
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const action = decodeSecureMessageAction(line.text);
    if (line.id === pending) {
      if (i < boundary) keep.add(i);
      if (action) wanted.push(action.target);
    }
    if (!action || action.type === 'reply') {
      messages.set(line.id, i);
      if (action) parents.set(i, action.target);
      continue;
    }
    if (line.delivery || line.id === pending) continue;
    const target = action.target;
    if (action.type === 'pin') {
      pins.delete(target);
      if (action.on) pins.set(target, i);
    } else if (action.type === 'retract') {
      const senders = retracts.get(target) ?? new Map<string, number>();
      senders.set(author(line), i);
      retracts.set(target, senders);
    } else {
      const key = JSON.stringify([target, author(line), action.emoji]);
      reactions.delete(key);
      if (action.on) reactions.set(key, { target, index: i });
    }
  }

  for (const [id, senders] of retracts) {
    const index = messages.get(id);
    if (index === undefined) continue;
    const event = senders.get(author(lines[index]));
    if (event === undefined) continue;
    removed.add(id);
    // An out-of-order withdrawal must never fall out before its message.
    if (index >= boundary && event < boundary) keep.add(event);
  }
  // Reactions and other control records are not posts. Preserve the newest
  // 100 confirmed visible posts even when a burst of actions fills the tail.
  let posts = 0;
  for (let i = lines.length - 1; i >= 0 && posts < 100; i--) {
    const line = lines[i];
    if (line.delivery || line.id === pending || removed.has(line.id) || messages.get(line.id) !== i) continue;
    posts++;
    if (i < boundary) keep.add(i);
  }
  let remaining = contextLimit;
  for (const [id, event] of [...pins].reverse()) {
    const index = messages.get(id);
    if (index === undefined || removed.has(id)) continue;
    const cost = Number(index < boundary && !keep.has(index)) + Number(event < boundary);
    if (cost > remaining) continue;
    remaining -= cost;
    if (index < boundary) keep.add(index);
    if (event < boundary) keep.add(event);
  }
  for (const [index, target] of [...parents].reverse()) {
    if ((index >= boundary || keep.has(index)) && !removed.has(lines[index].id)) wanted.push(target);
  }
  // Visit each ancestor at most once, even for cyclic reply references.
  for (const id of wanted) {
    if (!remaining) break;
    const index = messages.get(id);
    if (index === undefined || index >= boundary || keep.has(index) || removed.has(id)) continue;
    keep.add(index);
    remaining--;
    const parent = parents.get(index);
    if (parent) wanted.push(parent);
  }
  for (const { target, index } of [...reactions.values()].reverse()) {
    if (!remaining) break;
    const message = messages.get(target);
    if (index >= boundary || message === undefined || removed.has(target)) continue;
    if (message >= boundary || keep.has(message)) {
      keep.add(index);
      remaining--;
    }
  }
  return keep.size ? lines.filter((_, i) => i >= boundary || keep.has(i)) : lines.slice(boundary);
}
