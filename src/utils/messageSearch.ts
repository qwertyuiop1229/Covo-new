export function searchDecryptedMessages<T extends { text: string }>(messages: readonly T[], query: string): T[] {
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const phrase = terms.join(' ');
  const exact: T[] = [];
  const others: T[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    const normalized = message.text.normalize('NFKC').toLowerCase();
    if (normalized.trim().replace(/\s+/g, ' ') === phrase) exact.push(message);
    else if (terms.every((term) => normalized.includes(term))) others.push(message);
  }
  return exact.concat(others);
}

export function searchMessagePage<T>(messages: readonly T[], query: string, limit: number, text: (message:T)=>string) {
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const phrase = terms.join(' ');
  const exact:T[] = [];
  const partial:T[] = [];
  let count = 0;
  if (terms.length) for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    const normalized = text(message).normalize('NFKC').toLowerCase();
    if (!terms.every(term => normalized.includes(term))) continue;
    count++;
    if (normalized.trim().replace(/\s+/g, ' ') === phrase) {
      if (exact.length < limit) exact.push(message);
      if (exact.length + partial.length > limit) partial.pop();
    } else if (exact.length + partial.length < limit) partial.push(message);
  }
  return {count, matches:exact.concat(partial)};
}
