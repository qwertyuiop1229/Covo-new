export function isAccountUnavailable(value: { mode?: unknown; until?: unknown } | undefined, at: number) {
  if (!value) return false;
  if (value.mode === 'suspended') return typeof value.until !== 'number' || value.until > at;
  return value.mode !== 'active';
}

