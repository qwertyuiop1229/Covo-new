export const HANDLE_MIN=3, HANDLE_MAX=24;
export function normalizeHandle(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned.slice(0, HANDLE_MAX);
}

export function isValidHandle(handle: string): boolean {
  return (
    handle.length >= HANDLE_MIN &&
    handle.length <= HANDLE_MAX &&
    /^[a-z0-9_]+$/.test(handle)
  );
}

export function formatFirebaseAuthErrorJa(code: string): string {
  switch (code) {
    case 'auth/operation-not-allowed':
      return 'メール／パスワード認証がFirebaseコンソールでまだ有効化されていません。Firebaseコンソール「Authentication → Sign-in method」から有効化するか、Googleログインをご利用ください。';
    case 'auth/email-already-in-use':
    case 'auth/account-exists-with-different-credential':
      return 'このメールアドレスはすでに登録されています。以前使った方法でログインしてから、設定の「ログイン方法」で別の方法も追加できます。';
    case 'auth/invalid-email':
      return 'メールアドレスの形式が正しくありません。';
    case 'auth/weak-password':
      return 'パスワードは6文字以上で設定してください。';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'メールアドレスまたはパスワードが正しくありません。';
    case 'auth/cancelled-popup-request':
      return 'ログインをキャンセルしました。';
    case 'auth/desktop-google-unconfigured':
      return 'この Windows 版では Google ログインの準備ができていません。Web 版をご利用ください。';
    case 'auth/desktop-google-unavailable':
      return 'Google ログインを完了できませんでした。既定のブラウザーと通信をご確認ください。';
    case 'auth/popup-closed-by-user':
      return 'ログインウィンドウが閉じられました。もう一度お試しください。';
    case 'auth/unauthorized-domain':
      return '現在のドメインはFirebaseの承認済みドメインに未登録です。FirebaseコンソールのAuthentication設定に追加してください。';
    case 'auth/too-many-requests':
      return '試行回数が上限に達しました。少し時間をおいてから再度お試しください。';
    default:
      return '認証処理でエラーが発生しました。入力内容と通信環境をご確認のうえ再度お試しください。';
  }
}
