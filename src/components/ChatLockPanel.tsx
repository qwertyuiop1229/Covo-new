import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import { LockKeyhole } from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import { autoLockMinutes, setAutoLockMinutes, useAutoLockMinutes } from '../security/chatAutoLock';
import { chatPinStore, isChatPin } from '../security/chatPin';

type Operation = 'setup' | 'change' | 'remove' | 'lock' | 'unlock' | 'legacy';

function PinField({name, label, focus}: {name: string; label: string; focus?: boolean}) {
  return <label className="grid gap-1 text-sm">{label}
    <input name={name} className="covo-field w-full min-w-0 text-center tracking-widest" type="password"
      autoFocus={focus} inputMode="numeric" autoComplete="off" pattern="[0-9]{4,8}" maxLength={8}
      onPaste={e => { if (!isChatPin(e.clipboardData.getData('text'))) e.preventDefault(); }}
      placeholder="4〜8桁の数字" required />
  </label>;
}

export function ChatLockPanel({ user, marker, googleOnly = false }: { user: User; marker: string | null; googleOnly?: boolean }) {
  const store = useMemo(() => chatPinStore(user.uid), [user.uid]);
  const minutes = useAutoLockMinutes(user.uid);
  const [enabled, setEnabled] = useState<boolean>();
  const [edit, setEdit] = useState<'setup' | 'change' | 'remove'>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRef(false);
  const alive = useRef(false);
  const legacy = marker && !marker.startsWith('pin:') && enabled === false;
  const google = user.providerData.some(p => p.providerId === 'google.com');

  useEffect(() => {
    alive.current = true;
    let generation = 0;
    function refresh() {
      const id = ++generation;
      void store.configured().then(value => {
        if (alive.current && id === generation && !running.current) setEnabled(value);
      }).catch(() => {
        if (alive.current && id === generation) setError('端末の保存領域を確認できません。保存設定を確認してください。');
      });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { alive.current = false; generation++; window.removeEventListener('focus', refresh); };
  }, [store]);

  function select(next?: typeof edit) {
    setError('');
    setEdit(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>, action: Operation) {
    event.preventDefault();
    const current = () => alive.current && auth.currentUser === user;
    if (running.current || !current()) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const pin = String(values.get('pin') ?? '');
    if ((action === 'setup' || action === 'change') && (!isChatPin(pin) || pin !== values.get('confirmPin'))) {
      setError('確認用のPINが一致しません。もう一度入力してください。');
      return;
    }
    running.current = true;
    setBusy(true);
    setError('');
    form.reset();
    try {
      let result = 0;
      if (action === 'lock') {
        await store.lock(current);
      } else if (action === 'unlock' && marker) {
        result = await store.unlock(pin, marker, current);
      } else if (action === 'legacy' && marker && legacy) {
        // Only a pre-upgrade lock created without a PIN has this migration path.
        if (google) await reauthenticateWithPopup(user, googleProvider);
        else if (!googleOnly && user.email) await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, String(values.get('password'))));
        else throw new Error('Provider unavailable');
        await store.finishLegacy(marker, current);
      } else if (!marker && action === edit) {
        result = await store.configure(action === 'remove' ? null : pin, String(values.get('currentPin') ?? ''), current);
        if (!result) {
          setEnabled(action !== 'remove');
          select();
          if (action === 'remove' || action === 'setup') setAutoLockMinutes(user.uid, 0);
        }
      }
      if (result) {
        setError(result < 0 ? 'PINが一致しません。' : '入力回数が上限に達しました。' + Math.max(1, Math.ceil((result - Date.now()) / 1000)) + '秒後にお試しください。');
        form.querySelector('input')?.focus();
      }
    } catch {
      setError(action === 'legacy' ? '本人確認を完了できませんでした。もう一度お試しください。' : 'PINの操作を完了できませんでした。端末の保存設定を確認してください。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section className="covo-section w-full space-y-3" aria-label="暗号化チャットのロック">
    <h2 className="flex items-center gap-2 font-bold"><LockKeyhole size={18} aria-hidden="true" />
      {marker ? 'チャットをロック中' : 'チャットのロックと暗証番号'}
    </h2>
    {enabled === undefined ? !error && <p>設定を確認しています…</p> : marker ? (
      legacy ? <form onSubmit={e => void submit(e, 'legacy')}>
        <p>以前のロックを解除するため、一度だけ本人確認をしてください。</p>
        {!google && !googleOnly && <label>ログインパスワード<input className="covo-field" type="password" name="password" required /></label>}
        <button className="covo-primary" disabled={busy}>{google ? 'Googleで本人確認して開く' : '本人確認して開く'}</button>
      </form> : enabled ? <form autoComplete="off" onSubmit={e => void submit(e, 'unlock')}>
        <PinField name="pin" label="チャットのPIN" focus />
        <button className="covo-primary" disabled={busy}>PINで開く</button>
      </form> : <p>この端末のPINを読み込めません。保存データを確認してください。</p>
    ) : <>
      <p className="text-sm text-[var(--dc-text-secondary)]">この端末のチャットを数字4〜8桁のPINでロックできます。PINは端末内だけに保存されます。ログインパスワードでは解除できません。</p>
      {edit ? <form key={edit} autoComplete="off" className="grid gap-3 max-w-md" onSubmit={e => void submit(e, edit)}>
        {edit !== 'setup' && <PinField name="currentPin" label="現在のPIN" focus />}
        {edit !== 'remove' && <>
          <PinField name="pin" label="新しいPIN" focus={edit === 'setup'} />
          <PinField name="confirmPin" label="新しいPIN（確認）" />
          <p className="text-xs">忘れたPINは復元できません。覚えておける数字を選んでください。</p>
        </>}
        <div className="flex flex-wrap gap-2">
          <button className="covo-primary min-h-11" disabled={busy}>{edit === 'remove' ? 'PINを削除してオフにする' : 'PINを保存'}</button>
          <button className="covo-secondary min-h-11" type="button" disabled={busy} onClick={() => select()}>キャンセル</button>
        </div>
      </form> : !enabled ? <button className="covo-primary min-h-11" type="button" onClick={() => select('setup')}>PINを設定してロックを使う</button> : <>
        <form className="flex flex-wrap gap-2" onSubmit={e => void submit(e, 'lock')}>
          <button className="covo-primary min-h-11" disabled={busy}>今すぐロック</button>
          <button className="covo-secondary min-h-11" type="button" disabled={busy} onClick={() => select('change')}>PINを変更</button>
          <button className="covo-secondary min-h-11" type="button" disabled={busy} onClick={() => select('remove')}>ロックをオフにする</button>
        </form>
        <label className="grid gap-2 text-sm">バックグラウンドから戻るときの自動ロック
          <select className="covo-field w-full max-w-md" value={minutes} disabled={busy} onChange={e => {
            try { setAutoLockMinutes(user.uid, Number(e.currentTarget.value)); setError(''); }
            catch { setError('自動ロックの設定を保存できませんでした。'); }
          }}>
            {autoLockMinutes.map(value => <option key={value} value={value}>{value ? value + '分後' : 'オフ'}</option>)}
          </select>
        </label>
      </>}
    </>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
