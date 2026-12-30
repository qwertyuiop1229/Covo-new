import { enabled, setEnabled } from '../security/autoDiagnostics';
import { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { createDiagnosticReport } from '../security/diagnostics';
import { diagnosticTransportReport, type DiagnosticSubmission } from '../security/diagnosticSchema';
import { DiagnosticSendError, withDiagnosticDeadline } from '../services/diagnosticsClient';

export const diagnosticSourceLabels = {
  console: 'ブラウザーコンソール', javascript: 'アプリの処理', react: '画面表示', firestore: 'データベース',
  worker: 'APIへの接続', crypto: '暗号化', storage: '端末内の保存', pwa: 'インストール版',
};
export function diagnosticDetailText(detail: ReturnType<typeof createDiagnosticReport>['errors'][number]['detail']) {
  if(!detail)return '';
  return [detail.message,detail.status&&'HTTP '+detail.status,detail.failure,
    detail.module&&[detail.module,detail.line,detail.column].filter(Boolean).join(':')].filter(Boolean).join(' · ');
}
const environmentLabels: Record<string, string> = {
  'ios-ipados': 'iOS・iPadOS', android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux', other: 'その他',
  edge: 'Edge', firefox: 'Firefox', chrome: 'Chrome', safari: 'Safari', standalone: 'インストール版', browser: 'ブラウザー',
};

type SendState = { state: 'sending' } | { state: 'sent' | 'failed'; message: string };

export function DiagnosticPreview({ compact = false, account, onSubmit, automaticRequired=false }: {
  compact?: boolean; account?:string; automaticRequired?:boolean;
  onSubmit?: (submission: DiagnosticSubmission, signal: AbortSignal) => Promise<number>;
}) {
  const [auto,setAuto]=useState(()=>!!account && enabled(account));
  const [includeErrors,include]=useState(false);
  const [snapshot,store]=useState<ReturnType<typeof createDiagnosticReport>>();
  const [report, setReport] = useState<ReturnType<typeof createDiagnosticReport>>();
  const [send, setSend] = useState<SendState>();
  const attempt = useRef<AbortController | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const separate = automaticRequired && !compact;
  const submissionId = useRef<string | undefined>(undefined);
  useEffect(() => () => attempt.current?.abort(), []);

  function changePreview(show: boolean) {
    if (attempt.current) return;
    submissionId.current = undefined;
    setSend(undefined);
    include(false);store(undefined);
    if (!show) setReport(undefined);
    else {
      const current = createDiagnosticReport();
      store(current);setReport(automaticRequired ? diagnosticTransportReport(current) : current);
    }
    if (separate && show && !dialog.current?.open) dialog.current?.showModal();
  }

  async function submit() {
    if (!report || !onSubmit || attempt.current || send?.state === 'sent') return;
    const controller = new AbortController();
    attempt.current = controller;
    setSend({ state: 'sending' });
    try {
      submissionId.current ??= crypto.randomUUID();
      const submission = { id: submissionId.current, report,...(includeErrors?{includeErrors:true as const}:{}) };
      const expiresAt = await withDiagnosticDeadline(controller.signal, (signal) => onSubmit(submission, signal));
      if (controller.signal.aborted) return;
      const expiry = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }).format(expiresAt);
      setSend({ state: 'sent', message: '診断を送信しました。診断の保存期限は ' + expiry + ' です。' });
    } catch (error) {
      if (controller.signal.aborted) return;
      let message = '送信結果を確認できませんでした。接続を確認して、同じ診断をもう一度送信できます。';
      if (error instanceof DiagnosticSendError) {
        if (error.status === 429) message = error.dailyLimit
          ? '本日の受付上限に達しました。日本時間の午前9時以降にお試しください。'
          : '続けて送信できる回数を超えました。少し待ってからお試しください。';
        if (error.status === 401 || error.status === 403) message = '確認済みのアカウントでログインしてからお試しください。';
        if (error.status === 400 || error.status === 409 || error.status === 413) message = '診断を受け付けられませんでした。診断を更新してからお試しください。';
      }
      setSend({ state: 'failed', message });
    } finally {
      attempt.current = undefined;
    }
  }
  const preview=report && <div className="min-w-0 space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:p-4">
      <p role="status" className="text-sm">{report.errors.length
        ? '最近30分の診断を表示しています。' : '最近30分のエラー記録はありません。'}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
        <dt className="text-[var(--dc-text-secondary)]">動作環境</dt>
        <dd>{environmentLabels[report.environment.os]} · {environmentLabels[report.environment.browser]}</dd>
        <dt className="text-[var(--dc-text-secondary)]">起動方法</dt><dd>{environmentLabels[report.environment.display]}</dd>
        <dt className="text-[var(--dc-text-secondary)]">接続状態</dt><dd>{report.environment.network === 'online' ? 'オンライン' : 'オフライン'}</dd>
      </dl>
      {automaticRequired&&snapshot?.errors.some(e=>e.detail?.message)&&<label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={includeErrors} disabled={!!send} onChange={e=>{
          include(e.target.checked);setReport(diagnosticTransportReport(snapshot,e.target.checked));
        }}/>この送信だけエラーの本文を含める（下の内容に個人情報がないことをご確認ください）
      </label>}
      {report.errors.length > 0 && <ul className="divide-y divide-[var(--dc-border-subtle)]">
        {report.errors.map((entry,i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span>{diagnosticSourceLabels[entry.source]} <span className="text-xs text-[var(--dc-text-secondary)]">{entry.code} {diagnosticDetailText(entry.detail)}</span></span>
          <span className="tabular-nums">{entry.count === 9999 ? '9,999件以上' : entry.count + '件'}</span>
        </li>)}
      </ul>}
      <details className="min-w-0"><summary className="cursor-pointer text-sm">診断データの内訳</summary>
        <pre className="mt-2 max-h-52 max-w-full overflow-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--dc-bg-primary)] p-3 text-xs"
          data-testid="diagnostic-json">{JSON.stringify(report, null, 2)}</pre>
      </details>
      {onSubmit && <div className="space-y-3 border-t border-[var(--dc-border-subtle)] pt-3">
        <p className="text-sm text-[var(--dc-text-secondary)]">
          送信すると、表示した診断とログイン中のアカウントIDが運営に共有されます。
          運営による閲覧期限は最大3日です。削除後も障害復旧用の履歴から最大30日間復元できる場合があります。
        </p>
        {send?.state !== 'sent' && <button type="button" className="covo-secondary min-h-11"
          disabled={send?.state === 'sending'} onClick={() => { void submit(); }}>
          {send?.state === 'sending' ? '診断を送信中…' : 'この診断を送信'}
        </button>}
        {send && send.state !== 'sending' && <p role={send.state === 'failed' ? 'alert' : 'status'} className="text-sm">{send.message}</p>}
      </div>}
    </div>;
  return <section className={compact ? 'min-w-0 space-y-3 text-left' : 'covo-section min-w-0 space-y-4'} aria-label="診断情報">
    {!compact && <div className="flex items-center gap-2"><Activity size={19} aria-hidden="true" />
      <h2 className="font-semibold">診断情報</h2></div>}
    {automaticRequired&&<p className="rounded-xl bg-[var(--dc-bg-input)] p-4 text-sm">エラーが起きたときは、種類・時刻・エラーコード・発生場所・動作環境を運営に自動送信します。既知のエラー文のみを含み、コンソールの自由文やログ全体は送信しません。通信が戻ると再試行します。閲覧期限は最大3日です。</p>}
    {!automaticRequired && account && onSubmit && <label className="flex items-start gap-3 rounded-xl bg-[var(--dc-bg-input)] p-4 text-sm">
      <input className="mt-1" type="checkbox" checked={auto} onChange={e=>{
        if(setEnabled(account,e.currentTarget.checked)) setAuto(enabled(account));
        else setSend({state:'failed',message:'このブラウザーでは設定を保存できません。'});
      }}/>
      <span><strong>エラーが起きたら診断を自動送信する</strong>
        <span className="mt-1 block text-[var(--dc-text-secondary)]">この端末で検出した直近30分のエラーの種類・件数・時刻と動作環境、アカウントIDを運営に共有します。同じ種類はまとめて送信します。自動送信はここでオフにできます。手動送信に1日の回数制限はありません。本文やパスワードは送りません。閲覧期限は最大3日です。</span>
      </span>
    </label>}
    <p className="text-sm text-[var(--dc-text-secondary)]">このタブの最近のエラーと、端末の動作環境を端末内で確認できます。</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" className="covo-secondary min-h-11" disabled={send?.state === 'sending'} onClick={() => changePreview(true)}>
        {report && !separate ? '診断を更新' : '診断内容を確認'}
      </button>
      {report && !separate && <button type="button" className="covo-secondary min-h-11" disabled={send?.state === 'sending'} onClick={() => changePreview(false)}>診断を閉じる</button>}
    </div>
    {separate ? <dialog ref={dialog} className="covo-history-dialog" aria-label="診断内容"
      onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation()}}
      onCancel={event=>{if(attempt.current)event.preventDefault()}}
      onClose={()=>changePreview(false)}>
      <header><h2>診断内容</h2>
        <button type="button" className="covo-secondary" disabled={send?.state==='sending'} onClick={()=>changePreview(true)}>診断を更新</button>
        <button type="button" className="covo-secondary" disabled={send?.state==='sending'} onClick={()=>dialog.current?.close()}>診断を閉じる</button>
      </header>
      <div className="covo-history-body">{preview}</div>
    </dialog> : preview}

  </section>;
}
