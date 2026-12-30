import { useEffect, useState, useCallback } from 'react';
import {noticeContent} from '../../admission/noticeContent';
import { Wrench,X } from 'lucide-react';
import { loadServiceNotice } from '../services/serviceStatusClient';
import {useThreadPolicy} from '../../admission/useThreadPolicy';
import {maintenanceLabels,type MaintenanceKey} from '../types/serviceOperations';
import type { EffectiveServiceStatus, ServiceNotice } from '../types/serviceOperations';

export function MaintenanceSummary({uid,features}:{uid:string;features:MaintenanceKey[]}){
 const policy=useThreadPolicy(uid);
 const labels=features.filter(key=>policy?.[key]).map(key=>maintenanceLabels[key]);
 if(!labels.length)return null;
 return <div className="covo-maintenance-summary" role="status">
  <Wrench size={15} aria-hidden="true"/><span><strong>メンテナンス中</strong>　{labels.join('、')}は一時的に使えません。</span>
 </div>;
}

export function ServiceStatusPanel({ title, full = false, onBack, status }: { title: string; full?: boolean; onBack?: () => void; status?: EffectiveServiceStatus }) {
  return <main className={full
    ? 'grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-4 text-[var(--dc-text-primary)]'
    : 'covo-surface flex min-w-0 flex-1 flex-col p-4 text-[var(--dc-text-primary)] sm:p-6'}>
    <section className="covo-section w-full max-w-md space-y-3">
      <div className="flex items-center gap-2"><Wrench size={19} aria-hidden="true" /><h1 className="font-semibold">{title}</h1></div>
      <p role="status" className="text-sm text-[var(--dc-text-secondary)]">端末の鍵と保存済みの履歴はそのままです。</p>
      {status?.notice && <ServiceAnnouncement key={status.revision} status={status} />}
      <div className="flex flex-wrap gap-2">
        {onBack && <button type="button" className="covo-secondary min-h-11 md:hidden" onClick={onBack}>一覧に戻る</button>}
        <button type="button" className="covo-secondary min-h-11" onClick={() => location.reload()}>状態を再確認</button>
        {full && <a href="/control" className="covo-secondary inline-flex min-h-11 items-center">運営コンソール</a>}
      </div>
    </section>
  </main>;
}

export function ServiceAnnouncement({ status }: { status: EffectiveServiceStatus }) {
  const [detail, setDetail] = useState<ServiceNotice>();
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => {
    const notice = status.notice;
    const initial = performance.now();
    const clock = status.serverNow === undefined ? Date.now : () => status.serverNow! + (performance.now() - initial);
    if (!notice || (notice.audience === 'test' && !status.tester) || notice.end <= clock()) return;
    let stopped = false;
    let requested = false;
    let timer: number | undefined;
    const cleanup = () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('pageshow', schedule);
      window.removeEventListener('online', schedule);
    };
    function schedule() {
      window.clearTimeout(timer);
      if (stopped || document.hidden || !notice) return;
      const now = clock();
      if (now >= notice.end) {
        setDetail(undefined);
        cleanup();
        return;
      }
      const boundary = now < notice.start ? notice.start : notice.end;
      timer = window.setTimeout(schedule, Math.min(boundary - now, 2_147_483_647));
      if (now < notice.start || requested) return;
      requested = true;
      void loadServiceNotice(status.revision).then((next) => {
        if (!stopped && clock() < notice.end) setDetail(next);
      }).catch(() => { requested = false; });
    }
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('online', schedule);
    schedule();
    return cleanup;
  }, [status.revision, status.notice, status.tester, status.serverNow]);
  useEffect(()=>{
    if(!detail)return;
    const reopen=(event:Event)=>{event.preventDefault();setDismissed(false)};
    window.addEventListener('covo-show-news',reopen);
    return ()=>window.removeEventListener('covo-show-news',reopen);
  },[detail]);
  const renderNotice=useCallback((node:HTMLElement|null)=>{
    if(node&&detail)noticeContent(node,detail);
  },[detail?.title,detail?.text]);
  if (dismissed || !detail) return null;
  return <dialog ref={node=>{if(node&&!node.open)node.showModal()}} className="covo-news" aria-label="運営のお知らせ" onClose={()=>setDismissed(true)}>
    <header><strong>Covo　お知らせ</strong><button type="button" aria-label="閉じる" className="covo-icon" onClick={()=>setDismissed(true)}><X size={18}/></button></header>
    <section ref={renderNotice}/>
  </dialog>;
}
