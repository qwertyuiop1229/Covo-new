import { Flag } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {nextAction} from '../full-app/actions';
import {auth} from './auth-bridge';
class PlatformControlError extends Error{constructor(public status:number,public code:string){super(code)}}
async function requestSecurity<T>(user:User,cmd:string,signal:AbortSignal,data:ReportInput):Promise<T>{
 if(!user||user!==auth.currentUser||cmd!=='reports')throw Error('login');
 signal.throwIfAborted();
 const result=await nextAction(cmd,data);
 signal.throwIfAborted();
 if(result.error)throw new PlatformControlError(429,result.error);
 return result;
}
import { reportReasons, type ReportInput, type ReportMessage, type ReportReason, type ReportReceipt, type ReportRoom } from '../../src/types/reports';

export type MessageReportDraft = { user: User; room: ReportRoom; target: ReportMessage; context: ReportMessage[] };

export function MessageReportDialog({ draft, dismiss }: { draft: MessageReportDraft; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController | null>(null);
  const title = useId();
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [context, setContext] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<ReportReceipt>();
  useLayoutEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => () => flight.current?.abort(), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!reason || flight.current || receipt) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setMessage('');
    const payload: ReportInput = {
      room: draft.room, target: draft.target, reason,
      context: draft.context.filter(({ id }) => context.includes(id)),
    };
    try {
      const signal = controller.signal;
      setReceipt(await requestSecurity<ReportReceipt>(draft.user, 'reports', signal, payload));
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PlatformControlError && error.code === 'report-daily-limit') {
        setMessage('本日の受付上限に達しました。日本時間の午前9時以降にお試しください。');
      } else if (error instanceof PlatformControlError && error.status === 404) {
        setMessage('投稿や会話へのアクセスを確認できませんでした。画面を閉じて対象を確認してください。');
      } else {
        setMessage('通報の受付を確認できませんでした。接続を確認して、もう一度お試しください。');
      }
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <dialog ref={dialog} aria-labelledby={title} onClose={dismiss}
    onCancel={(event) => { if (flight.current) event.preventDefault(); }}
    className="covo-attachment-preview animate-dc-pop m-auto max-h-[86dvh] w-[min(28rem,calc(100%_-_1.5rem))] overflow-y-auto rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-floating)] p-4 text-[var(--dc-text-primary)] shadow-2xl sm:p-6">
    <div className="mb-3 flex items-center gap-2"><Flag size={19} aria-hidden="true" /><h2 id={title} className="font-semibold">メッセージを通報</h2></div>
    {receipt ? <div className="space-y-3">
      <p role="status" className="text-sm">{receipt.duplicate ? 'このメッセージはすでに通報済みです。' : '通報を受け付けました。'}</p>
      <p className="break-all text-xs text-[var(--dc-text-secondary)]">受付ID {receipt.id}</p>
      <button type="button" className="covo-primary min-h-11" onClick={() => dialog.current?.close()}>閉じる</button>
    </div> : <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-[var(--dc-text-secondary)]">選んだ投稿の抜粋、投稿とアカウントを識別する情報、選んだ理由を運営に共有します。</p>
      <div className="rounded-xl border border-[var(--dc-border-subtle)] p-3">
        <p className="mb-1 text-xs font-semibold">通報対象</p>
        <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm">{draft.target.excerpt || '添付付きの投稿（本文の抜粋なし）'}</p>
      </div>
      <details className="text-xs text-[var(--dc-text-secondary)]">
        <summary className="cursor-pointer">共有される識別情報</summary>
        <p className="mt-1 break-all">自分のアカウントID {draft.user.uid}</p>
        <p className="break-all">対象の投稿ID {draft.target.id} · 投稿者ID {draft.target.author}</p>
        <p className="break-all">会話ID {draft.room.kind === 'dm' ? draft.room.thread : draft.room.server + ' / ' + draft.room.channel}</p>
        {draft.context.filter(({ id }) => context.includes(id)).map(({ id, author }) => <p key={id} className="break-all">文脈の投稿ID {id} · 投稿者ID {author}</p>)}
      </details>
      {draft.context.length > 0 && <fieldset className="space-y-2" disabled={busy}>
        <legend className="mb-1 text-sm font-semibold">一緒に送る文脈（任意）</legend>
        {draft.context.map(({ id, excerpt }) => <label key={id} className="flex min-h-11 items-start gap-3 rounded-lg border border-[var(--dc-border-subtle)] p-2 text-sm">
          <input type="checkbox" className="mt-1" checked={context.includes(id)}
            onChange={(event) => setContext(event.target.checked ? [...context, id] : context.filter((value) => value !== id))} />
          <span className="min-w-0 whitespace-pre-wrap break-words">{excerpt}</span>
        </label>)}
      </fieldset>}
      <label className="grid gap-1 text-sm">通報理由
        <select required disabled={busy} value={reason} className="covo-field w-full"
          onChange={(event) => setReason(event.currentTarget.value as ReportReason | '')}>
          <option value="">理由を選択</option>
          {Object.entries(reportReasons).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      {message && <p role="alert" className="text-sm">{message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => dialog.current?.close()}>キャンセル</button>
        <button type="submit" className="covo-primary min-h-11" disabled={busy || !reason}>{busy ? '送信中…' : '選んだ内容を通報'}</button>
      </div>
    </form>}
  </dialog>;
}
