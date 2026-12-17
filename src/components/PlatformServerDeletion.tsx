import { LoadingStatus } from './LoadingStatus';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, PlatformControlError, platformReauthentication, requestPlatform } from '../services/platformControlClient';

const stages = { ready: '削除を開始できます', channels: 'チャンネルと履歴を削除中', associated: '所属・招待・設定を整理中',
  legacy: '旧データを整理中', final: 'サーバー本体と作成枠を確定中', complete: '削除完了' } as const;
type Job = { name: string; stage: keyof typeof stages; revision: number };

export function PlatformServerDeletion({ user, server, onClose }: { user: User; server: string; onClose(refresh: boolean): void }) {
  const path = 'servers/' + server + '/deletion';
  const lifetime = useRef<AbortController>(null);
  const attempted = useRef(false);
  const [job, setJob] = useState<Job>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const provider = platformReauthentication(user);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void requestPlatform<Job>(user, path, controller.signal).then((result) => {
      if (!controller.signal.aborted) setJob(result);
    }).catch(() => {
      if (!controller.signal.aborted) setError('削除状況を取得できませんでした。');
    });
    return () => controller.abort();
  }, [user, path, reload]);

  async function proceed(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || !job || job.stage === 'complete' || busy || !provider) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const reason = String(data.get('reason') ?? '').trim();
    if (job.stage === 'ready' && (confirmation.trim() !== server || !reason)) {
      setError('正しいサーバーIDと削除理由を入力してください。'); return;
    }
    setError('');
    setBusy(true);
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
      if (signal.aborted) return;
      attempted.current = true;
      let next = job.stage === 'ready' ? await requestPlatform<Job>(user, path, signal,
        { action: 'start', confirmation: server, reason }) : job;
      setJob(next);
      // Keep each foreground operation short. The next operator can continue from the saved revision.
      for (let step = 0; step < 4 && next.stage !== 'complete' && !signal.aborted; step++) {
        next = await requestPlatform<Job>(user, path, signal, { action: 'advance', revision: next.revision });
        setJob(next);
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure instanceof PlatformControlError && (failure.status === 401 || failure.status === 403)
        ? '権限または本人確認を更新してから再開してください。' : '処理を確認できませんでした。削除状況を読み直して再開できます。');
    } finally {
      const password = form.elements.namedItem('password');
      if (password instanceof HTMLInputElement) password.value = '';
      if (!signal.aborted) setBusy(false);
    }
  }

  return <section className="min-w-0 space-y-4 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:p-4" aria-label="運営によるサーバー削除">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">サーバー削除</h3>
      <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => onClose(attempted.current || job?.stage !== 'ready' || !!error)}>閉じる</button>
    </div>
    <p className="break-all text-sm text-[var(--dc-text-secondary)]">{job?.name ?? server} · {server}</p>
    {job && <p role="status" className="text-sm">{stages[job.stage]}</p>}
    {!job && !error && <LoadingStatus>削除状況を確認中…</LoadingStatus>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {error && <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => {
      setError(''); setReload((count) => count + 1);
    }}>削除状況を読み直す</button>}
    {job && job.stage !== 'complete' && <form onSubmit={proceed}>
      <fieldset disabled={busy || !provider} className="grid min-w-0 gap-3">
        {job.stage === 'ready' && <>
          <p className="text-sm">削除を始めるとメンバーは利用できなくなります。サーバーデータは復元できません。</p>
          <label className="grid gap-1 text-sm">確認用サーバーID
            <input name="confirmation" className="covo-field w-full" required maxLength={128} value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">削除理由
            <input name="reason" className="covo-field w-full" required maxLength={200} />
          </label>
        </>}
        {provider === 'password' && <label className="grid gap-1 text-sm">ログインパスワード
          <input name="password" type="password" className="covo-field w-full" autoComplete="current-password" required />
        </label>}
        <button className="covo-primary min-h-11 justify-self-end">{busy ? '処理中…' : job.stage === 'ready'
          ? '本人確認して削除を始める' : '本人確認して削除を続ける'}</button>
      </fieldset>
    </form>}
  </section>;
}
