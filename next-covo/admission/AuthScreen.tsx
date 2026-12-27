import {AccountSwitcher} from './AccountSwitcher';
// UI from src/components/AuthScreen.tsx. Keep Firebase scoped to this deployment.
import React, { useEffect, useRef, useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { Mail, Lock, User as UserIcon, AtSign, ArrowRight, RefreshCw, CheckCircle2, LogOut, Sparkles } from 'lucide-react';
import { auth, googleProvider, sendCovoVerificationEmail } from './auth-bridge';
import {deviceNameLimit,suggestedDeviceName} from './device-name';
import { formatFirebaseAuthErrorJa, HANDLE_MIN, HANDLE_MAX, isValidHandle, normalizeHandle } from '../../src/utils/authFields';

function loginError(code:string){
 if(code==='auth/user-disabled')return 'このアカウントは利用停止中か、旧版で使われていました。管理者に確認してください。';
 if(['auth/invalid-credential','auth/wrong-password','auth/user-not-found'].includes(code))return 'メールアドレスまたはパスワードを確認してください。Googleで登録した方は「Googleで続ける」からログインしてください。';
 return formatFirebaseAuthErrorJa(code);
}
interface AuthScreenProps {
  applyManually?:(deviceName:string)=>Promise<void>;
  pendingVerificationUser: FirebaseUser | null;
  onVerificationConfirmed: () => Promise<void>;
  onPrepareSignupHandle: (displayName: string, handle: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  applyManually,pendingVerificationUser,
  onVerificationConfirmed,
  onPrepareSignupHandle,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [deviceName,setDeviceName]=useState(()=>suggestedDeviceName());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const errorNotice=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(errorMsg)errorNotice.current?.scrollIntoView({block:'nearest'})},[errorMsg]);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [resetFeedback, setResetFeedback] = useState('');
  const [resetError, setResetError] = useState('');
  const checkingVerification = useRef<{user: FirebaseUser; promise: Promise<boolean>} | null>(null);

  function checkVerification(user: FirebaseUser) {
    const pending = checkingVerification.current;
    if (pending?.user === user) return pending.promise;
    const promise = (async () => {
      await user.reload();
      if (auth.currentUser !== user || !user.emailVerified) return false;
      await onVerificationConfirmed();
      return true;
    })();
    checkingVerification.current = {user, promise};
    const clear = () => {
      if (checkingVerification.current?.promise === promise) checkingVerification.current = null;
    };
    void promise.then(clear, clear);
    return promise;
  }

  useEffect(() => {
    if (!pendingVerificationUser) return;
    let lastCheck = -Infinity;
    const checkOnReturn = () => {
      if (document.hidden || auth.currentUser !== pendingVerificationUser || performance.now() - lastCheck < 1000) return;
      lastCheck = performance.now();
      void checkVerification(pendingVerificationUser).catch(() => {});
    };
    window.addEventListener('focus', checkOnReturn);
    document.addEventListener('visibilitychange', checkOnReturn);
    return () => {
      window.removeEventListener('focus', checkOnReturn);
      document.removeEventListener('visibilitychange', checkOnReturn);
    };
  }, [pendingVerificationUser, onVerificationConfirmed]);

  async function resetPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const address = email.trim();
    if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return;
    setBusy(true);
    setResetFeedback('');
    setResetError('');
    const acknowledge = () => setResetFeedback('再設定できるアカウントであれば、登録先に案内が届きます。受信トレイと迷惑メールをご確認ください。');
    try {
      await sendPasswordResetEmail(auth, address);
      acknowledge();
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'auth/user-not-found' || code === 'auth/user-disabled') acknowledge();
      else setResetError('現在案内を送れません。時間をおいて再度お試しください。');
    } finally {
      setBusy(false);
    }
  }

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {

      const code = (err as { code?: string })?.code ?? '';
      setErrorMsg(loginError(code));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMsg('有効なメールアドレスを入力してください。');
      return;
    }
    if (password.length < 6) {
      setErrorMsg('パスワードは6文字以上で入力してください。');
      return;
    }

    if (mode === 'register') {
      const cleanName = displayName.trim();
      const rawHandle = handle.trim().replace(/^@/, '').toLowerCase();
      if (!cleanName) {
        setErrorMsg('表示名を入力してください。');
        return;
      }
      if (!isValidHandle(rawHandle) || !isValidHandle(normalizeHandle(rawHandle))) {
        setErrorMsg('ユーザーIDは半角英数字とアンダースコアで3〜24文字です。前後のアンダースコアは除き、連続するものは1文字として数えます。');
        return;
      }
      const normalizedHandle = normalizeHandle(rawHandle);

      setBusy(true);
      try {

        const cred = await createUserWithEmailAndPassword(auth, trimmedEmail, password);
        if(auth.currentUser!==cred.user)return;
        onPrepareSignupHandle(cleanName, normalizedHandle);
        await updateProfile(cred.user, { displayName: cleanName });

      } catch (err: unknown) {
        const code = (err as { code?: string })?.code ?? '';
        setErrorMsg(loginError(code));
        if(code==='auth/email-already-in-use'){setPassword('');setMode('login');}
      } finally {
        setBusy(false);
      }
    } else {
      setBusy(true);
      try {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code ?? '';
        setErrorMsg(loginError(code));
      } finally {
        setBusy(false);
      }
    }
  };

  const handleCheckVerification = async () => {
    if (!pendingVerificationUser) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      if (!await checkVerification(pendingVerificationUser) && auth.currentUser === pendingVerificationUser) {
        setErrorMsg('まだメール認証が完了していません。受信トレイや迷惑メールフォルダをご確認ください。');
      }
    } catch {
      setErrorMsg('確認状態の取得に失敗しました。通信環境をご確認ください。');
    } finally {
      setBusy(false);
    }
  };

  const handleResendVerification = async () => {
    if (!pendingVerificationUser) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      await sendCovoVerificationEmail(pendingVerificationUser);
      setInfoMsg('確認メールを送信しました。');
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code ?? '';
      setErrorMsg(loginError(code));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="covo-auth-shell w-full flex flex-col justify-between p-4 sm:p-6 overflow-y-auto dc-scroll"
      style={{
        background:
          'radial-gradient(ellipse at 22% 12%, rgba(61, 81, 109, 0.24), transparent 54%), radial-gradient(ellipse at 85% 90%, rgba(37, 55, 78, 0.2), transparent 52%), var(--dc-bg-frame)',
      }}
    >
      <main className="covo-sign-in-main" data-auth-mode={pendingVerificationUser?"verification":mode}>
        <div className="covo-sign-in-card dc-floating-surface animate-dc-modal">
          {pendingVerificationUser ? (
            <div className="covo-verification-card space-y-5 text-left">
              <div className="covo-auth-heading">
                <span className="covo-auth-wordmark">Covo</span>
                <h1 className="text-xl font-bold text-[var(--dc-text-primary)]">
                  メールアドレスの確認待ち
                </h1>
                <p>確認メールのリンクを開いて、この画面に戻ってください。自動で進まない場合は「確認して続ける」を押してください。</p>
              </div>
              <div className="covo-verification-address">
                <Mail size={18} aria-hidden="true" />
                <span>{pendingVerificationUser.email}</span>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  ref={errorNotice}
                  className="covo-auth-error"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-[#43A25A]/15 border border-[#43A25A]/40 text-xs text-[var(--dc-green)] text-left">
                  {infoMsg}
                </div>
              )}

              <div className="covo-verification-actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCheckVerification}
                  className="covo-primary covo-auth-navy"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>確認して続ける</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResendVerification}
                  className="covo-secondary"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>確認メールを送る</span>
                </button>
                {applyManually && <>
                  <label className="grid gap-1 text-sm">この端末の名前（任意）<input name="deviceName" className="covo-field w-full" value={deviceName} onChange={event=>setDeviceName(event.target.value)} maxLength={deviceNameLimit} placeholder="例 自宅の端末" disabled={busy}/></label>
                  <button type="button" className="covo-secondary" disabled={busy} onClick={()=>void applyManually(deviceName)}>確認メールなしで管理者に申請</button>
                </>}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => signOut(auth)}
                  className="covo-auth-switch-account"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>別のアカウントでログイン</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="covo-auth-heading space-y-1">
                <span className="covo-auth-wordmark">Covo</span>
                <h1 className="text-xl font-bold text-[var(--dc-text-primary)]">
                  {mode === 'login' ? 'Covoへようこそ' : 'Covoアカウントを作成'}
                </h1>
                <p className="text-xs text-[var(--dc-text-muted)]">
                  {mode === 'login'
                    ? '登録したアカウントで続けてください'
                    : '登録後に管理者の承認が必要です。メールで登録する場合、次の画面で確認メールを使わずに申請できます。'}
                </p>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  ref={errorNotice}
                  className="covo-auth-error"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-[#43A25A]/15 border border-[#43A25A]/40 text-xs text-[var(--dc-green)] leading-relaxed">
                  {infoMsg}
                </div>
              )}

              <div className="covo-auth-columns">
                <div className="covo-auth-fields">
                  <h2>メールアドレスで{mode==="login"?"ログイン":"登録"}</h2>
              <form onSubmit={handleEmailSubmit} noValidate className="space-y-3.5">
                {mode === 'register' && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="covo-auth-name"
                        className="block text-[11px] font-bold text-[var(--dc-text-secondary)] mb-1"
                      >
                        表示名
                      </label>
                      <div
                        className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
                        style={{
                          backgroundColor: 'var(--dc-bg-input)',
                          borderColor: 'var(--dc-border-strong)',
                        }}
                      >
                        <UserIcon className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                        <input
                          id="covo-auth-name"
                          type="text"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          placeholder="例: レン"
                          maxLength={40}
                          className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                        />
                      </div>
                    </div>
                    <div>
                      <label
                        htmlFor="covo-auth-handle"
                        className="block text-[11px] font-bold text-[var(--dc-text-secondary)] mb-1"
                      >
                        ユーザーID
                      </label>
                      <div
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
                        style={{
                          backgroundColor: 'var(--dc-bg-input)',
                          borderColor: 'var(--dc-border-strong)',
                        }}
                      >
                        <AtSign className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                        <input
                          id="covo-auth-handle"
                          type="text"
                          value={handle}
                          onChange={(e) => setHandle(e.target.value)}
                          placeholder="dev"
                          minLength={HANDLE_MIN}
                          maxLength={HANDLE_MAX}
                          aria-describedby="covo-auth-handle-help"
                          className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                        />
                      </div>
                      <p id="covo-auth-handle-help" className="mt-1 text-xs text-[var(--dc-text-secondary)]">半角英数字で3〜24文字。アンダースコアも使えます。</p>
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="covo-auth-email"
                    className="block text-[11px] font-bold text-[var(--dc-text-secondary)] mb-1"
                  >
                    メールアドレス
                  </label>
                  <div
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
                    style={{
                      backgroundColor: 'var(--dc-bg-input)',
                      borderColor: 'var(--dc-border-strong)',
                    }}
                  >
                    <Mail className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                    <input
                      id="covo-auth-email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@example.com"
                      className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="covo-auth-password"
                    className="block text-[11px] font-bold text-[var(--dc-text-secondary)] mb-1"
                  >
                    パスワード（6文字以上）
                  </label>
                  <div
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
                    style={{
                      backgroundColor: 'var(--dc-bg-input)',
                      borderColor: 'var(--dc-border-strong)',
                    }}
                  >
                    <Lock className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                    <input
                      id="covo-auth-password"
                      type="password"
                      autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 rounded-xl text-sm font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-60 text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <span>{mode === 'login' ? 'ログイン' : '登録を進める'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>

              {mode === 'login' && <div className="space-y-3">
                <button type="button" className="covo-secondary min-h-11 w-full" aria-expanded={recoveryOpen}
                  disabled={busy} onClick={() => setRecoveryOpen((open) => !open)}>ログインできない場合</button>
                {recoveryOpen && <form onSubmit={(event) => void resetPassword(event)} className="covo-section space-y-3">
                  <label className="grid gap-1 text-sm">登録したメールアドレス
                    <input type="email" required maxLength={254} autoComplete="email" className="covo-field w-full"
                      value={email} disabled={busy} onChange={(event) => setEmail(event.target.value)} />
                  </label>
                  <button type="submit" className="covo-primary min-h-11 w-full" disabled={busy}>パスワード再設定メールを送る</button>
                  {resetFeedback && <p role="status" className="text-sm">{resetFeedback}</p>}
                  {resetError && <p role="alert" className="text-sm">{resetError}</p>}
                  <p className="text-xs text-[var(--dc-text-secondary)]">Googleで登録した場合は、Google側でアカウントを復旧してください。</p>
                </form>}
              </div>}
              <div className="covo-sign-in-switch">
                <button
                  type="button"
                  onClick={() => {
                    setMode((m) => (m === 'login' ? 'register' : 'login'));
                    setErrorMsg(null);
                    setInfoMsg(null);
                    setRecoveryOpen(false);
                  }}
                  className="text-[var(--dc-text-link)] hover:underline font-medium cursor-pointer"
                >
                  {mode === 'login' ? 'アカウントを作成する' : 'すでにアカウントをお持ちの方'}
                </button>
              </div>
                </div>
                <aside className="covo-auth-provider" aria-label="Googleで続ける">
                  <h2>Googleアカウント</h2>
                  <p>{mode==="login"?"Googleで登録済みの方はこちら":"Googleアカウントで利用を申請"}</p>
              <button
                type="button"
                disabled={busy}
                onClick={handleGoogleSignIn}
                className="covo-google-button"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#EA4335"
                    d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.4 0 3.42 2.64 1.48 6.5l3.66 2.84C6 6.72 8.75 5 12 5Z"
                  />
                  <path
                    fill="#4285F4"
                    d="M23.5 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62l3.7 2.87c2.16-1.99 3.74-4.92 3.74-8.7Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.14 14.66A7.19 7.19 0 0 1 4.76 12c0-.92.16-1.82.38-2.66L1.48 6.5A12 12 0 0 0 0 12c0 1.94.46 3.77 1.48 5.5l3.66-2.84Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.7-2.87c-1.08.72-2.46 1.15-4.23 1.15-3.25 0-6-2.19-6.98-5.14l-3.66 2.84C3.42 21.36 7.4 24 12 24Z"
                  />
                </svg>
                <span>Googleで続ける</span>
              </button>
                </aside>
              </div>
            </>
          )}
        </div>
      </main>

      <AccountSwitcher login/>
      <footer className="text-center text-[11px] text-[var(--dc-text-muted)] py-1">
        Covo
      </footer>
    </div>
  );
};
