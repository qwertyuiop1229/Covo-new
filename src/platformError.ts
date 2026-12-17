export class PlatformControlError extends Error {
  constructor(readonly status: number, readonly code?: string) { super(code ?? 'Security request failed'); }
}

