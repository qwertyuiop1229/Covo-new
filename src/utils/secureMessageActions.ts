const prefix = 'COVO-MESSAGE/1\n';
const messageId = /^[0-9a-f-]{36}$/;
export const replyTextLimit = 1900;
export const reactionChoices = ['👍', '❤️', '😂', '🎉', '👀', '🔥', '😀', '😎', '🤔', '👏', '🙌', '✨', '🐱', '🚀'] as const;

type Action =
  | { type: 'reply'; target: string; text: string }
  | { type: 'retract'; target: string }
  | { type: 'pin'; target: string; on: boolean }
  | { type: 'reaction'; target: string; emoji: string; on: boolean };

export function encodeSecureMessageAction(action: Action) {
  if (action.type === 'reply') return prefix + JSON.stringify([action.type, action.target]) + '\n' + action.text;
  if (action.type === 'retract') return prefix + JSON.stringify([action.type, action.target]);
  return prefix + JSON.stringify([action.type, action.target, action.on, action.type === 'reaction' ? action.emoji : null]);
}

export function decodeSecureMessageAction(text: string): Action | undefined {
  if (!text.startsWith(prefix)) return;
  try {
    const end = text.indexOf('\n', prefix.length);
    const encoded = end < 0 ? text.slice(prefix.length) : text.slice(prefix.length, end);
    const value: unknown = JSON.parse(encoded);
    if (!Array.isArray(value) || typeof value[1] !== 'string' || !messageId.test(value[1])) return;
    const [type, target, on, emoji] = value;
    if (type === 'retract' && value.length === 2 && end < 0) return { type, target };
    if (type === 'reply' && value.length === 2 && end >= 0) {
      const body = text.slice(end + 1);
      if (body.trim() && body.length <= replyTextLimit) return { type, target, text: body };
    }
    if (value.length !== 4 || end >= 0 || typeof on !== 'boolean') return;
    if (type === 'pin' && emoji === null) return { type, target, on };
    if (type === 'reaction' && reactionChoices.some((choice) => choice === emoji)) return { type, target, emoji, on };
  } catch { /* Preserve older plain text that coincidentally begins with the protocol prefix. */ }
}

export function readSecureMessageActions<T extends { id: string; text: string; delivery?: string }>(
  lines: readonly T[], author: (line: T) => string, moderated?: readonly string[], optimistic?: T,
) {
  const messages: Array<T & { replyTo?: string }> = [];
  const pins = new Map<string, string>();
  const reactions = new Map<string, Map<string, Set<string>>>();
  const retractions = new Map<string, Set<string>>();
  const events = optimistic && !lines.some((line) => line.id === optimistic.id && !line.delivery) ? [...lines, optimistic] : lines;
  for (const line of events) {
    const action = decodeSecureMessageAction(line.text);
    if (!action || action.type === 'reply') {
      messages.push(action?.type === 'reply' ? { ...line, text: action.text, replyTo: action.target } : line);
      continue;
    }
    if (line.delivery) continue;
    if (action.type === 'retract') {
      const senders = retractions.get(action.target) ?? new Set<string>();
      senders.add(author(line));
      retractions.set(action.target, senders);
    } else if (action.type === 'pin') {
      pins.delete(action.target);
      if (action.on) pins.set(action.target, author(line));
    } else {
      const byEmoji = reactions.get(action.target) ?? new Map<string, Set<string>>();
      const users = byEmoji.get(action.emoji) ?? new Set<string>();
      if (action.on) users.add(author(line));
      else users.delete(author(line));
      if (users.size) byEmoji.set(action.emoji, users);
      else byEmoji.delete(action.emoji);
      if (byEmoji.size) reactions.set(action.target, byEmoji);
      else reactions.delete(action.target);
    }
  }
  const removed = new Set(moderated);
  const visible = messages.filter((line) => {
    if (!removed.has(line.id) && !retractions.get(line.id)?.has(author(line))) return true;
    removed.add(line.id);
    return false;
  });
  for (const id of removed) {
    pins.delete(id);
    reactions.delete(id);
  }
  return { messages: visible, pins, reactions, removed };
}

export function notifyForMessage(text:string){
  const action=decodeSecureMessageAction(text);
  return !action || action.type==='reply';
}
