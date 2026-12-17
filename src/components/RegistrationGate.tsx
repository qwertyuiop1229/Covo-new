import { useState } from 'react';
import type { User } from 'firebase/auth';
import { signOut } from 'firebase/auth';
import { auth, sendCovoVerificationEmail } from '../authClient';
import { PlatformControlError } from '../platformError';
import { useRestrictionTime } from '../hooks/useRestrictionTime';
import { isAccountUnavailable } from '../utils/accountStatus';
import type { AccessStatus } from '../types/accountAccess';

export function RegistrationGate({ user, status, update, wrongInviteAccount, continueWithoutInvite }: {
  user: User; status?: AccessStatus; wrongInviteAccount?:boolean; continueWithoutInvite?:()=>void;
  update: (op: 'status' | 'admit' | 'apply', code?: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent,setSent]=useState(false);
  const manual=!user.emailVerified && !status?.requested && !status?.admitted && !status?.rejected;
  async function verify(resend=false){
    if(busy || auth.currentUser!==user)return;
    setBusy(true);
    setError('');
    try{
      if(!sent || resend){await sendCovoVerificationEmail(user);setSent(true);return;}
      // reload() notifies Entry, which refreshes a stale credential before
      // asking the registration service to prepare the device.
      await user.reload();
      if(!user.emailVerified){setError('メール内のリンクを開いてから、もう一度確認してください。');return;}
    }catch{setError('確認できませんでした。時間をおいてもう一度お試しください。');}
    finally{setBusy(false);}
  }
  const restrictions = status?.restrictions;
  const now = useRestrictionTime(restrictions);
  const blocked = isAccountUnavailable(restrictions, now);
  const expired = status?.admitted && restrictions?.mode === 'suspended' && !blocked;
  const mode = status?.mode;
  const approval = !blocked && mode === 'approval';

  async function run(op: 'status' | 'apply') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await update(op);
    } catch (error) {
      const code = error instanceof PlatformControlError && error.code;
      setError(code === 'registration-closed' ? '現在は新しい登録を受け付けていません。'
            : '登録状態を確認できませんでした。時間をおいてお試しください。');
    } finally {
      setBusy(false);
    }
  }

  if(wrongInviteAccount)return <main className="grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-4 text-[var(--dc-text-primary)]">
    <section className="covo-section w-full max-w-md space-y-4">
      <h1 className="text-xl font-semibold">招待とログインのメールアドレスが違います</h1>
      <p className="break-all text-sm">ログイン中のメールアドレスは {user.email} です。</p>
      <p className="text-sm">招待で登録するには、ログアウトして招待先のメールアドレスでログインしてください。</p>
      {error && <p role="alert">{error}</p>}
      <button type="button" className="covo-primary min-h-11 w-full" onClick={()=>void signOut(auth).catch(()=>setError('ログアウトできませんでした。'))}>ログアウト</button>
      <button type="button" className="covo-secondary min-h-11 w-full" onClick={continueWithoutInvite}>招待を使わずに続ける</button>
    </section>
  </main>;

  return <main className="grid min-h-[100dvh] place-items-center bg-[var(--dc-bg-frame)] p-4 text-[var(--dc-text-primary)]">
    <section className="covo-section w-full max-w-md space-y-4" aria-labelledby="registration-gate">
      <h1 id="registration-gate" className="text-xl font-semibold">{expired ? '一時停止の期限が過ぎました' : blocked ? 'アカウントの利用を停止しています' : status?.requested ? '承認をお待ちください' : status?.rejected ? '申請が承認されませんでした' : manual && approval ? '登録を申請する' : 'Covoへの登録を確認'}</h1>
      <p className="break-all text-sm text-[var(--dc-text-secondary)]">{user.email}</p>
      <p className="text-sm">{expired ? '「状態を再確認」で現在の利用状態を確認してください。' : blocked ? (restrictions?.mode === 'suspended'
        ? '停止期限 ' + new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' }).format(restrictions.until)
        : '現在のアカウントはCovoを利用できません。')
        : mode==='closed' ? '現在は申請を受け付けていません。'
        : status?.requested ? '管理者に申請を送りました。この画面は閉じても大丈夫です。承認後は「承認状況を確認」を押すか、同じアカウントでログインしてください。'
        : status?.rejected ? '登録内容を確認して、必要なら再申請してください。' : manual && approval ? '確認メールを使わずに申請できます。管理者にはこのアドレスが未確認と表示されます。承認後はメールアドレスとパスワードでログインできます。' : '「状態を再確認」を押して、登録状況を確認してください。'}</p>
      {status?.requested && status.devicePrepared && !blocked && <p className="text-sm text-[var(--dc-text-secondary)]">承認後は、登録に使ったこのブラウザーで最初にログインしてください。</p>}
      {blocked && restrictions?.warning && <p className="whitespace-pre-wrap break-words text-sm">{restrictions.warning}</p>}
      {error && <p role="alert" className="text-sm">{error}</p>}
      {manual && approval && <button type="button" disabled={busy} className="covo-primary w-full min-h-11" onClick={()=>void run('apply')}>{busy?'処理中…':'確認メールなしで管理者に申請'}</button>}
      {manual && !blocked && !expired && <div className="space-y-2">
        {sent && <p role="status" className="text-sm">確認メールを送信しました。見当たらない場合は、迷惑メールもご確認ください。メールのリンクを開いたら、この画面に戻ってください。</p>}
        <button type="button" disabled={busy} className="covo-secondary min-h-11 w-full" onClick={()=>void verify()}>{sent?'メールの確認を完了する':'メールアドレスを確認してから申請'}</button>
        {sent && <button type="button" disabled={busy} className="covo-secondary min-h-11 w-full"
          onClick={()=>void verify(true)}>確認メールをもう一度送る</button>}
      </div>}
      {approval && status?.rejected && <button type="button" className="covo-primary min-h-11" disabled={busy} onClick={()=>void run('apply')}>再申請する</button>}
      <div className="flex flex-wrap gap-2">
        {!(manual && approval) && <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => void run('status')}>{busy?'確認中…':status?.requested?'承認状況を確認':'状態を再確認'}</button>}
        <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => void signOut(auth).catch(() => setError('ログアウトできませんでした。'))}>ログアウト</button>
      </div>
    </section>
  </main>;
}
