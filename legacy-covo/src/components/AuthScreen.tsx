import { recordDiagnostic } from '../security/diagnostics';
import React, { useState } from 'react';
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
import { auth, googleProvider, sendCovoVerificationEmail } from '../authClient';
import { formatFirebaseAuthErrorJa, HANDLE_MIN, HANDLE_MAX, isValidHandle, normalizeHandle } from '../utils/authFields';

interface AuthScreenProps {
  pendingVerificationUser: FirebaseUser | null;
  onVerificationConfirmed: () => Promise<void>;
  onPrepareSignupHandle: (displayName: string, handle: string) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  pendingVerificationUser,
  onVerificationConfirmed,
  onPrepareSignupHandle,
}) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [handle, setHandle] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [resetFeedback, setResetFeedback] = useState('');
  const [resetError, setResetError] = useState('');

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
      if (['auth/popup-blocked','auth/network-request-failed'].includes((err as {code?:string})?.code ?? '')) recordDiagnostic('console','popup-failed');
      const code = (err as { code?: string })?.code ?? '';
      setErrorMsg(formatFirebaseAuthErrorJa(code));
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
        setErrorMsg(formatFirebaseAuthErrorJa(code));
        if(code==='auth/email-already-in-use')setMode('login');
      } finally {
        setBusy(false);
      }
    } else {
      setBusy(true);
      try {
        await signInWithEmailAndPassword(auth, trimmedEmail, password);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code ?? '';
        setErrorMsg(formatFirebaseAuthErrorJa(code));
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
      await pendingVerificationUser.reload();
      if (auth.currentUser?.emailVerified) {
        await onVerificationConfirmed();
      } else {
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
      setInfoMsg('確認メールを再送信しました。');
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code ?? '';
      setErrorMsg(formatFirebaseAuthErrorJa(code));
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
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between py-1">
        <div className="flex items-center gap-2.5">
          <span className="text-lg font-extrabold tracking-tight text-[var(--dc-text-primary)]">
            Covo
          </span>
          <span className="text-[11px] font-medium text-[var(--dc-text-muted)] hidden sm:inline">
            
          </span>
        </div>
      </header>

      <main className="w-full max-w-md mx-auto my-6">
        <div className="dc-floating-surface rounded-2xl border p-6 sm:p-8 space-y-6 animate-dc-modal">
          {pendingVerificationUser ? (
            <div className="space-y-5 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[var(--dc-brand)]/15 text-[var(--dc-brand)] flex items-center justify-center mx-auto">
                <Mail className="w-6 h-6" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-xl font-bold text-[var(--dc-text-primary)]">
                  メールアドレスの確認待ち
                </h1>
                <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed">
                  <strong className="text-[var(--dc-text-primary)]">
                    {pendingVerificationUser.email}
                  </strong>{' '}
                  宛に確認メールを送信しました。メール内のリンクをクリックした後、下のボタンを押してください。
                </p>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[#F23F42]/15 border border-[#F23F42]/40 text-xs text-[#F23F42] text-left"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-[#43A25A]/15 border border-[#43A25A]/40 text-xs text-[var(--dc-green)] text-left">
                  {infoMsg}
                </div>
              )}

              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCheckVerification}
                  className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] disabled:opacity-60 text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>確認して続ける</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleResendVerification}
                  className="w-full py-2.5 rounded-lg text-xs font-semibold border border-[var(--dc-border-strong)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>確認メールを再送信</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => signOut(auth)}
                  className="w-full py-2 rounded-lg text-xs font-medium text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>別のアカウントでログイン</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="text-center space-y-1">
                <h1 className="text-xl font-bold text-[var(--dc-text-primary)]">
                  {mode === 'login' ? 'Covoへようこそ' : 'Covoアカウントを作成'}
                </h1>
                <p className="text-xs text-[var(--dc-text-muted)]">
                  {mode === 'login'
                    ? '登録したアカウントで続けてください'
                    : '管理者の承認が必要です。メールで登録する場合、次の画面で確認メールを使わずに申請できます。'}
                </p>
              </div>

              {/* Google OAuth Button */}
              <button
                type="button"
                disabled={busy}
                onClick={handleGoogleSignIn}
                className="w-full py-2.5 px-4 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors cursor-pointer disabled:opacity-60 hover:bg-[var(--dc-bg-modifier-hover)]"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-strong)',
                  color: 'var(--dc-text-primary)',
                }}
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

              <div className="flex items-center gap-3 text-[11px] text-[var(--dc-text-muted)]">
                <div className="flex-1 h-px bg-[var(--dc-border-subtle)]" />
                <span>またはメールアドレスで</span>
                <div className="flex-1 h-px bg-[var(--dc-border-subtle)]" />
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="p-3 rounded-lg bg-[#F23F42]/15 border border-[#F23F42]/40 text-xs text-[#F23F42] leading-relaxed"
                >
                  {errorMsg}
                </div>
              )}
              {infoMsg && (
                <div className="p-3 rounded-lg bg-[#43A25A]/15 border border-[#43A25A]/40 text-xs text-[var(--dc-green)] leading-relaxed">
                  {infoMsg}
                </div>
              )}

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

              <div className="flex items-center justify-between text-xs pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode((m) => (m === 'login' ? 'register' : 'login'));
                    setErrorMsg(null);
                    setInfoMsg(null);
                  }}
                  className="text-[var(--dc-text-link)] hover:underline font-medium cursor-pointer"
                >
                  {mode === 'login' ? 'アカウントを作成する' : 'すでにアカウントをお持ちの方'}
                </button>
                
              </div>
            </>
          )}
        </div>
      </main>

      <footer className="text-center text-[11px] text-[var(--dc-text-muted)] py-1">
        Windows · Mac · iOS · Android PWA 対応
      </footer>
    </div>
  );
};
