export const diagnosticCodes = {
  console: ['error', 'warn', 'assert', 'resource', 'csp-connect', 'csp-block', 'popup-policy', 'popup-failed'],
  javascript: ['exception', 'rejection', 'startup-request', 'startup-response', 'startup-modules', 'startup-workspace'],
  react: ['render-failed'],
  firestore: ['permission', 'quota', 'unavailable', 'other'],
  worker: ['permission', 'conflict', 'rate-limit', 'unavailable', 'network', 'other'],
  crypto: ['decrypt-failed', 'encrypt-failed'],
  storage: ['open-failed', 'read-failed', 'write-failed'],
  pwa: ['registration-failed'],
} as const;

export const diagnosticEnvironment = {
  os: ['ios-ipados', 'android', 'windows', 'macos', 'linux', 'other'],
  browser: ['edge', 'firefox', 'chrome', 'safari', 'other'],
  display: ['standalone', 'browser'],
  network: ['online', 'offline'],
} as const;

export const DIAGNOSTIC_MAX_BYTES = 8192;
export const DIAGNOSTIC_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
export const diagnosticFailureNames = [
  'AbortError', 'DataCloneError', 'Error', 'InvalidStateError', 'NetworkError', 'NotAllowedError', 'NotFoundError',
  'QuotaExceededError', 'ReferenceError', 'SecurityError', 'SyntaxError', 'TimeoutError', 'TypeError',
  'UnknownError', 'VersionError', 'FirebaseError', 'permission-denied', 'unavailable', 'deadline-exceeded',
  'auth/network-request-failed', 'auth/id-token-expired', 'auth/user-token-expired',
  'module-load', 'network-failed', 'indexeddb', 'web-locks', 'popup-policy', 'module-graph',
  'access', 'membership', 'decrypt-failed', 'signal timed out', 'load-timeout',
] as const;
export const diagnosticModule = /^(?:start|setup|next-push|workspace|operator|transport|app-[A-Z0-9]{8})\.js$/;
export type DiagnosticDetail = {
  failure?: (typeof diagnosticFailureNames)[number];
  status?: number;
  module?: string;
  line?: number;
  column?: number;
};
export type DiagnosticSource = keyof typeof diagnosticCodes;
export type DiagnosticEntry = { source: DiagnosticSource; code: string; firstMinute: string; lastMinute: string; count: number; detail?: DiagnosticDetail };
export type DiagnosticReport = {
  schema: 1;
  appVersion: string;
  environment: { [K in keyof typeof diagnosticEnvironment]: (typeof diagnosticEnvironment)[K][number] } & {
    indexedDbAvailable: boolean; serviceWorkerControlled: boolean;
  };
  errors: DiagnosticEntry[];
};
export type DiagnosticSubmission = { automatic?:true; id: string; report: DiagnosticReport };

function shape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function minute(value: unknown): number {
  if (typeof value !== 'string' || !/^20\d{2}-\d\d-\d\dT\d\d:\d\dZ$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) + 'Z' === value ? time : NaN;
}

function validDetail(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = Object.entries(value);
  return fields.length > 0 && fields.every(([key, detail]) => {
    if (key === 'failure') return (diagnosticFailureNames as readonly unknown[]).includes(detail);
    if (key === 'module') return typeof detail === 'string' && diagnosticModule.test(detail);
    if (key === 'status') return Number.isInteger(detail) && detail >= 400 && detail <= 599;
    return (key === 'line' || key === 'column') && Number.isInteger(detail) && detail >= 1 && detail <= 10_000_000;
  });
}

export function parseDiagnosticSubmission(value: unknown): DiagnosticSubmission | undefined {
  if (!(shape(value,['id','report']) || (shape(value,['id','report','automatic']) && value.automatic===true)) || typeof value.id !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id)) return;
  const report = value.report;
  if (!shape(report, ['schema', 'appVersion', 'environment', 'errors']) || report.schema !== 1
    || typeof report.appVersion !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(report.appVersion)
    || !Array.isArray(report.errors) || report.errors.length > 30) return;
  const env = report.environment;
  const labels = Object.entries(diagnosticEnvironment);
  if (!shape(env, [...Object.keys(diagnosticEnvironment), 'indexedDbAvailable', 'serviceWorkerControlled'])
    || labels.some(([key, values]) => !(values as readonly unknown[]).includes(env[key]))
    || typeof env.indexedDbAvailable !== 'boolean' || typeof env.serviceWorkerControlled !== 'boolean') return;
  const seen = new Set<string>();
  for (const entry of report.errors) {
    if (!(shape(entry, ['source', 'code', 'firstMinute', 'lastMinute', 'count']) ||
        (shape(entry, ['source', 'code', 'firstMinute', 'lastMinute', 'count', 'detail']) && validDetail(entry.detail)))
      || typeof entry.source !== 'string' || !Object.hasOwn(diagnosticCodes, entry.source)
      || typeof entry.code !== 'string' || !(diagnosticCodes[entry.source as DiagnosticSource] as readonly string[]).includes(entry.code)
      || typeof entry.count !== 'number' || !Number.isInteger(entry.count) || entry.count < 1 || entry.count > 9999) return;
    const span = minute(entry.lastMinute) - minute(entry.firstMinute);
    const key = entry.source + ':' + entry.code;
    if (!(span >= 0 && span < 30 * 60_000) || seen.has(key)) return;
    seen.add(key);
  }
  return value as DiagnosticSubmission;
}
