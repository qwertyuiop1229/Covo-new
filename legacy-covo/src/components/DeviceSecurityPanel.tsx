import { useEffect, useState, type FormEvent } from 'react';
import { DeviceKeyError, MIN_DEVICE_PASSPHRASE_LENGTH } from '../crypto/deviceKeys';
import type { createDeviceEnrollment, DeviceStatus } from '../crypto/deviceEnrollment';
import { announceDeviceEnrollment } from '../hooks/useRememberedDeviceUnlock';

type Status = DeviceStatus | { kind: 'checking' | 'unavailable' | 'unsupported' };

const statusText: Record<Status['kind'], string> = {
  checking: '端末と登録情報を確認中…',
  setup: 'このアカウントに最初の端末を登録できます。',
  pending: '鍵はこの端末に保存済みです。パスフレーズを入力して公開鍵登録を再開してください。',
  registered: 'この端末の公開鍵は登録済みです。',
  recovery: 'このブラウザーは未登録です。下の「新しい端末」から、登録済みの端末と連携してください。',
  conflict: '保存した鍵とサーバーの登録情報が一致しません。鍵を保全するため登録を停止しました。',
  unavailable: '登録情報を確認できません。接続を確認してから再試行してください。',
  unsupported: '端末鍵の保存には、HTTPS と Web Crypto、IndexedDB に対応したブラウザーが必要です。',
};

const inputStyle = 'rounded-lg border border-[var(--dc-border-strong)] bg-[var(--dc-bg-input)] px-3 py-2 text-sm text-[var(--dc-text-primary)] outline-none focus:border-[var(--dc-brand)]';
const buttonStyle = 'rounded-lg border border-[var(--dc-border-strong)] bg-[var(--dc-bg-elevated)] px-4 py-2 text-sm font-semibold text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)] focus-visible:outline focus-visible:outline-[var(--dc-brand)] disabled:opacity-50';

function errorMessage(error: unknown): string {
  if (error instanceof DeviceKeyError) {
    if (error.reason === 'passphrase') return '端末用パスフレーズは16〜256文字で入力してください。';
    if (error.reason === 'unlock') return '端末鍵を開けませんでした。パスフレーズとこの端末の保存状態を確認してください。';
    if (error.reason === 'integrity') return '保存した端末鍵の整合性を確認できません。';
    return statusText.unsupported;
  }
  if (error instanceof DOMException && error.name === 'ConstraintError') {
    return '別のタブで端末鍵が保存されました。画面を読み直してください。';
  }
  return '処理を完了できませんでした。通信とブラウザーの保存設定を確認してください。';
}

