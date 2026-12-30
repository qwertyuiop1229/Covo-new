import {LoadingRows} from './LoadingSkeleton';
import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { PlatformControlError, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import { reportReasons, reportStates, type ReportDetail, type ReportOperation, type ReportPage, type ReportState } from '../types/reports';

const formatDate = (value: number) => new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' }).format(value);
type ReportList = Extract<ReportOperation, { op: 'list' }>;

export function PlatformReports({ user, canManage, notify }: { user: User; canManage: boolean; notify?: (message:string)=>void }) {
  const [query, setQuery] = useState<ReportList>({ op: 'list' });
  const [page, setPage] = useState<ReportPage>();
  const [detail, setDetail] = useState<ReportDetail>();
  const [nextStatus, setNextStatus] = useState<ReportState>('open');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const report=(message:string)=>{if(notify)notify(message);else setNotice(message);};
  const operation = useRef<AbortController | null>(null);
  useEffect(() => () => operation.current?.abort(), []);

  function reject(error: unknown) {
    if (error instanceof PlatformControlError && [401, 403].includes(error.status)) {
      setDetail(undefined);
      setPage(undefined);
      setFailure('通報を操作する権限を確認できませんでした。');
    } else {
      setFailure('通報を読み込むか変更する操作に失敗しました。接続を確認してください。');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void requestPlatform<ReportPage>(user, 'reports', controller.signal, query)
      .then((data) => { if (!controller.signal.aborted) setPage(data); })
      .catch((error) => { if (!controller.signal.aborted) reject(error); });
    return () => controller.abort();
  }, [user, query]);

  function navigate(next: ReportList) {
    if (operation.current) return;
    setDetail(undefined);
    setPage(undefined);
    setFailure('');
    setNotice('');
    setQuery(next);
  }

  async function run(action: Exclude<ReportOperation, { op: 'list' }>) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setFailure('');
    setNotice('');
    if (action.op === 'open') setDetail(undefined);
    try {
      if (action.op === 'open') {
        const result = await requestPlatform<ReportDetail>(user, 'reports', controller.signal, action);
        setDetail(result);
        setNextStatus(result.status);
      } else {
        await requestPlatform<void>(user, 'reports', controller.signal, action);
        setDetail(undefined);
        setPage(undefined);
        setQuery({ ...query });
        report('対応状況を更新しました。');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PlatformControlError && error.status === 409) {
        setDetail(undefined);
        setPage(undefined);
        setQuery({ ...query });
        report('別の運営者が対応状況を変更しました。最新の一覧から開き直してください。');
      } else {
        reject(error);
      }
    } finally {
      operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-reports">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="platform-reports" className="font-bold">通報センター</h2>
      <button type="button" className="covo-secondary min-h-11" disabled={busy || (!page && !failure)} onClick={() => navigate({ ...query })}>一覧を更新</button>
    </div>
    {failure && <p role="alert" className="text-sm">{failure}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {detail ? <div className="space-y-4">
      <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => setDetail(undefined)}>一覧に戻る</button>
      <h3 className="font-semibold">{reportReasons[detail.reason]} · {reportStates[detail.status]}</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
        <dt>受付ID</dt><dd className="break-all">{detail.id}</dd>
        <dt>通報者</dt><dd className="break-all">{detail.reporter}</dd>
        <dt>通報対象</dt><dd className="break-all">{detail.target.author}</dd>
        <dt>会話ID</dt><dd className="break-all">{detail.room.kind === 'dm' ? detail.room.thread : detail.room.server + ' / ' + detail.room.channel}</dd>
        <dt>受け付け</dt><dd>{formatDate(detail.createdAt)}</dd>
      </dl>
      <div className="space-y-2 rounded-xl border border-[var(--dc-border-subtle)] p-3 text-sm">
        <p className="text-[var(--dc-text-secondary)]">投稿IDと投稿者は照合済みです。抜粋の文章は通報者が提供した内容です。</p>
        {[detail.target, ...detail.context].map(({ id, author, excerpt }, index) => <div key={id} className="space-y-1 border-t border-[var(--dc-border-subtle)] pt-2">
          <p className="break-all font-semibold">{index === 0 ? '通報対象' : '前後の文脈'} · {author}</p>
          <p className="break-all text-xs text-[var(--dc-text-secondary)]">{id}</p>
          <p className="whitespace-pre-wrap break-words">{excerpt || '添付付きの投稿（本文の抜粋なし）'}</p>
        </div>)}
      </div>
      {canManage && <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
        event.preventDefault();
        void run({ op: 'update', id: detail.id, revision: detail.revision, status: nextStatus });
      }}>
        <label className="grid gap-1 text-sm">対応状況
          <select className="covo-field" value={nextStatus} disabled={busy} onChange={(event) => setNextStatus(event.target.value as ReportState)}>
            {Object.entries(reportStates).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
          </select>
        </label>
        <button className="covo-primary min-h-11" disabled={busy || nextStatus === detail.status} type="submit">対応状況を保存</button>
      </form>}
      <details>
        <summary className="cursor-pointer text-sm font-semibold">最近の操作履歴</summary>
        <ul className="mt-2 divide-y divide-[var(--dc-border-subtle)]">
          {detail.history.map((entry, index) => <li key={index} className="break-all py-1.5 text-xs">
            {formatDate(entry.at)} · {entry.actor} · {entry.action === 'opened' ? '通報の内容を閲覧' : reportStates[entry.status] + 'に変更'}
          </li>)}
        </ul>
      </details>
    </div> : <>
      <label className="grid max-w-xs gap-1 text-sm">通報の対応状況で絞り込む
        <select className="covo-field w-full" value={query.status ?? ''} disabled={busy} onChange={(event) =>
          navigate({ op: 'list', status: (event.target.value || undefined) as ReportState | undefined })}>
          <option value="">すべて</option>
          {Object.entries(reportStates).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
        </select>
      </label>
      {!page && !failure && <LoadingRows label="通報を確認中…" count={3}/>}
      {page && page.entries.length === 0 && <p className="next-control-empty text-sm">表示できる通報はありません。</p>}
      {page && <ul className="divide-y divide-[var(--dc-border-subtle)]">
        {page.entries.map((item) => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold">{reportReasons[item.reason]} · {reportStates[item.status]}</p>
            <p className="text-xs text-[var(--dc-text-secondary)]">{formatDate(item.createdAt)} · {item.kind === 'dm' ? 'DM' : 'サーバー'}</p>
          </div>
          <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => void run({ op: 'open', id: item.id })}>通報を開く</button>
        </li>)}
      </ul>}
      <div className="flex flex-wrap gap-2">
        {query.after && <button type="button" className="covo-secondary min-h-11" disabled={busy}
          onClick={() => navigate({ ...query, after: undefined })}>最初のページ</button>}
        {page?.next && <button type="button" className="covo-secondary min-h-11" disabled={busy}
          onClick={() => navigate({ ...query, after: page.next! })}>次のページ</button>}
      </div>
    </>}
  </section>;
}
