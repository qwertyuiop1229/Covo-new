import {useEffect, useLayoutEffect, useState} from 'react';
import {sessionUnlock} from '../sessionAdmission';
import {hasLoginProof} from '../sessionAdmission';
import type { User } from 'firebase/auth';
import { ShieldCheck } from 'lucide-react';
import { auth, db, firebaseConfig } from '../firebase';
import { getFirestore as getLiteFirestore } from 'firebase/firestore/lite';
import { createDeviceEnrollment } from '../crypto/deviceEnrollment';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { createFirestoreDeviceDirectory } from '../services/firestoreDeviceDirectory';
import { readChatLock } from '../security/chatLock';
import { useRememberedDeviceUnlock } from '../hooks/useRememberedDeviceUnlock';
import { LoadingStatus } from './LoadingStatus';

export function deviceAccessMessage(error: unknown) {
  if (!(error instanceof Error)) return;
  if (error.message === 'Inactive device') return '別の端末でチャットを使用中です。';
  if (error.message === 'Revoked device') return 'この端末は失効したか、登録されていません。';
}

export function ChatDeviceGate({ namespace, user, unlock, busy, onOpenSecurity, dm, opened, transfer, onInteractionRequired, quietStart, login }: {
  namespace: string; user: User; unlock: (secret: string, remember?: boolean) => void;
  onInteractionRequired?:()=>void; transfer?: React.ReactNode; opened: boolean; busy: boolean; onOpenSecurity?: () => void; dm?: boolean;
  quietStart?: boolean;
  login?: boolean;
}) {
  const { mode, retry } = useRememberedDeviceUnlock(namespace, user.uid, unlock, async () => {
    const current = () => auth.currentUser === user && hasLoginProof(user) && !readChatLock(user.uid);
    const directory = createFirestoreDeviceDirectory(db, user.uid, current,
      login ? getLiteFirestore(auth.app, firebaseConfig.firestoreDatabaseId) : undefined);
    return createDeviceEnrollment(user.uid, openDeviceVaultStore(namespace), directory, namespace).registerGenerated();
  }, opened, id=>sessionUnlock(user,id));
  const waiting = !opened && (mode === 'checking' || busy);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!quietStart || !waiting) { setSlow(false); return; }
    const timeout = window.setTimeout(() => setSlow(true), 450);
    return () => clearTimeout(timeout);
  }, [quietStart, waiting]);

  useLayoutEffect(()=>{
    if(['manual','transfer','pendingManual','failed'].includes(mode))onInteractionRequired?.();
  },[mode,onInteractionRequired]);
  if (opened) return null;
  if (transfer && (mode === 'transfer' || mode === 'pendingManual')) return transfer;
  if (waiting) return quietStart
    ? (slow ? <LoadingStatus>チャットを開いています…</LoadingStatus> : null)
    : <LoadingStatus>チャットを安全に開いています…</LoadingStatus>;
  return <section className="covo-section grid w-full max-w-md gap-3 self-center my-auto text-sm">
    <ShieldCheck size={24} aria-hidden="true" />
    {mode === 'manual' ? <form className="grid gap-3" onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      event.currentTarget.reset();
      unlock(String(values.get('passphrase') ?? ''), values.has('remember'));
    }}>
      <h2 className="font-bold text-base">以前設定した端末のロックを解除</h2>
      <label className="grid gap-1">端末用パスフレーズ<input className="covo-field" name="passphrase" type="password" required autoComplete="current-password" /></label>
      <label className="flex gap-2 items-center"><input type="checkbox" name="remember" />次回からこのブラウザーで自動的に開く</label>
      <p className="text-xs text-[var(--dc-text-secondary)]">共有端末ではチェックを外してください。</p>
      <button className="covo-primary">{dm ? 'DM の鍵を開く' : '鍵を開く'}</button>
    </form> : mode === 'transfer' ? <>
      <h2 className="font-bold text-base">この端末を追加してください</h2>
      <p>セキュリティセンターで、以前の端末でCovoを開けるか選んでください。アプリを削除した場合は「以前の端末が使えない」を選びます。</p>
    </> : mode === 'pendingManual' ? <p>セキュリティセンターで、以前開始した端末の登録を完了してください。</p> : <>
      <p role="alert">チャットを開けませんでした。接続を確認し、セキュリティセンターでこの端末が登録済みか確認してください。</p>
      <button type="button" className="covo-primary" onClick={retry}>もう一度試す</button>
    </>}
    {onOpenSecurity && <button type="button" className="covo-secondary" onClick={onOpenSecurity}>セキュリティセンターを開く</button>}
  </section>;
}
