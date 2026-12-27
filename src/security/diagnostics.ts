import { version } from '../../package.json';

import { diagnosticCodes as allowed, diagnosticFailureNames, diagnosticModule, type DiagnosticDetail, type DiagnosticEntry, type DiagnosticReport, type DiagnosticSource } from './diagnosticSchema';
const minuteMs = 60_000;
const recentMinutes = 30;
const entries = new Map<string, { source: DiagnosticSource; code: string; lastMinute: number; minutes: Map<number, number>; detail?: DiagnosticDetail }>();
type Handler = (source: DiagnosticSource, code:string, minute:number, detail?:DiagnosticDetail)=>void;
const observers = new Set<Handler>();
export function observeDiagnostics(callback: Handler) {
  observers.add(callback);
  return () => { observers.delete(callback); };
}
let monitorInstalled = false;
const moduleNames = new Map<string,string>();

export function nameDiagnosticModule(url:string,name:string) {
  if(!diagnosticModule.test(name))return;
  if(moduleNames.size>=128)moduleNames.delete(moduleNames.keys().next().value!);
  moduleNames.set(url,name);
}

export function recordDiagnostic<T extends DiagnosticSource>(source: T, code: (typeof allowed)[T][number], now = Date.now(), detail?:DiagnosticDetail) {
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
  if(detail)entry.detail=detail;
  for (const callback of observers) callback(source,code,minute,detail);
}

export function clearDiagnostics() {
  entries.clear();
}

export function recordFirestoreDiagnostic(code: unknown, detail?:DiagnosticDetail) {
  recordDiagnostic('firestore', code === 'permission-denied' || code === 'unauthenticated' ? 'permission'
    : code === 'resource-exhausted' ? 'quota'
    : code === 'unavailable' || code === 'deadline-exceeded' ? 'unavailable' : 'other',Date.now(),detail);
}

export function recordWorkerDiagnostic(status: number) {
  recordDiagnostic('worker', status === 401 || status === 403 ? 'permission' : status === 409 ? 'conflict'
    : status === 429 ? 'rate-limit' : status >= 500 ? 'unavailable' : 'other',Date.now(),
    status>=400&&status<=599?{status}:undefined);
}

export function describeDiagnostic(value:unknown, status?:number, file?:string, line?:number, column?:number):DiagnosticDetail|undefined {
  const error=value instanceof Error||value instanceof DOMException?value:undefined;
  const code=(error as (Error&{code?:unknown})|undefined)?.code;
  const msg=error?.message??(typeof value==='string'?value.slice(0,400):'');
  const clue=/Cross-Origin-Opener-Policy/.test(msg)?'popup-policy'
    : /dynamically imported module|module script|Importing a module script/i.test(msg)?'module-load'
    : /IndexedDB|IDBDatabase|IDBTransaction/i.test(msg)?'indexeddb'
    : /navigator\.locks|Web Locks/i.test(msg)?'web-locks'
    : /Load failed|Failed to fetch|NetworkError/i.test(msg)?'network-failed'
    : /^(module graph|module dependency|missing entry module)$/.test(msg)?'module-graph':undefined;
  const failure=diagnosticFailureNames.find(name=>name===code)
    ?? clue ?? diagnosticFailureNames.find(name=>name===msg) ?? diagnosticFailureNames.find(name=>name===error?.name);
  const result:DiagnosticDetail={};
  if(failure)result.failure=failure;
  if(status&&Number.isInteger(status)&&status>=400&&status<=599)result.status=status;
  const ownStack=typeof error?.stack==='string'?error.stack.split('\n').slice(0,12)
    .map(s=>s.match(/((?:blob:)?https?:\/\/[^\s()]+\/[^/\s():]+):(\d+):(\d+)/))
    .find(s=>s?.[1]&&(s[1].startsWith(location.origin+'/')||moduleNames.has(s[1]))):undefined;
  try{
    const url=new URL(file||ownStack?.[1]||'',location.origin);
    const name=moduleNames.get(url.href)??url.pathname.slice(1);
    if(url.origin===location.origin&&diagnosticModule.test(name)){
      result.module=name;
      const row=line||Number(ownStack?.[2]),col=column||Number(ownStack?.[3]);
      if(Number.isInteger(row)&&row>0&&row<=10_000_000)result.line=row;
      if(Number.isInteger(col)&&col>0&&col<=10_000_000)result.column=col;
    }
  }catch{ /* Filenames from extensions and opaque frames are ignored. */ }
  return Object.keys(result).length?result:undefined;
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
    if (event instanceof ErrorEvent) recordDiagnostic('javascript', 'exception',Date.now(),describeDiagnostic(event.error,undefined,event.filename,event.lineno,event.colno));
    else if (event.target instanceof Element) recordDiagnostic('console','resource',Date.now(),describeDiagnostic(undefined,undefined,event.target.getAttribute('src')??undefined));
  },true);
  const originalAssert=console.assert;
  console.assert=(condition?:boolean,...args:unknown[])=>{
    if(!condition) recordDiagnostic('console','assert',Date.now(),describeDiagnostic(args[0]));
    Reflect.apply(originalAssert,console,[condition,...args]);
  };
  window.addEventListener('unhandledrejection', event => recordDiagnostic('javascript', 'rejection',Date.now(),describeDiagnostic(event.reason)));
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
  const consoleDetail=(args:unknown[])=>{
    for(const argument of args.slice(0,4)){
      const detail=describeDiagnostic(argument);
      if(detail)return detail;
    }
  };
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    recordDiagnostic('console',openerWarning(args[0])?'popup-policy':'warn',Date.now(),consoleDetail(args));
    originalWarn.apply(console,args);
  };
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    recordDiagnostic('console', openerWarning(args[0]) ? 'popup-policy' : 'error',Date.now(),consoleDetail(args));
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
  const errors = [...entries.values()].flatMap<DiagnosticEntry>(({ source, code, minutes, detail }) => {
    const recent = [...minutes].filter(([bucket]) => minute >= bucket && minute - bucket < recentMinutes);
    if (!recent.length) return [];
    const times = recent.map(([bucket]) => bucket);
    return [{ source, code, firstMinute: toMinute(Math.min(...times)), lastMinute: toMinute(Math.max(...times)),
      count: Math.min(recent.reduce((sum, [, count]) => sum + count, 0), 9999),...(detail?{detail}:{}) }];
  }).sort((a, b) => b.lastMinute.localeCompare(a.lastMinute)).slice(0,30);
  return {
    schema: 1,
    appVersion: version,
    environment: { os, browser: family, display: standalone ? 'standalone' : 'browser',
      network: browser.onLine ? 'online' : 'offline', indexedDbAvailable: typeof indexedDB !== 'undefined',
      serviceWorkerControlled: !!browser.serviceWorker?.controller },
    errors,
  };
}
