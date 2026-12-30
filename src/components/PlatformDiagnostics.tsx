import {DiagnosticRows} from './DiagnosticRows';
import {diagnosticCodes} from '../security/diagnosticSchema';
import {AccountPicker} from './AccountPicker';
import {LoadingRows} from './LoadingSkeleton';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { DIAGNOSTIC_RETENTION_MS } from '../security/diagnosticSchema';
import { PlatformControlError, requestPlatform } from '../services/platformControlClient';
import type {
  DiagnosticExport, DiagnosticFilters, DiagnosticOperation, DiagnosticPosition, PlatformDiagnostic, PlatformDiagnosticPage,
} from '../types/platformDiagnostics';
import { withDiagnosticDeadline } from '../services/diagnosticsClient';
import { summarizeDiagnostics } from '../types/platformDiagnostics';
import { diagnosticDetailText, diagnosticSourceLabels } from './DiagnosticPreview';

const diagnosticCodeLabels: Record<string, string> = {
  warn:'コンソールの警告', assert:'動作チェックに失敗', resource:'画像やファイルの読み込みに失敗',
  'csp-connect': 'ブラウザーが通信をブロック', 'csp-block': 'ページの安全設定で読み込みを制限',
  'popup-policy': '認証ウィンドウの状態確認を制限', 'popup-failed': '認証ウィンドウを開けないか通信に失敗',
  'startup-request':'起動時の通信に失敗', 'startup-response':'起動データを取得できない',
  'startup-modules':'画面の読み込みに失敗', 'startup-workspace':'チャットの起動に失敗',
  error: 'コンソールでエラーを検出',
  exception: 'JavaScript の例外', rejection: '非同期処理の失敗',
  'render-failed': '画面表示に失敗', permission: 'アクセスが拒否された',
  quota: '利用上限に到達', unavailable: 'サービスへ一時的に接続できない',
  conflict: '更新が競合', 'rate-limit': '短時間の操作回数が上限に到達',
  network: '通信に失敗', other: 'その他のエラー',
  'decrypt-failed': '復号に失敗', 'encrypt-failed': '暗号化に失敗',
  'open-failed': '端末の保存領域を開けない', 'read-failed': '端末データの読み込みに失敗',
  'write-failed': '端末データの保存に失敗', 'registration-failed': 'PWA の登録に失敗',
};
const labels = { new: '未確認', reviewed: '確認済み' } as const;
const format = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
type Query = { filters: DiagnosticFilters; after?: DiagnosticPosition };
const mark = () => ({ mono: performance.now(), wall: Date.now() });
const elapsed = (start: ReturnType<typeof mark>) => Math.max(performance.now() - start.mono, Date.now() - start.wall);
type Snapshot = { page: PlatformDiagnosticPage; start: ReturnType<typeof mark> };

function readFilters(element: HTMLFormElement) {
  return Object.fromEntries([...new FormData(element)].map(([key, value]) => [key, String(value).trim()])
    .filter(([, value]) => value)) as DiagnosticFilters;
}

