import { withRequestDeadline } from '../services/requestDeadline';
import { createDiagnosticReport, observeDiagnostics } from './diagnostics';
import { DIAGNOSTIC_RETENTION_MS,diagnosticKey,diagnosticTransportReport,limitDiagnosticReport,parseDiagnosticSubmission,type DiagnosticEntry, type DiagnosticSubmission } from './diagnosticSchema';

const key = (uid:string) => 'covo:auto-diagnostic:' + uid;
const changed = 'covo:diagnostic-preference';
export function enabled(uid:string) {
  try { return localStorage.getItem(key(uid)) !== '0'; } catch { return false; }
}
export function setEnabled(uid:string, value:boolean) {
  try { localStorage.setItem(key(uid),value?'1':'0'); } catch { return false; }
  window.dispatchEvent(new Event(changed));
  return true;
}

export function watchReports(uid:string, send:(value:DiagnosticSubmission, signal:AbortSignal)=>Promise<unknown>, requiredDevice?:string) {
  let closed=false;
  let timer:number|undefined;
  let due=Infinity;
  let active:AbortController|undefined;
  let retry:DiagnosticSubmission|undefined;
  let retryAfter=0;
  let lastSent=0;
  let failures=0;
  const pending=new Map<string,DiagnosticEntry>();
  const seen=new Set<string>();
  const outbox=requiredDevice?'covo:diagnostic-outbox:'+uid+':'+requiredDevice:undefined;
  const sharing=()=>!!requiredDevice||enabled(uid);
  const allowed=()=>!closed && sharing() && navigator.onLine;
  if(outbox)try{
    const saved=parseDiagnosticSubmission(JSON.parse(sessionStorage.getItem(outbox)??'null'));
    if(saved?.automatic){
      retry={...saved,report:diagnosticTransportReport(saved.report)};
      persist(retry);
    }
  }catch{ /* Storage can be unavailable in a private session. */ }
  function persist(batch:DiagnosticSubmission|undefined) {
    if(!outbox)return;
    try{
      if(batch)sessionStorage.setItem(outbox,JSON.stringify(batch));
      else sessionStorage.removeItem(outbox);
    }catch{ /* The in-memory queue can still send. */ }
  }
  const batchFromPending=():DiagnosticSubmission=>({automatic:true,id:crypto.randomUUID(),
    report:limitDiagnosticReport(diagnosticTransportReport({...createDiagnosticReport(),errors:[...pending.values()].slice(0,30)}))});
  function cancel() {
    window.clearTimeout(timer);
    timer=undefined;
    due=Infinity;
  }
  function reset(){
    cancel(); active?.abort(); pending.clear(); retry=undefined; seen.clear();
  }
  function schedule(wait:number) {
    if(active || closed || (!pending.size && !retry)) return;
    const next=Math.max(Date.now()+wait,retryAfter);
    if(next>=due || !allowed()) return;
    cancel();
    due=next;
    timer=window.setTimeout(flush,Math.max(0,next-Date.now()));
  }
  function flush(){
    cancel();
    if (!allowed() || active || (!retry && !pending.size)) return;
    void submit();
  }
  async function submit(){
    if(!allowed() || active || Date.now()<retryAfter) return;
    // Keep retries byte-identical. Discard expired batches rather than changing a used ID.
    const minute=Math.floor(Date.now()/60000);
    const expired=(entry:DiagnosticEntry)=>{
      const age=minute-Date.parse(entry.firstMinute)/60000;
      return age<0 || age>=(outbox?DIAGNOSTIC_RETENTION_MS/60000:30);
    };
    if(retry?.report.errors.some(expired)) retry=undefined;
    for(const [type,entry] of pending) if(expired(entry)) {
      const recent=createDiagnosticReport().errors.find(e=>diagnosticKey(e.source,e.code,e.detail)===type);
      if(recent) pending.set(type,recent);
      else pending.delete(type);
    }
    if(!retry && !pending.size){persist(undefined);return}
    const batch=retry ?? batchFromPending();
    if(!retry)for(const entry of batch.report.errors)pending.delete(diagnosticKey(entry.source,entry.code,entry.detail));
    retry=undefined;
    const controller=new AbortController();
    active=controller;
    persist(batch);
    try {
      await withRequestDeadline(controller.signal,signal=>send(batch,signal));
      persist(undefined);
      failures=0;
      lastSent=Date.now();
      for(const error of batch.report.errors) seen.add(error.source+':'+error.code);
    } catch(error) {
      if(!closed && sharing() && !controller.signal.aborted){
        const status=(error as {status?:number})?.status;
        retryAfter=Date.now()+Math.min(30000*2**failures,300000);
        if(!status || status>=500 || status===429 || (outbox&&[401,403].includes(status)))retry=batch;
        persist(retry);
        failures=Math.min(6,failures+1);
      }
    } finally { active=undefined; }
    if((retry&&outbox&&failures<4&&!document.hidden)||(!retry&&pending.size))schedule(delay());
  }
  function delay(){
    for(const e of pending.values()) if(!seen.has(e.source+':'+e.code)) return 1000;
    return Math.max(1000,lastSent+300000-Date.now());
  }
  function resume(){
    if(!sharing()) { reset(); return; }
    if(!active && !pending.size && !retry && !seen.size) {
      const current=createDiagnosticReport();
      for(const e of current.errors) pending.set(diagnosticKey(e.source,e.code,e.detail),e);
    }
    schedule(delay());
  }
  const stop=observeDiagnostics((source,code,minute,detail)=>{
    if(!sharing()) return;
    const type=diagnosticKey(source,code,detail);
    if(!pending.has(type)&&pending.size>=60)return;
    const time=new Date(minute*60000).toISOString().slice(0,16)+'Z';
    const current=pending.get(type);
    if(current && minute*60000-Date.parse(current.firstMinute)<1800000 && time>=current.lastMinute) {
      current.count=Math.min(9999,current.count+1);
      current.lastMinute=time;
      if(detail)current.detail=detail;
    } else pending.set(type,{source,code,firstMinute:time,lastMinute:time,count:1,...(detail?{detail}:{})});
    if(timer===undefined || !current) schedule(delay());
  });
  function storage(event:StorageEvent){if(!event.key || event.key===key(uid)) resume();}
  function saveOnLeave(){if(outbox&&!active)persist(retry??(pending.size?batchFromPending():undefined));}
  function visibility(){
    if(document.hidden){
      saveOnLeave();
      if(timer!==undefined && due<=Date.now()+1000)flush();
    }else if(outbox)resume();
  }
  window.addEventListener('storage',storage);
  document.addEventListener('visibilitychange',visibility);
  for(const name of [changed,'online']) window.addEventListener(name,resume);
  if(outbox)window.addEventListener('pagehide',saveOnLeave);
  resume();
  return ()=>{
    saveOnLeave();closed=true; stop(); reset();
    window.removeEventListener('storage',storage);
    window.removeEventListener('pagehide',saveOnLeave);
    document.removeEventListener('visibilitychange',visibility);
    for(const name of [changed,'online']) window.removeEventListener(name,resume);
  };
}
