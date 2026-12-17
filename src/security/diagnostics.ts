import { version } from '../../package.json';

import { diagnosticCodes as allowed, type DiagnosticEntry, type DiagnosticReport, type DiagnosticSource } from './diagnosticSchema';
const minuteMs = 60_000;
const recentMinutes = 30;
const entries = new Map<string, { source: DiagnosticSource; code: string; lastMinute: number; minutes: Map<number, number> }>();
type Handler = (source: DiagnosticSource, code:string, minute:number)=>void;
const observers = new Set<Handler>();
export function observeDiagnostics(callback: Handler) {
  observers.add(callback);
  return () => { observers.delete(callback); };
}
let monitorInstalled = false;

export function recordDiagnostic<T extends DiagnosticSource>(source: T, code: (typeof allowed)[T][number], now = Date.now()) {
  if (!Object.hasOwn(allowed, source) || !(allowed[source] as readonly string[]).includes(code) || !Number.isFinite(now)) return;
  const minute = Math.floor(now / minuteMs);
  const key = source + ':' + code;
  let entry = entries.get(key);
  if (!entry) {
    entry = { source, code, lastMinute: minute, minutes: new Map() };
    entries.set(key, entry);
  } else if (entry.lastMinute !== minute) {
    for (const bucket of entry.minutes.keys()) {
      if (bucket > minute || minute - bucket >= recentMinutes) entry.minutes.delete(bucket);
    }
    entry.lastMinute = minute;
  }
  entry.minutes.set(minute, Math.min((entry.minutes.get(minute) ?? 0) + 1, 9999));
  for (const callback of observers) callback(source,code,minute);
}

export function clearDiagnostics() {
  entries.clear();
}

export function recordFirestoreDiagnostic(code: unknown) {
  recordDiagnostic('firestore', code === 'permission-denied' || code === 'unauthenticated' ? 'permission'
    : code === 'resource-exhausted' ? 'quota'
    : code === 'unavailable' || code === 'deadline-exceeded' ? 'unavailable' : 'other');
}

export function recordWorkerDiagnostic(status: number) {
  recordDiagnostic('worker', status === 401 || status === 403 ? 'permission' : status === 409 ? 'conflict'
    : status === 429 ? 'rate-limit' : status >= 500 ? 'unavailable' : 'other');
}

export async function fetchWithWorkerDiagnostics(input: string, init: RequestInit) {
  try {
    const response = await fetch(input, init);
    if (!response.ok) recordWorkerDiagnostic(response.status);
    return response;
  } catch (error) {
    if (!init.signal?.aborted || init.signal.reason?.name === 'TimeoutError') recordDiagnostic('worker', 'network');
    throw error;
  }
}

export function startDiagnostics() {
  if (monitorInstalled) return;
  monitorInstalled = true;
  window.addEventListener('error', (event:Event) => {
    if (event instanceof ErrorEvent) recordDiagnostic('javascript', 'exception');
    else if (event.target instanceof Element) recordDiagnostic('console','resource');
  },true);
  const originalAssert=console.assert;
  console.assert=(condition?:boolean,...args:unknown[])=>{
    if(!condition) recordDiagnostic('console','assert');
    Reflect.apply(originalAssert,console,[condition,...args]);
  };
  window.addEventListener('unhandledrejection', () => recordDiagnostic('javascript', 'rejection'));
  document.addEventListener('securitypolicyviolation', event => {
    recordDiagnostic('console',event.effectiveDirective === 'connect-src' ? 'csp-connect' : 'csp-block');
  });
  // Browser-generated DevTools warnings do not necessarily call console.warn.
  if (typeof ReportingObserver !== 'undefined') {
    try {
      new ReportingObserver(reports => {
        for (const report of reports) if (report.type === 'coop') recordDiagnostic('console','popup-policy');
      }, {types:['coop'],buffered:true}).observe();
    } catch { /* Reporting API is optional. */ }
  }
  const openerWarning = (value: unknown) => typeof value === 'string' && value.includes('Cross-Origin-Opener-Policy') && value.includes('window.closed');
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    recordDiagnostic('console',openerWarning(args[0])?'popup-policy':'warn');
    originalWarn.apply(console,args);
  };
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    recordDiagnostic('console', openerWarning(args[0]) ? 'popup-policy' : 'error');
    originalError.apply(console, args);
  };
}

function toMinute(minute: number) { return new Date(minute * minuteMs).toISOString().slice(0, 16) + 'Z'; }

export function createDiagnosticReport(browser = navigator, now = Date.now()): DiagnosticReport {
  const agent = browser.userAgent;
  const os = /iPad|iPhone|iPod/.test(agent) || (agent.includes('Macintosh') && browser.maxTouchPoints > 1) ? 'ios-ipados'
    : agent.includes('Android') ? 'android' : agent.includes('Windows') ? 'windows' : agent.includes('Macintosh') ? 'macos'
    : agent.includes('Linux') ? 'linux' : 'other';
  const family = /Edg(?:A|iOS)?\//.test(agent) ? 'edge' : /(?:Firefox|FxiOS)\//.test(agent) ? 'firefox'
    : /(?:Chrome|CriOS|Chromium)\//.test(agent) ? 'chrome' : /Safari\//.test(agent) ? 'safari' : 'other';
  const standalone = (browser as Navigator & { standalone?: boolean }).standalone === true
    || matchMedia('(display-mode: standalone)').matches;
  const minute = Math.floor(now / minuteMs);
  const errors = [...entries.values()].flatMap<DiagnosticEntry>(({ source, code, minutes }) => {
    const recent = [...minutes].filter(([bucket]) => minute >= bucket && minute - bucket < recentMinutes);
    if (!recent.length) return [];
    const times = recent.map(([bucket]) => bucket);
    return [{ source, code, firstMinute: toMinute(Math.min(...times)), lastMinute: toMinute(Math.max(...times)),
      count: Math.min(recent.reduce((sum, [, count]) => sum + count, 0), 9999) }];
  }).sort((a, b) => b.lastMinute.localeCompare(a.lastMinute));
  return {
    schema: 1,
    appVersion: version,
    environment: { os, browser: family, display: standalone ? 'standalone' : 'browser',
      network: browser.onLine ? 'online' : 'offline', indexedDbAvailable: typeof indexedDB !== 'undefined',
      serviceWorkerControlled: !!browser.serviceWorker?.controller },
    errors,
  };
}
