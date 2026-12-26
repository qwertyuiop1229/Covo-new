import {hasLoginProof} from '../sessionAdmission';
import { useEffect, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { auth, firebaseConfig } from '../firebase';
import { unlockDeviceVault, type DeviceVault } from '../crypto/deviceKeys';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { rememberedDeviceStore } from '../crypto/rememberedDevice';

const namespace = `${firebaseConfig.projectId}-${firebaseConfig.firestoreDatabaseId ?? '(default)'}`;

export function TrustedDevicePanel({ user }: { user: User }) {
  const [vault, setVault] = useState<DeviceVault>();
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void (async () => {
      const current = await openDeviceVaultStore(namespace).read(user.uid);
      if (!active || !current?.registered || current.localUnlock || auth.currentUser !== user) return;
      try {
        const secret = await rememberedDeviceStore(namespace, user.uid, current.publicKeys.deviceId).read();
        if (active) setRemembered(Boolean(secret));
      } catch {
        if (active) setError('このブラウザーで自動アンロックを確認できませんでした。');
      }
      if (active) setVault(current);
    })().catch(() => undefined);
    return () => { active = false; };
  }, [user]);

  if (!vault) return null;
  const accountVault = vault;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || auth.currentUser !== user || !hasLoginProof(user)) return;
    const passphrase = String(new FormData(event.currentTarget).get('passphrase') ?? '');
    event.currentTarget.reset();
    setBusy(true);
    setError('');
    try {
      const store = rememberedDeviceStore(namespace, user.uid, accountVault.publicKeys.deviceId);
      if (remembered) await store.remove();
      else {
        await unlockDeviceVault(accountVault, passphrase);
        if (auth.currentUser !== user) throw new Error('Account changed');
        await store.save(passphrase);
      }
      if (auth.currentUser === user) setRemembered(!remembered);
    } catch {
      setError('設定を変更できませんでした。端末用パスフレーズとブラウザーの保存設定を確認してください。');
    } finally { setBusy(false); }
  }

  return <section className="covo-section space-y-3" aria-labelledby="trusted-browser-heading">
    <h3 id="trusted-browser-heading" className="font-bold">このブラウザーで自動アンロック</h3>
    <p className="text-sm text-[var(--dc-text-secondary)]">
      ログイン後、このブラウザーに保存した端末鍵でチャットを開きます。共有端末では有効にしないでください。
    </p>
    <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
      {!remembered && <label className="grid min-w-0 flex-1 gap-1 text-sm">
        既存の端末用パスフレーズ
        <input type="password" name="passphrase" className="covo-field w-full" required
          minLength={16} maxLength={512} autoComplete="current-password" disabled={busy} />
      </label>}
      <button type="submit" className="covo-secondary min-h-11" disabled={busy}>
        {remembered ? 'このブラウザーの自動アンロックを解除' : '自動アンロックを有効にする'}
      </button>
    </form>
    {error && <p role="alert" className="text-sm">{error}</p>}
  </section>;
}