export function PlatformDiagnostics({ user, canExport, canManage, canDelete=false, notify }: { user: User; canExport: boolean; canManage: boolean; canDelete?:boolean; notify?: (message:string)=>void }) {
  const [history,back]=useState<Query[]>([]);
  const [choices,versionsLoaded]=useState<string[]>();
  const [source,setSource]=useState('');
  const versionRequest=useRef<AbortController|null>(null);
  useEffect(()=>()=>versionRequest.current?.abort(),[]);
  async function loadVersions(){
   if(choices||versionRequest.current)return;
   const c=versionRequest.current=new AbortController();
   try{const data=await withDiagnosticDeadline(c.signal,signal=>requestPlatform<string[]>(user,'diagnostics',signal,{op:'versions'}));if(!c.signal.aborted)versionsLoaded(data)}
   catch{if(!c.signal.aborted)setFailure('バージョン一覧を取得できませんでした。')}
   finally{versionRequest.current=null}
  }
  const [query, setQuery] = useState<Query>({ filters: {} });
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [clock, setClock] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const report=(message:string)=>{if(notify)notify(message);else setNotice(message);};
  const [denied, setDenied] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirmDelete,setConfirmDelete]=useState<string>();
  const loading = !snapshot && !failure;
  const operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => operation.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    const start = mark();
    void withDiagnosticDeadline(controller.signal, (signal) =>
      requestPlatform<PlatformDiagnosticPage>(user, 'diagnostics', signal, { op: 'list', ...query })).then((page) => {
      if (controller.signal.aborted) return;
      setSnapshot({ page, start });
      setClock(elapsed(start));
    }).catch((error) => {
      if (controller.signal.aborted) return;
      const forbidden = error instanceof PlatformControlError && [401, 403].includes(error.status);
      if (forbidden) setDirty(false);
      setDenied(forbidden);
      setFailure(forbidden ? '診断情報の閲覧権限がありません。' : '診断情報を読み込めませんでした。');
    });
    return () => controller.abort();
  }, [user, query]);

  const asOf = snapshot ? snapshot.page.asOf + clock : 0;
  const entries = snapshot?.page.entries.filter((entry) => entry.expiresAt > asOf) ?? [];
  const fullPage = snapshot && !query.after && !snapshot.page.next;
  const stale = snapshot?.page.versions.some((entry) => entry.firstExpiry <= asOf);
  const versions = fullPage && stale ? summarizeDiagnostics(entries, query.filters.source)
    : snapshot?.page.versions.filter((entry) => entry.firstExpiry > asOf) ?? [];
  const nextExpiry = Math.min(...entries.map((entry) => entry.expiresAt), ...versions.map((entry) => entry.firstExpiry));

  useEffect(() => {
    if (!snapshot || !Number.isFinite(nextExpiry)) return;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const now = elapsed(snapshot.start);
      const delay = nextExpiry - snapshot.page.asOf - now;
      if (delay <= 0) setClock((previous) => Math.max(previous, now));
      else timer = window.setTimeout(update, Math.ceil(delay));
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pageshow', update);
    };
  }, [snapshot, nextExpiry]);

  function navigate(next: Query) {
    setSnapshot(undefined);
    setFailure('');
    setNotice('');
    setConfirmDelete(undefined);
    setQuery(next);
  }

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || (!dirty && snapshot && !query.after)) return;
    setDirty(false);back([]);
    navigate({ filters: readFilters(event.currentTarget) });
  }

  async function perform(action: DiagnosticOperation, output:'file'|'text'|'json'='file') {
    if (!snapshot || operation.current || denied || dirty) return;
    const controller = new AbortController();
    const started = mark();
    operation.current = controller;
    setBusy(true);
    setFailure('');
    setNotice('');
    try {
      if (action.op === 'export') {
        const prepared=withDiagnosticDeadline(controller.signal, (signal) =>
          requestPlatform<DiagnosticExport>(user, 'diagnostics', signal, output==='file'?action:{...action,mode:'copy'})).then(result=>{
          controller.signal.throwIfAborted();
          const reports=result.entries.filter(entry=>entry.expiresAt>result.asOf+elapsed(started));
          if(!reports.length)throw Error('empty-diagnostics');
          if(output!=='text')return JSON.stringify({entries:reports},null,2);
          return reports.map(({report,expiresAt,status,uid})=>[
            'Covo 診断 · '+labels[status], 'ID '+uid, '閲覧期限 '+format.format(expiresAt),
            'バージョン '+report.appVersion, '環境 '+JSON.stringify(report.environment),
            ...report.errors.map(error=>[
              diagnosticSourceLabels[error.source], diagnosticCodeLabels[error.code]??error.code,
              format.format(Date.parse(error.firstMinute))+' 〜 '+format.format(Date.parse(error.lastMinute)),
              error.count+'回', diagnosticDetailText(error.detail),
            ].filter(Boolean).join(' · ')),
            ...(report.logs??[]).map(log=>'['+log.level+'] '+log.text),
          ].join('\n')).join('\n\n');
        });
        if(output!=='file'){
          // Safari requires requesting clipboard access during the click.
          const clipboard=typeof ClipboardItem==='function'&&navigator.clipboard?.write
            ?navigator.clipboard.write([new ClipboardItem({'text/plain':prepared.then(text=>new Blob([text],{type:'text/plain'}))})])
            :prepared.then(text=>navigator.clipboard.writeText(text));
          await Promise.all([prepared,clipboard]);
          report('診断情報をコピーしました。');return;
        }
        const text=await prepared;
        const file = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = file;
        link.download = 'covo-diagnostics.json';
        link.hidden = true;
        document.body.append(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(file), 30_000);
        report('診断レポートを出力しました。');
      } else {
        const result=await withDiagnosticDeadline(controller.signal, (signal) =>
          requestPlatform<{changed?:number}>(user, 'diagnostics', signal, action));
        if (controller.signal.aborted) return;
        navigate({ ...query });
        versionsLoaded(undefined);
        report('targets' in action?(result.changed??0)+' / '+action.targets.length+(action.op==='delete'?' 件を削除しました。':' 件を確認済みにしました。')+(result.changed===action.targets.length?'':'変更済みまたは期限切れの項目があります。'):action.op==='delete'?'削除しました。':'対応状況を更新しました。');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PlatformControlError) {
        if ([401, 403].includes(error.status)) {
          setSnapshot(undefined);
          setDirty(false);
          setDenied(true);
          setFailure('操作の権限を確認できませんでした。「更新」で閲覧権限を再確認できます。');
          return;
        }
        if (action.op !== 'export' && [404, 409].includes(error.status)) {
          navigate({ ...query });
          report('診断の期限が切れたか、別の運営者が対応状況を変更しました。');
          return;
        }
      }
      if(error instanceof Error&&error.message==='empty-diagnostics'){
        report('出力できる診断がありません。');return;
      }
      setFailure(action.op === 'status' ? '変更結果を確認できません。「更新」で対応状況を確認してください。'
        : '診断の操作を完了できませんでした。接続を確認してお試しください。');
    } finally {
      operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function updateStatus(entry: PlatformDiagnostic) {
    const { uid, id, expiresAt, status } = entry;
    void perform({ op: 'status', target: { uid, id, expiresAt }, expected: status, status: status === 'new' ? 'reviewed' : 'new' });
  }

  function exportButtons(reports:PlatformDiagnostic[], label:string){
    if(!canExport||!reports.length)return null;
    const targets=reports.map(({uid,id,expiresAt})=>({uid,id,expiresAt}));
    return <div className="flex flex-wrap gap-2">
      <button type="button" className="covo-secondary min-h-11" disabled={busy||dirty} onClick={()=>void perform({op:'export',targets},'text')}>{label}を文章コピー</button>
      <button type="button" className="covo-secondary min-h-11" disabled={busy||dirty} onClick={()=>void perform({op:'export',targets},'json')}>{label}のJSONをコピー</button>
      <button type="button" className="covo-secondary min-h-11" disabled={busy||dirty} onClick={()=>void perform({op:'export',targets})}>{label}を出力</button>
    </div>;
  }

  function bulk(reports:PlatformDiagnostic[]){
    const targets=reports.map(({uid,id,expiresAt,status:expected})=>({uid,id,expiresAt,expected}));
    const fresh=targets.filter(t=>t.expected==='new');
    return <>
      {canManage&&<button type="button" className="covo-secondary" disabled={busy||dirty||!fresh.length} onClick={()=>void perform({op:'status',status:'reviewed',targets:fresh})}>確認済みにする</button>}
      {canDelete&&<button type="button" className="covo-secondary" disabled={busy||dirty} onClick={()=>{if(confirm(targets.length+' 件のレポート全体を削除します。他のエラー情報も削除され、元に戻せません。'))void perform({op:'delete',targets})}}>選択を削除</button>}
      {exportButtons(reports,'選択分')}
    </>;
  }
  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-diagnostics">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="platform-diagnostics" className="font-bold">診断情報</h2>
        <p className="control-help">利用者が送信した診断レポート。アカウントIDで絞り込めます。</p>
      </div>
      <button type="button" className="covo-secondary min-h-11" disabled={busy || loading || dirty} onClick={() => { setDenied(false); versionsLoaded(undefined);navigate({ ...query }); }}>更新</button>
    </div>
    {!denied && <form onSubmit={filter} onChange={(event) => {
      setDirty(JSON.stringify(readFilters(event.currentTarget)) !== JSON.stringify(query.filters));
    }} className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1 text-sm">エラー種別
        <select name="source" onChange={e=>setSource(e.target.value)} defaultValue={query.filters.source ?? ''} className="covo-field min-w-0 min-h-11 w-full">
          <option value="">すべて</option>
          {Object.entries(diagnosticSourceLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">アプリのバージョン
        <select name="version" className="covo-field w-full" onFocus={()=>void loadVersions()} onPointerDown={()=>void loadVersions()}>
          <option value="">すべて</option>
          {[...new Set([...(choices??[]),...versions.map(v=>v.version),query.filters.version].filter(Boolean))].sort((a,b)=>b!.localeCompare(a!,undefined,{numeric:true})).map(v=><option key={v} value={v}>{v}</option>)}
        </select>
      </label>
      <AccountPicker user={user} scope="diagnostics" label="アカウント" disabled={busy} onPick={()=>setDirty(true)}/>
      <label className="grid gap-1 text-sm">エラーの内容
        <select className="covo-field w-full" name="code" key={source}>
         <option value="">すべて</option>
         {[...new Set(Object.entries(diagnosticCodes).filter(([s])=>!source||source===s).flatMap(([,c])=>[...c]))].map(k=><option key={k} value={k}>{diagnosticCodeLabels[k]??k}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm">対応状況
        <select name="status" defaultValue={query.filters.status ?? ''} className="covo-field min-w-0 min-h-11 w-full">
          <option value="">すべて</option>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <div><button className="covo-primary min-h-11" disabled={busy || loading || (!dirty && !!snapshot && !query.after)} type="submit">絞り込む</button></div>
    </form>}
    {dirty && <p role="status" className="text-sm">条件を変更しました。「絞り込む」で一覧に反映してください。</p>}
    {failure && <p role="alert" className="text-sm">{failure}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {!snapshot && !failure && <LoadingRows label="診断情報を確認中…" count={3}/>}
    {snapshot && <>
      {!fullPage && stale && <p className="text-sm">期限切れを含むバージョンの集計は「更新」で再計算できます。</p>}
      {versions.length > 0 && <details className="rounded-xl border border-[var(--dc-border-subtle)] p-3">
        <summary className="cursor-pointer text-sm font-semibold">バージョン別の集計</summary>
        <ul className="mt-2 space-y-1 text-sm">{versions.map((entry) => <li key={entry.version}>
          {entry.version} · 診断 {entry.reports.toLocaleString('ja-JP')} 件 · 発生 {entry.occurrences.toLocaleString('ja-JP')} 回
        </li>)}</ul>
      </details>}
      {entries.length ? <DiagnosticRows entries={entries} filters={query.filters} labels={diagnosticCodeLabels} actions={bulk} busy={busy||dirty}
        render={(entry) => <li key={entry.uid + ':' + entry.id} className="control-diagnostic space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="control-tag" data-tone={entry.status === 'new' ? 'warning' : undefined}>{labels[entry.status]}</span>
              <time className="text-sm font-semibold" dateTime={new Date(entry.expiresAt - DIAGNOSTIC_RETENTION_MS).toISOString()}>
                {format.format(entry.expiresAt - DIAGNOSTIC_RETENTION_MS)}
              </time>
            </div>
            {canManage && <button type="button" className="covo-secondary min-h-11 text-sm" disabled={busy || dirty}
              onClick={() => updateStatus(entry)}>{entry.status === 'new' ? '確認済みにする' : '未確認に戻す'}</button>}
          </div>
          {canDelete&&(confirmDelete===entry.uid+':'+entry.id
            ?<div className="flex flex-wrap items-center gap-2"><p className="text-sm">この診断を削除しますか？</p>
              <button type="button" className="covo-secondary min-h-11" disabled={busy||dirty} onClick={()=>{
                const {uid,id,expiresAt}=entry;void perform({op:'delete',target:{uid,id,expiresAt}});
              }}>削除する</button>
              <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={()=>setConfirmDelete(undefined)}>キャンセル</button>
            </div>
            :<button type="button" className="covo-secondary min-h-11" disabled={busy||dirty} onClick={()=>setConfirmDelete(entry.uid+':'+entry.id)}>確認済みにして削除</button>)}
          <p className="break-all text-sm text-[var(--dc-text-secondary)]">アカウント {entry.uid} · バージョン {entry.report.appVersion} · {entry.report.environment.browser}</p>
          <p className="text-xs text-[var(--dc-text-secondary)]">閲覧期限 {format.format(entry.expiresAt)}</p>
          <details open>
            <summary className="cursor-pointer text-sm">エラーの内訳（{entry.report.errors.length}種類）</summary>
            {entry.report.errors.length ? <ul className="ml-3 mt-2 space-y-2 text-sm">
              {entry.report.errors.map((error,i) => <li key={i}>
                <p className="break-words">{diagnosticSourceLabels[error.source]} · {diagnosticCodeLabels[error.code] ?? error.code} · {error.count.toLocaleString('ja-JP')} 回</p>
                <p className="text-xs text-[var(--dc-text-secondary)]">{format.format(Date.parse(error.firstMinute))}
                  {error.firstMinute !== error.lastMinute && ' 〜 ' + format.format(Date.parse(error.lastMinute))}</p>
                {error.detail&&<p className="break-words font-mono text-xs">{diagnosticDetailText(error.detail)}</p>}
              </li>)}
            </ul> : <p className="mt-1 text-sm">エラー記録がありません。</p>}
          </details>
          {!!entry.report.logs?.length&&<details>
            <summary className="cursor-pointer text-sm">直前のコンソールログ（{entry.report.logs.length}件）</summary>
            <ol className="ml-3 mt-2 space-y-1 font-mono text-xs">
              {entry.report.logs.map((log,index)=><li key={index} className="break-words">[{log.level}] {log.text}</li>)}
            </ol>
          </details>}
          {exportButtons([entry],'この診断')}
        </li>} /> : <p className="next-control-empty text-sm">このページに閲覧できる診断はありません。</p>}
      <div className="flex flex-wrap gap-2">
        {query.after && <button type="button" className="covo-secondary min-h-11" disabled={busy || dirty}
          onClick={() => {back([]);navigate({ filters: query.filters })}}>最初のページ</button>}
        {!!history.length&&<button className="covo-secondary" disabled={busy||dirty} onClick={()=>{navigate(history.at(-1)!);back(history.slice(0,-1))}}>前のページ</button>}
        <span className="self-center">{history.length+1} ページ</span>
        {snapshot.page.next && <button type="button" className="covo-secondary min-h-11" disabled={busy || dirty}
          onClick={() => {back([...history,query]);navigate({ filters: query.filters, after: snapshot.page.next! })}}>次のページ</button>}
        {exportButtons(entries,'このページ')}
      </div>
    </>}
  </section>;
}
