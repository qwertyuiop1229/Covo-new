import { useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { confirmPlatformUser, platformReauthentication } from '../services/platformControlClient';
import { requestWithTimeout } from '../services/securityApiClient';

export function SessionRevocationPanel({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const provider = platformReauthentication(user);
  if (!provider) return null;

  async function revoke(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || auth.currentUser !== user) return;
    submitting.current = true;
    const form = event.currentTarget;
    const password = String(new FormData(form).get('password') ?? '');
    form.reset();
    setBusy(true);
    setError('');
    let verified = false;
    try {
      await confirmPlatformUser(user, password);
      verified = true;
      await requestWithTimeout<void>(user, 'session/revoke', AbortSignal.timeout(20_000), {});
      if (auth.currentUser === user) await auth.signOut();
    } catch {
      if (auth.currentUser === user) setError(verified
        ? 'ログアウトの完了を確認できませんでした。まだ利用できる場合はもう一度お試しください。'
        : '本人確認が完了しませんでした。ログイン情報を確認して、もう一度お試しください。');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <section className="covo-section space-y-3" aria-labelledby="session-revocation-heading">
    <h3 id="session-revocation-heading" className="font-bold">ログイン中の端末</h3>
    <p className="text-sm text-[var(--dc-text-secondary)]">
      すべての端末とブラウザーからログアウトできます。再ログインすると、登録済み端末の鍵を引き続き使えます。
    </p>
    {!open ? <button type="button" className="covo-secondary min-h-11" onClick={() => setOpen(true)}>
      すべての端末からログアウト
    </button> : <form className="space-y-3" onSubmit={revoke} aria-busy={busy}>
      <p className="text-sm">本人確認が終わると、この画面も閉じます。</p>
      {provider === 'password' && <label className="block text-sm">
        ログインパスワード
        <input className="covo-field mt-1 w-full" name="password" type="password" autoComplete="current-password" required disabled={busy} />
      </label>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="covo-primary min-h-11" disabled={busy}>
          {busy ? '確認しています…' : provider === 'google' ? 'Googleで確認してログアウト' : '本人確認してログアウト'}
        </button>
        <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => { setOpen(false); setError(''); }}>キャンセル</button>
      </div>
    </form>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
