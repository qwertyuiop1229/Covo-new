import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, PlatformControlError, platformReauthentication, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import type { RecoverySupportSummary } from '../types/recoverySupport';

export function PlatformRecoverySupport({ user }: { user: User }) {
  const [status, setStatus] = useState<{ uid: string; summary: RecoverySupportSummary }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const provider = platformReauthentication(user);
  useEffect(() => () => flight.current?.abort(), []);

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || flight.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const uid = String(fields.get('uid') ?? '').trim();
    const reason = String(fields.get('reason') ?? '').trim();
    if (!uid || !reason) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setStatus(undefined);
    setError('');
    try {
      await confirmPlatformUser(user, String(fields.get('password') ?? ''));
      controller.signal.throwIfAborted();
      const summary = await requestPlatform<RecoverySupportSummary>(user, 'recovery', controller.signal, {
        uid, reason, requestId: crypto.randomUUID(),
      });
      setStatus({ uid, summary });
    } catch (error) {
      if (!controller.signal.aborted) setError(error instanceof PlatformControlError && error.status === 404
        ? '指定したアカウントの復旧情報はありません。' : '状態を確認できませんでした。本人確認と閲覧権限を確認してください。');
    } finally {
      const password = form.elements.namedItem('password');
      if (password instanceof HTMLInputElement) password.value = '';
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-recovery">
    <h2 id="platform-recovery" className="font-bold">復旧支援</h2>
    <p className="text-sm text-[var(--dc-text-secondary)]">本人から依頼を受けたアカウントの登録端末と復旧設定を確認できます。閲覧は監査ログに残ります。</p>
    <form className="space-y-3" onSubmit={(event) => void lookup(event)}>
      <label className="grid gap-1 text-sm">アカウントID
        <input name="uid" onChange={() => { setStatus(undefined); setError(''); }} required pattern="[A-Za-z0-9_\-]{1,128}" maxLength={128} autoComplete="off" className="covo-field w-full" disabled={busy} />
      </label>
      <label className="grid gap-1 text-sm">確認理由
        <input name="reason" required maxLength={200} className="covo-field w-full" disabled={busy} />
        <span className="text-xs text-[var(--dc-text-secondary)]">鍵・回復コード・パスフレーズの記入は不要です。</span>
      </label>
      {provider === 'password' && <label className="grid gap-1 text-sm">現在のパスワード
        <input name="password" type="password" autoComplete="current-password" required className="covo-field w-full" disabled={busy} />
      </label>}
      <button type="submit" className="covo-primary min-h-11" disabled={busy || !provider}>{busy ? '確認中…' : '本人確認して状態を表示'}</button>
    </form>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {status && <div className="space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3 text-sm" role="status">
      <p className="break-all font-semibold">{status.uid}</p>
      {status.summary.account === 'deleting' ? <p>アカウント削除の記録があります。</p> : <dl className="grid grid-cols-[auto_1fr] gap-2">
        <dt>端末登録</dt><dd>{status.summary.devices === 'managed' ? '有効 ' + status.summary.activeDevices + '台、失効 ' + status.summary.revokedDevices + '台'
          : status.summary.devices === 'legacy' ? '旧形式の登録あり' : '登録なし'}</dd>
        <dt>復旧設定</dt><dd>{{ configured: 'バックアップ設定あり', absent: '未設定', unknown: '状態不明' }[status.summary.backup]}</dd>
      </dl>}
      <p className="text-[var(--dc-text-secondary)]">本人がログイン後、セキュリティセンターの手順で端末を追加・復旧します。</p>
    </div>}
  </section>;
}
