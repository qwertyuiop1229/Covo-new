import { withRequestDeadline } from '../services/requestDeadline';
import { createDiagnosticReport, observeDiagnostics } from './diagnostics';
import { type DiagnosticEntry, type DiagnosticSubmission } from './diagnosticSchema';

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

export function watchReports(uid:string, send:(value:DiagnosticSubmission, signal:AbortSignal)=>Promise<unknown>) {
  let closed=false;
  let timer:number|undefined;
  let due=Infinity;
  let active:AbortController|undefined;
  let retry:DiagnosticSubmission|undefined;
  let retryAfter=0;
  let lastSent=0;
  let pending=new Map<string,DiagnosticEntry>();
  const seen=new Set<string>();
  const allowed=()=>!closed && enabled(uid) && navigator.onLine;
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
      return age<0 || age>=30;
    };
    if(retry?.report.errors.some(expired)) retry=undefined;
    for(const [type,entry] of pending) if(expired(entry)) {
      const recent=createDiagnosticReport().errors.find(e=>e.source===entry.source && e.code===entry.code);
      if(recent) pending.set(type,recent);
      else pending.delete(type);
    }
    if(!retry && !pending.size) return;
    const batch=retry ?? {automatic:true as const,id:crypto.randomUUID(),
      report:{...createDiagnosticReport(),errors:[...pending.values()]}};
    if(!retry) pending=new Map();
    retry=undefined;
    const controller=new AbortController();
    active=controller;
    try {
      await withRequestDeadline(controller.signal,signal=>send(batch,signal));
      lastSent=Date.now();
      for(const error of batch.report.errors) seen.add(error.source+':'+error.code);
    } catch(error) {
      if(!closed && enabled(uid) && !controller.signal.aborted){
        const status=(error as {status?:number})?.status;
        retryAfter=Date.now()+30000;
        if(!status || status>=500 || status===429) retry=batch;
      }
      // Retry only on a subsequent error or reconnect, with the original id.
      return;
    } finally { active=undefined; }
    if(pending.size) schedule(delay());
  }
  function delay(){
    for(const type of pending.keys()) if(!seen.has(type)) return 1000;
    return Math.max(1000,lastSent+300000-Date.now());
  }
  function resume(){
    if(!enabled(uid)) { reset(); return; }
    if(!active && !pending.size && !retry && !seen.size) {
      for(const e of createDiagnosticReport().errors) pending.set(e.source+':'+e.code,e);
    }
    schedule(delay());
  }
  const stop=observeDiagnostics((source,code,minute)=>{
    if(!enabled(uid)) return;
    const type=source+':'+code;
    const time=new Date(minute*60000).toISOString().slice(0,16)+'Z';
    const current=pending.get(type);
    if(current && minute*60000-Date.parse(current.firstMinute)<1800000 && time>=current.lastMinute) {
      current.count=Math.min(9999,current.count+1);
      current.lastMinute=time;
    } else pending.set(type,{source,code,firstMinute:time,lastMinute:time,count:1});
    if(timer===undefined || !current) schedule(delay());
  });
  function storage(event:StorageEvent){if(!event.key || event.key===key(uid)) resume();}
  function visibility(){if(document.hidden && timer!==undefined && due<=Date.now()+1000) flush();}
  window.addEventListener('storage',storage);
  document.addEventListener('visibilitychange',visibility);
  for(const name of [changed,'online']) window.addEventListener(name,resume);
  resume();
  return ()=>{
    closed=true; stop(); reset();
    window.removeEventListener('storage',storage);
    document.removeEventListener('visibilitychange',visibility);
    for(const name of [changed,'online']) window.removeEventListener(name,resume);
  };
}
