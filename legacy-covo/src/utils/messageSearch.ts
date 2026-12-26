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
