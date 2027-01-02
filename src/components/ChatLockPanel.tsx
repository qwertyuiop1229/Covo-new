import {prefersPassword} from '../sessionAdmission';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { EmailAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, type User } from 'firebase/auth';
import { LockKeyhole } from 'lucide-react';
import { auth, googleProvider } from '../firebase';
import { finishChatUnlock, lockChat } from '../security/chatLock';
import { autoLockMinutes, setAutoLockMinutes, useAutoLockMinutes } from '../security/chatAutoLock';
import { chatPinStore, isChatPin } from '../security/chatPin';

export function ChatLockPanel({ user, marker, googleOnly = false }: { user: User; marker: string | null; googleOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pinStatus, setPinStatus] = useState<'unset' | 'ready' | 'blocked'>();
  const [editingPin, setEditingPin] = useState(false);
  const pinStore = useMemo(() => chatPinStore(user.uid), [user.uid]);
  const minutes = useAutoLockMinutes(user.uid);
  const running = useRef(false);
  const [usePassword,setUsePassword]=useState(()=>prefersPassword(user));
  const hasGoogle = user.providerData.some(({ providerId }) => providerId === 'google.com');
  const password = !googleOnly && Boolean(user.email && user.providerData.some(({ providerId }) => providerId === 'password'));
  const google=hasGoogle && !(password && usePassword);
  useEffect(() => {
    if (!google && !password) return;
    let active = true;
    function refresh() {
      void pinStore.status().then((status) => {
        if (active) setPinStatus(status);
      }).catch(() => {
        if (active) setPinStatus(undefined);
      });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [google, password, pinStore]);
  if (!google && !password) return null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current || auth.currentUser !== user) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const action = ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ?? '';
    const pin = String(values.get('pin') ?? '');
    if (action === 'save-pin' && (!isChatPin(pin) || pin !== values.get('confirmPin'))) {
      setError('同じ4桁または6桁の数字を入力してください。');
      return;
    }
    const secret = String(values.get('password') ?? '');
    form.reset();
    running.current = true;
    setBusy(true);
    setError('');
    try {
      const isCurrent = () => auth.currentUser === user;
      if (marker && action === 'pin') {
        const result = await pinStore.unlock(pin, marker, isCurrent);
        if (result === 'opened') return;
        if (result === 'blocked') setPinStatus('blocked');
        setError(result === 'incorrect' ? 'PINが一致しません。' : 'PINで解除できません。ログインの本人確認を使ってください。');
      } else if (!marker && action === 'lock') {
        await lockChat(user.uid);
      } else {
        if (google) await reauthenticateWithPopup(user, googleProvider);
        else await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email!, secret));
        if (marker) {
          // The account fallback must work even if the local PIN database is unavailable.
          await pinStore.resetFailures(marker, isCurrent).catch(() => undefined);
          await finishChatUnlock(user.uid, marker, isCurrent);
        } else if (action === 'save-pin' || action === 'remove-pin') {
          await pinStore.configure(action === 'save-pin' ? pin : null, isCurrent);
          setPinStatus(await pinStore.status());
          setEditingPin(false);
        }
      }
    } catch {
      if (action === 'pin') setError('PINで解除できません。ログインの本人確認を使ってください。');
      else if (action === 'lock') setError('このブラウザーでロック状態を保存できませんでした。');
      else if (marker) setError('本人確認を完了できませんでした。もう一度お試しください。');
      else setError('本人確認または設定の保存を完了できませんでした。もう一度お試しください。');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return <section className="covo-section w-full max-w-md space-y-3" aria-label="暗号化チャットのロック">
    <h2 className="flex items-center gap-2 font-bold"><LockKeyhole size={18} aria-hidden="true" />
      {marker ? 'チャットをロック中' : '暗号化チャットのロック'}
    </h2>
    <p className="text-sm text-[var(--dc-text-secondary)]">
      {marker ? (pinStatus === 'ready' ? 'PIN またはログイン時のアカウントで解除できます。' : 'ログイン中のアカウントで本人確認すると、チャットに戻れます。')
        : '席を離れるときに、ログインしたままこの端末の Covo で会話を隠せます。再開には本人確認が必要です。'}
    </p>
    {password && hasGoogle && (marker || editingPin) && <button type="button" className="covo-secondary min-h-11" disabled={busy}
      onClick={()=>{setUsePassword(google);setError('');}}>{google?'パスワードで本人確認する':'Googleで本人確認する'}</button>}
    {marker && pinStatus === 'ready' && <form className="grid gap-2" autoComplete="off" onSubmit={(event) => void submit(event)}>
      <label className="grid gap-1 text-sm">チャットのPIN
        <input name="pin" className="covo-field" type="password" inputMode="numeric" pattern="[0-9]{4}|[0-9]{6}" maxLength={6} required disabled={busy} />
      </label>
      <button value="pin" className="covo-primary min-h-11 justify-self-start" disabled={busy}>PINで開く</button>
    </form>}
    {marker && pinStatus === 'blocked' && <p className="text-sm">PINの試行上限に達しました。ログインの本人確認を使ってください。</p>}
    <form className="grid gap-2" onSubmit={(event) => void submit(event)}>
      {marker && !google && <label className="grid gap-1 text-sm">ログインパスワード
        <input name="password" className="covo-field" type="password" autoComplete="current-password" required disabled={busy} />
      </label>}
      <button value={marker ? 'account' : 'lock'} className={marker && pinStatus !== 'ready' ? 'covo-primary min-h-11' : 'covo-secondary min-h-11 justify-self-start'} disabled={busy}>
        {busy ? '確認中…' : marker ? (google ? 'Googleで本人確認して開く' : '本人確認して開く') : '今すぐロック'}
      </button>
    </form>
    {!marker && <label className="grid gap-1 text-sm">
      バックグラウンドから戻るときの自動ロック
      <select className="covo-field w-full" value={minutes} disabled={busy} onChange={(event) => {
        setError('');
        try { setAutoLockMinutes(user.uid, Number(event.currentTarget.value)); }
        catch { setError('自動ロックの設定を保存できませんでした。'); }
      }}>
        {autoLockMinutes.map((value) => <option key={value} value={value}>{value ? value + '分後' : 'オフ'}</option>)}
      </select>
      <span className="text-xs text-[var(--dc-text-secondary)]">このタブを指定時間以上離れて戻ると、このブラウザーのチャットをロックします。</span>
    </label>}
    {!marker && pinStatus !== undefined && <div className="space-y-2">
      <button type="button" className="covo-secondary min-h-11" aria-expanded={editingPin} disabled={busy}
        onClick={() => { setError(''); setEditingPin(!editingPin); }}>
        {pinStatus === 'unset' ? 'チャットのPINを設定' : 'チャットのPINを変更・解除'}
      </button>
      {editingPin && <form className="grid gap-2" autoComplete="off" onSubmit={(event) => void submit(event)}>
        <p className="text-sm text-[var(--dc-text-secondary)]">PINはこのブラウザーの画面ロック専用です。端末の暗号鍵や履歴の復旧には使えません。</p>
        <label className="grid gap-1 text-sm">新しいPIN（4桁または6桁）
          <input name="pin" className="covo-field" type="password" inputMode="numeric" maxLength={6} required disabled={busy} />
        </label>
        <label className="grid gap-1 text-sm">新しいPIN（確認）
          <input name="confirmPin" className="covo-field" type="password" inputMode="numeric" maxLength={6} required disabled={busy} />
        </label>
        {!google && <label className="grid gap-1 text-sm">本人確認用のログインパスワード
          <input name="password" className="covo-field" type="password" autoComplete="current-password" disabled={busy} />
        </label>}
        <div className="flex flex-wrap gap-2">
          <button value="save-pin" className="covo-primary min-h-11" disabled={busy}>本人確認してPINを保存</button>
          {pinStatus !== 'unset' && <button value="remove-pin" formNoValidate className="covo-secondary min-h-11" disabled={busy}>本人確認してPINを解除</button>}
        </div>
      </form>}
    </div>}
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
