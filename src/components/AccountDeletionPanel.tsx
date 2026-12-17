import {deleteLocalAccountData} from '../security/deleteLocalAccountData';
import {closeChatDeviceSession} from '../services/deviceLifecycleClient';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { deleteUser, signOut, type User } from 'firebase/auth';
import { auth,firebaseConfig } from '../firebase';
import { confirmPlatformUser, platformReauthentication } from '../services/platformControlClient';
import { PlatformControlError, requestWithTimeout as requestSecurity, securityConfigured } from '../services/securityApiClient';
import { accountDeletionConfirmation, type AccountDeletionState } from '../types/accountDeletion';

type Operation = { op: 'status' } | { op: 'start'; confirmation: string } | { op: 'advance'; revision: number };
const endpoint = 'account/deletion';

export function AccountDeletionPanel({ user, resume = false, onClose }: { user: User; resume?: boolean; onClose?: () => void }) {
  const [state, setState] = useState<AccountDeletionState>();
  const [error, setError] = useState('');
  const [check, setCheck] = useState(0);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const provider = platformReauthentication(user);
  useEffect(() => {
    if (!securityConfigured) return;
    setError('');
    setState(undefined);
    const controller = new AbortController();
    void requestSecurity<AccountDeletionState>(user, endpoint, controller.signal, { op: 'status' }).then((status) => {
      if (!controller.signal.aborted) setState(status);
    }).catch(() => {
      if (!controller.signal.aborted) setError('削除の状態を読み込めませんでした。接続を確認して再試行してください。');
    });
    return () => { controller.abort(); pending.current?.abort(); };
  }, [user, check]);

  async function execute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!provider || !state || pending.current || (state.stage === 'ready' && confirmation !== accountDeletionConfirmation)) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    let submitted = false;
    const password = event.currentTarget.elements.namedItem('password');
    try {
      await confirmPlatformUser(user, password instanceof HTMLInputElement ? password.value : '');
      controller.signal.throwIfAborted();
      submitted = true;
      const send = (body: Operation) => requestSecurity<AccountDeletionState>(user, endpoint,
        controller.signal, body);
      let next = state.stage === 'ready' ? await send({ op: 'start', confirmation }) : state;
      // The next page submits only after the previous step has been confirmed.
      for (let step = 0; step < 8 && next.stage !== 'complete'; step++) {
        next = await send({ op: 'advance', revision: next.revision });
        if(next.stage==='self-delete'){
          await deleteUser(user);
          next={...next,stage:'complete'};
        }
        setState(next);
      }
      if(next.stage==='complete'){
        closeChatDeviceSession(user);
        const cleared=await deleteLocalAccountData(firebaseConfig.projectId,firebaseConfig.firestoreDatabaseId??'(default)',user.uid).catch(()=>false);
        if(!cleared)setError('サーバー上の削除は完了しました。このブラウザーの履歴消去を確認できませんでした。必要ならCovoのサイトデータを消してください。');
        else await signOut(auth);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (!submitted) {
        setError('本人確認を完了できませんでした。もう一度お試しください。');
        return;
      }
      const code = reason instanceof PlatformControlError ? reason.code : undefined;
      if (!code || !['deletion-server-membership', 'deletion-operator'].includes(code)) setState(undefined);
      setError(code === 'deletion-server-membership' ? '先に所有するサーバーを削除し、参加中のサーバーから退出してください。'
        : code === 'deletion-operator' ? '運営権限を持つアカウントです。運営権限の引き継ぎ・解除後にお試しください。'
          : '処理結果を確認できませんでした。状態を再確認して、保存された段階から再開できます。');
    } finally {
      if (password instanceof HTMLInputElement) password.value = '';
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section className="space-y-4" aria-label="アカウント削除">
    {state?.stage !== 'ready' && state && <p role="status" className="text-sm">
      {state.stage === 'complete' ? 'アカウントを削除しました。' : busy ? '削除を進めています…' : 'アカウントの利用を停止しました。削除を完了するには「本人確認して削除を続ける」を押してください。'}
    </p>}
    <p className="text-sm text-[var(--dc-text-secondary)]">
      プロフィール、個人設定、端末と鍵のバックアップ、サーバーにある相手とのDM履歴と添付を削除します。相手側からもサーバー上のDMが消えます。
      サーバーチャンネルの共有履歴、通報・監査記録、すでに他の端末に保存された履歴は残る場合があります。
    </p>
    {!securityConfigured && <p role="status" className="text-sm">アカウント削除サービスに接続できません。</p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    {!state && error && <button type="button" className="covo-secondary min-h-11" disabled={busy}
      onClick={() => { setError(''); setCheck((value) => value + 1); }}>削除の状態を再確認</button>}
    {securityConfigured && !state && !error && <p role="status">削除の状態を確認中…</p>}
    {state && state.stage !== 'complete' && <form onSubmit={(event) => void execute(event)} className="space-y-3">
      {state.stage === 'ready' && <label className="grid gap-1 text-sm">「{accountDeletionConfirmation}」と入力
        <input autoComplete="off" className="covo-field w-full" value={confirmation} disabled={busy}
          onChange={(event) => setConfirmation(event.target.value)} />
      </label>}
      {provider === 'password' && <label className="grid gap-1 text-sm">現在のパスワード
        <input name="password" type="password" autoComplete="current-password" required className="covo-field w-full" disabled={busy} />
      </label>}
      {!provider && <p className="text-sm">本人確認に対応するログイン方法が必要です。</p>}
      <button type="submit" className="covo-primary min-h-11" disabled={busy || !provider || (state.stage === 'ready' && confirmation !== accountDeletionConfirmation)}>
        {busy ? '処理中…' : state.stage === 'ready' ? '本人確認して削除を開始' : '本人確認して削除を続ける'}
      </button>
    </form>}
    {onClose && <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={onClose}>閉じる</button>}
    {(resume || state?.stage==='complete') && <button type="button" className="covo-secondary min-h-11" disabled={busy}
      onClick={() => void signOut(auth).catch(() => setError('ログアウトできませんでした。'))}>ログアウト</button>}
  </section>;
}
