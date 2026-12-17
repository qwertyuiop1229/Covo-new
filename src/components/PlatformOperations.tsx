import { LoadingStatus } from './LoadingStatus';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, PlatformControlError, platformReauthentication, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import { maintenanceLabels, releaseLabels, rolloutLabels, type ServiceOperations } from '../types/serviceOperations';

const localTime = (at: number) => {
  const time = new Date(at);
  return new Date(at - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export function PlatformOperations({ user }: { user: User }) {
  const [current, setCurrent] = useState<ServiceOperations>();
  const [draft, setDraft] = useState<ServiceOperations>();
  const [pending, setPending] = useState<{ id: string; data: ServiceOperations }>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | undefined>(undefined);
  const review = useRef<HTMLHeadingElement>(null);
  const provider = platformReauthentication(user);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (pending) review.current?.focus(); }, [pending]);
  useEffect(() => {
    const controller = new AbortController();
    void requestPlatform<ServiceOperations>(user, 'operations', controller.signal, { op: 'read' }).then((state) => {
      if (controller.signal.aborted) return;
      setCurrent(state);
      setDraft(state);
      setLoading(false);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setError('運用設定を読み込めませんでした。権限と接続を確認してください。');
      setLoading(false);
    });
    return () => controller.abort();
  }, [user, refresh]);

  function reload() {
    setError('');
    setNotice('');
    setCurrent(undefined);
    setDraft(undefined);
    setPending(undefined);
    setLoading(true);
    setRefresh((value) => value + 1);
  }

  function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !current || pending || busy) return;
    const data = new FormData(event.currentTarget);
    const testers = String(data.get('testers') ?? '').trim().split(/\s+/).filter(Boolean);
    if (testers.length > 64 || testers.join(',').length > 3000 || new Set(testers).size !== testers.length || testers.some((uid) => !/^[A-Za-z0-9_-]{1,128}$/.test(uid))) {
      setError('テストユーザーは半角のアカウントIDを1行に1件ずつ、重複なしで64件、合計3,000文字まで入力してください。');
      return;
    }
    const next = { ...draft, testers };
    if (draft.notice) {
      const readTime = (key: 'start' | 'end') => {
        const value = String(data.get(key));
        return current.notice && localTime(current.notice[key]) === value ? current.notice[key] : Date.parse(value);
      };
      const start = readTime('start');
      const end = readTime('end');
      const title = String(data.get('title')).trim();
      const text = String(data.get('text')).trim();
      if (!title || !text || !(end > start) || end - start > 90 * 86_400_000) {
        setError('お知らせの見出し・本文と、開始から終了までが90日以内の掲載期間を入力してください。');
        return;
      }
      next.notice = { title, text, start, end, audience: data.get('audience') === 'test' ? 'test' : 'all' };
    }
    setError('');
    setNotice('');
    if (Object.entries(next.maintenance).every(([key, value]) => current.maintenance[key as keyof typeof maintenanceLabels] === value)
      && Object.entries(next.rollout).every(([key, value]) => current.rollout[key as keyof typeof rolloutLabels] === value)
      && testers.length === current.testers.length && testers.every((uid) => current.testers.includes(uid))
      && next.notice?.title === current.notice?.title && next.notice?.text === current.notice?.text
      && next.notice?.start === current.notice?.start && next.notice?.end === current.notice?.end
      && next.notice?.audience === current.notice?.audience) {
      setNotice('設定に変更はありません。');
      return;
    }
    setPending({ id: crypto.randomUUID(), data: next });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || !provider || request.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const reason = String(fields.get('reason') ?? '').trim();
    if (!reason) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await confirmPlatformUser(user, String(fields.get('password') ?? ''));
      controller.signal.throwIfAborted();
      await requestPlatform<void>(user, 'operations', controller.signal, {
        op: 'save', requestId: pending.id, reason, settings: pending.data,
      });
      reload();
      setNotice('運用設定を反映しました。');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PlatformControlError && error.status === 409) {
        reload();
        setError('別の操作で設定が変わりました。最新の設定を確認してください。');
      } else if (error instanceof PlatformControlError && [401, 403].includes(error.status) && error.code !== 'reauthentication-required') {
        setPending(undefined);
        setCurrent(undefined);
        setDraft(undefined);
        setError('運用設定を変更する権限がありません。');
      } else {
        setError('変更を確認できませんでした。接続や本人確認を確かめてお試しください。');
      }
    } finally {
      request.current = undefined;
      const field = form.elements.namedItem('password');
      if (field instanceof HTMLInputElement) field.value = '';
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const previewMaintenance = pending && Object.entries(maintenanceLabels).filter(([key]) => pending.data.maintenance[key as keyof ServiceOperations['maintenance']]);
  const now = Date.now();
  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-operations">
    <h2 className="font-bold" id="platform-operations">サービス運用</h2>
    {loading && <LoadingStatus>運用設定を確認中…</LoadingStatus>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {!loading && !draft && <button type="button" className="covo-secondary min-h-11" onClick={reload}>再読み込み</button>}
    {draft && current && <form onChange={() => { setNotice(''); setError(''); }} key={current.revision} onSubmit={preview} className="space-y-5">
      <fieldset disabled={busy || !!pending} className="space-y-2">
        <legend className="mb-1 font-semibold">メンテナンス</legend>
        {Object.entries(maintenanceLabels).map(([key, label]) => {
          const feature = key as keyof ServiceOperations['maintenance'];
          return <label key={key} className="flex min-h-11 items-center gap-2 rounded-lg border border-[var(--dc-border-subtle)] px-3 text-sm">
            <input type="checkbox" checked={draft.maintenance[feature]} onChange={(event) =>
              setDraft({ ...draft, maintenance: { ...draft.maintenance, [feature]: event.target.checked } })} />{label}を停止
          </label>;
        })}
      </fieldset>
      <fieldset disabled={busy || !!pending} className="space-y-3">
        <legend className="mb-1 font-semibold">機能の公開範囲</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {Object.entries(rolloutLabels).map(([key, label]) => {
            const feature = key as keyof ServiceOperations['rollout'];
            return <label key={key} className="grid gap-1 text-sm">{label}
              <select className="covo-field w-full" value={draft.rollout[feature]} onChange={(event) => setDraft({
                ...draft, rollout: { ...draft.rollout, [feature]: event.target.value as ServiceOperations['rollout'][typeof feature] },
              })}>
                {Object.entries(releaseLabels).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
              </select>
            </label>;
          })}
        </div>
        <label className="grid gap-1 text-sm">テストユーザーのアカウントID
          <textarea name="testers" defaultValue={current.testers.join('\n')} rows={4} maxLength={3064} spellCheck={false} className="covo-field w-full"
            placeholder="1行に1アカウント" />
        </label>
      </fieldset>
      <fieldset disabled={busy || !!pending} className="space-y-3">
        <legend className="mb-1 font-semibold">お知らせ</legend>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={!!draft.notice} onChange={(event) => setDraft({
            ...draft, notice: event.target.checked ? current.notice ?? { title: '', text: '', start: now, end: now + 86_400_000, audience: 'all' } : null,
          })} />お知らせを掲載する
        </label>
        {draft.notice && <>
          <label className="grid gap-1 text-sm">見出し<input name="title" required maxLength={80} defaultValue={draft.notice.title} className="covo-field w-full" /></label>
          <label className="grid gap-1 text-sm">本文<textarea name="text" required maxLength={600} defaultValue={draft.notice.text} rows={4} className="covo-field w-full" /></label>
          <label className="grid gap-1 text-sm">掲載対象
            <select className="covo-field" name="audience" defaultValue={draft.notice.audience}><option value="all">全利用者</option><option value="test">テストユーザー</option></select>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="grid gap-1 text-sm">開始（端末の時刻）<input name="start" type="datetime-local" required defaultValue={localTime(draft.notice.start)} className="covo-field min-w-0" /></label>
            <label className="grid gap-1 text-sm">終了（端末の時刻）<input name="end" type="datetime-local" required defaultValue={localTime(draft.notice.end)} className="covo-field min-w-0" /></label>
          </div>
        </>}
      </fieldset>
      <button type="submit" className="covo-secondary min-h-11" disabled={busy || !!pending}>変更内容を確認</button>
    </form>}
    {pending && <form onSubmit={(event) => void save(event)} className="space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3">
      <h3 ref={review} tabIndex={-1} className="font-semibold">運用設定の変更を確認</h3>
      <p className="text-sm">停止対象　{previewMaintenance?.map(([, label]) => label).join('、') || 'なし'}</p>
      <ul className="grid gap-1 text-sm sm:grid-cols-2">{Object.entries(rolloutLabels).map(([key, label]) => <li key={key}>
        {label} · {releaseLabels[pending.data.rollout[key as keyof ServiceOperations['rollout']]]}
      </li>)}</ul>
      <p className="text-sm">テスト対象　{pending.data.testers.length}アカウント</p>
      {pending.data.notice && <div className="rounded-lg border border-[var(--dc-border-subtle)] p-2 text-sm">
        <p className="text-xs">掲載対象　{pending.data.notice.audience === 'test' ? 'テストユーザーのみ' : '全利用者'}</p>
        <p className="break-words font-semibold">{pending.data.notice.title}</p>
        <p className="whitespace-pre-wrap break-words">{pending.data.notice.text}</p>
        <p className="mt-1 text-xs text-[var(--dc-text-secondary)]">{new Date(pending.data.notice.start).toLocaleString('ja-JP')} 〜 {new Date(pending.data.notice.end).toLocaleString('ja-JP')}</p>
      </div>}
      <label className="grid gap-1 text-sm">変更理由（監査ログに記録）<input name="reason" maxLength={200} required className="covo-field w-full" /></label>
      {provider === 'password' && <label className="grid gap-1 text-sm">現在のパスワード
        <input name="password" required type="password" autoComplete="current-password" className="covo-field w-full" />
      </label>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy} className="covo-secondary min-h-11" onClick={() => setPending(undefined)}>戻る</button>
        <button type="submit" disabled={busy || !provider} className="covo-primary min-h-11">本人確認して反映</button>
      </div>
    </form>}
  </section>;
}