export function DeviceSecurityPanel({ enrollment, onDirectoryKnown, recoveryAvailable }: {
  enrollment: ReturnType<typeof createDeviceEnrollment>;
  onDirectoryKnown?: () => void;
  recoveryAvailable?: boolean;
}) {
  const [status, setStatus] = useState<Status>({ kind: 'checking' });
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [manualSetup, setManualSetup] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB) {
      setStatus({ kind: 'unsupported' });
      return;
    }
    setStatus({ kind: 'checking' });
    const unavailable = () => {
      if (cancelled) return;
      cancelled = true;
      window.clearTimeout(timeout);
      setStatus({ kind: 'unavailable' });
    };
    const timeout = window.setTimeout(unavailable, 10_000);
    enrollment.inspect().then((next) => {
      if (cancelled) return;
      window.clearTimeout(timeout);
      setStatus(next);
    }, unavailable);
    return () => { cancelled = true; window.clearTimeout(timeout); };
  }, [enrollment, retry]);

  useEffect(() => {
    if (status.kind === 'registered' || status.kind === 'recovery' || status.kind === 'conflict' || status.kind === 'unavailable') {
      onDirectoryKnown?.();
    }
  }, [status.kind, onDirectoryKnown]);

  const isSetup = status.kind === 'setup';
  const isRegistered = status.kind === 'registered';
  const managed = (status.kind === 'registered' || status.kind === 'pending') && status.browserManaged;
  const offerGenerated = (isSetup && !manualSetup) || (status.kind === 'pending' && managed);

  async function generate() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await enrollment.registerGenerated();
      setStatus(result);
      if (result.kind === 'registered') {
        setNotice({ message: '公開鍵を登録しました。このブラウザーではログイン後にチャットの鍵が開きます。', error: false });
        announceDeviceEnrollment();
        void navigator.storage?.persist?.().catch(() => undefined);
      }
    } catch (error) {
      setNotice({ message: errorMessage(error), error: true });
      setRetry((value) => value + 1);
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const passphrase = String(values.get('passphrase') ?? '');
    const confirmation = String(values.get('confirmation') ?? '');
    if (isSetup && passphrase !== confirmation) {
      form.querySelector<HTMLInputElement>('[name=confirmation]')?.focus();
      setNotice({ message: '入力したパスフレーズが一致しません。', error: true });
      return;
    }
    form.reset();
    setNotice(null);
    setBusy(true);
    try {
      const result = await (isRegistered ? enrollment.verifyLocal(passphrase) : enrollment.register(passphrase));
      setStatus(result);
      if (result.kind === 'registered') {
        setNotice({
          message: isRegistered ? 'この端末に保存した鍵を開けることを確認しました。' : '端末鍵を保存し、公開鍵を登録しました。',
          error: false,
        });
        if (!isRegistered) void navigator.storage?.persist?.().catch(() => undefined);
      }
    } catch (error) {
      setNotice({ message: errorMessage(error), error: true });
      // An interrupted first attempt may have committed the local record already.
      if (isSetup) setRetry((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  if (status.kind === 'recovery' && recoveryAvailable) return null;
  return (
    <section aria-labelledby="device-keys-heading" className="covo-section covo-view space-y-4">
      <div className="space-y-1">
        <h3 id="device-keys-heading" className="text-base font-bold text-[var(--dc-text-primary)]">この端末の鍵</h3>
        <p role="status" className="text-sm text-[var(--dc-text-secondary)]">
          {status.kind === 'pending' && managed ? '端末鍵を保存済みです。公開鍵の登録を再開できます。' : statusText[status.kind]}
        </p>
      </div>
      {isRegistered && (
        <dl className="space-y-2 rounded-lg bg-[var(--dc-bg-elevated)] p-3 text-xs">
          <div>
            <dt className="font-semibold text-[var(--dc-text-primary)]">端末 ID</dt>
            <dd className="break-all font-mono text-[var(--dc-text-secondary)]">{status.deviceId}</dd>
          </div>
          <div>
            <dt className="font-semibold text-[var(--dc-text-primary)]">アカウント公開鍵の指紋</dt>
            <dd className="break-words font-mono text-[var(--dc-text-secondary)]">{status.fingerprint}</dd>
          </div>
        </dl>
      )}
      {offerGenerated && <div className="space-y-3">
        <p className="text-sm text-[var(--dc-text-secondary)]">
          個人用のブラウザーで設定してください。ブラウザーのデータを消去する前に、復旧手段を用意してください。
        </p>
        <div className="flex flex-wrap gap-2">
          <button className="covo-primary min-h-11" type="button" disabled={busy} onClick={() => void generate()}>
            {busy ? '処理中…' : isSetup ? 'この端末で暗号化を設定' : '公開鍵登録を再開'}
          </button>
          {isSetup && <button className={buttonStyle} type="button" disabled={busy}
            onClick={() => setManualSetup(true)}>端末用パスフレーズで設定</button>}
        </div>
      </div>}
      {isRegistered && managed && <p className="text-sm text-[var(--dc-text-secondary)]">
        このブラウザーは、ログイン後に端末鍵を自動で開きます。
      </p>}
      {(isSetup || isRegistered || status.kind === 'pending') && !offerGenerated && !managed && (
        <form onSubmit={submit} className="space-y-3" aria-busy={busy}>
          <label className="grid gap-1 text-xs font-semibold text-[var(--dc-text-primary)]">
            端末用パスフレーズ
            <input
              className={inputStyle}
              name="passphrase"
              type="password"
              required
              minLength={MIN_DEVICE_PASSPHRASE_LENGTH}
              maxLength={512}
              autoComplete={isSetup ? 'new-password' : 'current-password'}
              aria-describedby={isSetup ? 'device-passphrase-help' : undefined}
              disabled={busy}
            />
          </label>
          {isSetup && (
            <>
              <p id="device-passphrase-help" className="text-xs leading-relaxed text-[var(--dc-text-secondary)]">
                Firebase のログインとは別に、ランダムな単語を複数組み合わせた16文字以上のパスフレーズを使ってください。
                {recoveryAvailable
                  ? '登録後に復旧用バックアップを作成すると、端末を失った場合に鍵を復旧できます。'
                  : 'ブラウザーのデータを消去する前に、別の端末から鍵にアクセスできることを確認してください。'}
              </p>
              <label className="grid gap-1 text-xs font-semibold text-[var(--dc-text-primary)]">
                端末用パスフレーズ（確認）
                <input className={inputStyle} name="confirmation" type="password" required maxLength={512} autoComplete="new-password" disabled={busy} />
              </label>
            </>
          )}
          <button className={buttonStyle} type="submit" disabled={busy}>
            {busy ? '処理中…' : isRegistered ? '保存した鍵を確認' : isSetup ? '端末鍵を作成して登録' : '公開鍵登録を再開'}
          </button>
        </form>
      )}
      {status.kind === 'unavailable' && (
        <button className={buttonStyle} type="button" onClick={() => setRetry((value) => value + 1)}>
          登録状態を再確認
        </button>
      )}
      {notice && (
        <p role={notice.error ? 'alert' : 'status'} className="text-sm text-[var(--dc-text-secondary)]">
          {notice.message}
        </p>
      )}
    </section>
  );
}
