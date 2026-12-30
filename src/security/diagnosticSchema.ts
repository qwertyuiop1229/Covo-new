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
export function scrubDiagnosticText(text:string){
 return text.slice(0,1000)
  // Redact the whole field, including compound names such as client_secret_value.
  .replace(/\b[\w-]*(?:authorization|bearer|password|passphrase|token|secret|cookie|credential|private[ _-]?key|recovery[ _-]?code)(?=\b|_)[^;]*/gi,'[非表示]')
  .replace(/(?:https?|blob|file|data):[^\s)]+/gi,'[URL]')
  .replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi,'[メール]')
  .replace(/(?:[A-Z]:\\|\/(?:Users|home)\/)[^\s)]+/gi,'[パス]')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b|\b[A-Za-z0-9_+/=-]{24,}\b/g,'[識別子]')
  .replace(/"[^"]*"|'[^']*'|\x60[^\x60]*\x60|\{.*\}/g,'[値]')
  .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+/g,' ')
  .trim().slice(0,240).trimEnd();
}
export const diagnosticLevels=['debug','log','info','warn','error'] as const;
export type DiagnosticLog={level:(typeof diagnosticLevels)[number]; text:string};
export type DiagnosticDetail = {
  message?: string;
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
  logs?: DiagnosticLog[];
};
export type DiagnosticSubmission = { automatic?:true; includeErrors?:true; id: string; report: DiagnosticReport };

// Automatic reports only include recognized technical messages.
export function diagnosticMessage(source:string,code:string,message?:string){
 if(!message||!['console','javascript'].includes(source))return;
 const clean=scrubDiagnosticText(message);
 if(/^(?:(?:Uncaught |Uncaught \(in promise\) )?(?:TypeError|RangeError|Error|SyntaxError|ReferenceError|DOMException): )?(?:Failed to fetch|Load failed|Network request failed|NetworkError when attempting to fetch resource\.?|Maximum call stack size exceeded|Invalid time value|Unexpected end of JSON input|Cannot read properties of (?:undefined|null)(?: \(reading \[値\]\))?|ResizeObserver loop (?:limit exceeded|completed with undelivered notifications\.)|Missing or insufficient permissions\.?|The operation was aborted\.?|HTTP [45]\d\d(?: Forbidden| Unauthorized| Not Found| Internal Server Error)?)$/i.test(clean))return clean;
 if(code==='popup-policy'||clean.includes('Cross-Origin-Opener-Policy'))return 'Cross-Origin-Opener-Policy policy would block the window.closed call.';
 const http=clean.match(/(?:^|\s)(?:HTTP(?:\/\d(?:\.\d)?)?|POST|GET|PUT|DELETE|status(?: code)?|Failed to load resource: the server responded with a status of)\s*:?\s*(?:\[URL\]\s*)?([45]\d\d)\b/i);
 if(http)return 'HTTP '+http[1];
 const error=clean.match(/\b(?:TypeError|RangeError|ReferenceError|SyntaxError|QuotaExceededError|AbortError|SecurityError|InvalidStateError|NetworkError|DataCloneError|NotAllowedError|NotFoundError|TimeoutError|OperationError|NotSupportedError|permission-denied|resource-exhausted|auth\/[a-z-]{3,40})\b/);
 if(error&&!error[0].startsWith('auth/'))return error[0];
 return diagnosticFailureNames.find(name=>name===clean);
}
export function diagnosticKey(source:string,code:string,detail?:DiagnosticDetail){
 return JSON.stringify([source,code,diagnosticMessage(source,code,detail?.message),detail?.failure,detail?.status]);
}
export function diagnosticTransportReport(report: DiagnosticReport,includeErrors=false): DiagnosticReport {
  // Free text is opt-in for the exact preview a person submits. Never include general logs.
  if(includeErrors){
    const errors=report.errors.map(e=>{
      const message=e.detail?.message;
      return message?{...e,detail:{...e.detail,message:scrubDiagnosticText(message)}}:e;
    });
    return {schema:1,appVersion:report.appVersion,environment:report.environment,errors};
  }
  const { logs, errors, ...summary } = report;
  return { ...summary, errors: errors.map(({ detail, ...entry }) => {
    if (!detail) return entry;
    const { message, ...metadata } = detail;
    const safe=diagnosticMessage(entry.source,entry.code,message);
    return safe?{...entry,detail:{...metadata,message:safe}}:Object.keys(metadata).length ? { ...entry, detail: metadata } : entry;
  }) };
}

export function limitDiagnosticReport(report:DiagnosticReport):DiagnosticReport {
 const {logs,...rest}=report;
 const limited={...rest,errors:[...report.errors],...(logs?.length?{logs:[...logs]}:{})};
 const encoder=new TextEncoder();
 while(encoder.encode(JSON.stringify(limited)).length>DIAGNOSTIC_MAX_BYTES-100){
  if(limited.logs?.length)limited.logs.shift();
  else if(limited.errors.length>1)limited.errors.pop();
  else break;
 }
 return limited;
}

function shape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function minute(value: unknown): number {
  if (typeof value !== 'string' || !/^20\d{2}-\d\d-\d\dT\d\d:\d\dZ$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16) + 'Z' === value ? time : NaN;
}

function validText(value:unknown){
 return typeof value==='string'&&value.length>0&&value.length<=240&&scrubDiagnosticText(value)===value;
}

function validDetail(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = Object.entries(value);
  return fields.length > 0 && fields.every(([key, detail]) => {
    if (key === 'message') return validText(detail);
    if (key === 'failure') return (diagnosticFailureNames as readonly unknown[]).includes(detail);
    if (key === 'module') return typeof detail === 'string' && diagnosticModule.test(detail);
    if (key === 'status') return Number.isInteger(detail) && detail >= 400 && detail <= 599;
    return (key === 'line' || key === 'column') && Number.isInteger(detail) && detail >= 1 && detail <= 10_000_000;
  });
}

export function parseDiagnosticSubmission(value: unknown): DiagnosticSubmission | undefined {
  if (!(shape(value,['id','report']) || (shape(value,['id','report','includeErrors']) && value.includeErrors===true) || (shape(value,['id','report','automatic']) && value.automatic===true)) || typeof value.id !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.id)) return;
  const report = value.report;
  const fields=['schema', 'appVersion', 'environment', 'errors'];
  if (!(shape(report,fields)||shape(report,[...fields,'logs'])) || report.schema !== 1
    || typeof report.appVersion !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(report.appVersion)
    || !Array.isArray(report.errors) || report.errors.length > 30) return;
  if(report.logs!==undefined&&(!Array.isArray(report.logs)||report.logs.length>12||
   report.logs.some(log=>!shape(log,['level','text'])||!(diagnosticLevels as readonly unknown[]).includes(log.level)||!validText(log.text))))return;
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
    const key = diagnosticKey(entry.source as string,entry.code as string,entry.detail as DiagnosticDetail);
    if (!(span >= 0 && span < 30 * 60_000) || seen.has(key)) return;
    seen.add(key);
  }
  return value as DiagnosticSubmission;
}
