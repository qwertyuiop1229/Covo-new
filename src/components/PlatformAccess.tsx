import {LoadingRows} from './LoadingSkeleton';
import {RegistrationInvite,approveInvitation,approveRegistrationDevice} from './RegistrationInvite';
import {RegistrationKeyCheck,SignerSetup} from './RegistrationKeyCheck';
import { LoadingStatus } from './LoadingStatus';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, platformReauthentication, PlatformControlError, requestPlatformWithTimeout as requestPlatform } from '../services/platformControlClient';
import { useRestrictionTime } from '../hooks/useRestrictionTime';
import { accountModes, restrictedFeatures, type AccountRestrictions, type RegistrationSettings } from '../types/accountAccess';

type DirectoryEntry = { uid: string; displayName: string; username: string; avatarUrl?: string };
type DirectoryPage = { users: DirectoryEntry[]; next?: string };
type Account = AccountRestrictions & { uid: string; displayName: string };
type Pending = { body: { op: string; uid?:string; enabled?:boolean; manual?:boolean; invited?:boolean; hours?: number; requestId: string }; label: string };
const approvalVerificationWindow = 5 * 60_000;
const when = (value: number) => new Date(value).toLocaleString('ja-JP');

export function PlatformAccess({ user, canRegister, canRestrict }: { user: User; canRegister: boolean; canRestrict: boolean }) {
  const [tab, setTab] = useState<'registration' | 'account'>(canRegister ? 'registration' : 'account');
  const [approved,setApproved]=useState<{uid:string;label:string}>();
  const [settings, setSettings] = useState<RegistrationSettings>();
  const [account, setAccount] = useState<Account>();
  const now = useRestrictionTime(account);
  const expired = account?.mode === 'suspended' && account.until <= now;
  const [pending, setPending] = useState<Pending>();
  const [approvalVerification,setApprovalVerification]=useState<{user:User; email:string|null; expires:number}>();
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [directory, setDirectory] = useState<DirectoryPage>();
  const [loadingDirectory, setLoadingDirectory] = useState(false);
  const [directoryAfter, setDirectoryAfter] = useState('');
  const [uid, setUid] = useState('');
  const [refresh, setRefresh] = useState(0);
  const flight = useRef<AbortController | null>(null);
  const review = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (pending) review.current?.focus(); }, [pending]);
  const provider = platformReauthentication(user);
  useEffect(() => () => flight.current?.abort(), []);
  useEffect(()=>{
    if(!approvalVerification)return;
    const timeout=window.setTimeout(()=>setApprovalVerification(undefined),Math.max(0,approvalVerification.expires-Date.now()));
    return ()=>window.clearTimeout(timeout);
  },[approvalVerification]);
  const canReuseApproval=(operation:Pending['body'])=>operation.op==='resolveApplication' &&
    operation.enabled===true && approvalVerification?.user===user && approvalVerification.email===user.email &&
    approvalVerification.expires>Date.now();
  const reuseApproval=!!pending && canReuseApproval(pending.body);

  function reject(error: unknown) {
    if (error instanceof PlatformControlError) {
      if ([401, 403].includes(error.status) && error.code !== 'reauthentication-required' && error.code !== 'account-restriction-denied') {
        setApproved(undefined);
        setSettings(undefined);
        setAccount(undefined);
        setPending(undefined);
        setFailure('操作の権限を確認できませんでした。');
        return;
      }
      if (error.status === 409) {
        setPending(undefined);
        setSettings(undefined);
        setAccount(undefined);
        setFailure('ほかの変更と競合しました。対象を再確認してください。');
        return;
      }
      if (error.status === 404) { setFailure('対象を確認できませんでした。'); return; }
    }
    setFailure('操作を完了できませんでした。本人確認または接続状態を確認してください。');
  }

  useEffect(() => {
    if (tab !== 'registration' || !canRegister) return;
    const controller = new AbortController();
    void requestPlatform<RegistrationSettings>(user, 'access', controller.signal, { op: 'settings' })
      .then((value) => { if (!controller.signal.aborted) setSettings(value); })
      .catch((error) => { if (!controller.signal.aborted) reject(error); });
    return () => controller.abort();
  }, [user, tab, canRegister, refresh]);

  async function listUsers(after = '') {
    if (flight.current || pending) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setLoadingDirectory(true);
    setFailure('');
    try {
      const result = await requestPlatform<DirectoryPage>(user, 'access', controller.signal, {op:'users', after});
      if (!controller.signal.aborted) {
        setDirectory(result);
        setDirectoryAfter(after);
      }
    } catch (error) {
      if (!controller.signal.aborted) { setDirectory(undefined); reject(error); }
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) { setBusy(false); setLoadingDirectory(false); }
    }
  }

  async function lookup(target: string) {
    if (flight.current || pending || !target.trim()) return;
    setUid(target);
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setAccount(undefined);
    setPending(undefined);
    setFailure('');
    setNotice('');
    try {
      setAccount(await requestPlatform<Account>(user, 'access', controller.signal, { op: 'account', uid: target.trim() }));
    } catch (error) {
      if (!controller.signal.aborted) reject(error);
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function prepare(label: string, body: { op: string; hours?: number; [key: string]: unknown }) {
    setFailure('');
    setNotice('');
    if (pending || flight.current) return;
    setPending({ body: { ...body, requestId: crypto.randomUUID() }, label });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending || !provider || flight.current) return;
    let saved = false;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const reason = String(fields.get('reason') ?? '').trim();
    if (!reason && !pending.body.invited) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setFailure('');
    try {
      const application=tab==='registration' && pending.body.enabled
        ? settings?.applications.find(item=>item.uid===pending.body.uid) : undefined;
      let invitation={};
      const auto=application?.invitation || application?.verifiedDevice;
      if(application && auto){
        try{invitation=application.invitation ? await approveInvitation(user,application) : await approveRegistrationDevice(user,application);}
        catch{setFailure('鍵の確認ができません。署名登録済みのブラウザーで申請一覧を更新し、もう一度お試しください。');return;}
      }
      if(!canReuseApproval(pending.body)){
        if(provider==='password' && !fields.has('password')){
          setApprovalVerification(undefined);
          setFailure('本人確認の有効時間が切れました。パスワードを入力して保存してください。');
          return;
        }
        await confirmPlatformUser(user, String(fields.get('password') ?? ''));
        if(pending.body.op==='resolveApplication' && pending.body.enabled===true){
          const {authTime}=await user.getIdTokenResult();
          const expires=Date.parse(authTime)+approvalVerificationWindow;
          if(expires>Date.now())setApprovalVerification({user,email:user.email,expires});
        }
      }
      controller.signal.throwIfAborted();
      await requestPlatform<void>(user, 'access', controller.signal, { ...pending.body,...invitation, identityChecked:fields.has("identityChecked"), reason:reason || '登録者の鍵を照合' });
      saved = true;
      setPending(undefined);
      if (tab === 'registration') {
        if(pending.body.enabled && pending.body.uid && !auto){
          const entry=settings?.applications.find(item=>item.uid===pending.body.uid);
          setApproved({uid:pending.body.uid,label:entry?.email??'登録承認済み'});
        }
        if(settings && settings.applications.length<20){
          setSettings({...settings,applications:settings.applications.filter(item=>item.uid!==pending.body.uid)});
        }else{
          setSettings(undefined);
          setRefresh((value) => value + 1);
        }
      } else if (account) {
        setAccount(undefined);
        setAccount(await requestPlatform<Account>(user, 'access', controller.signal, { op: 'account', uid: account.uid }));
      }
      setNotice(tab==='registration' && pending.body.enabled?(auto?'登録と初回DMの鍵確認を承認しました。':'登録を承認しました。本人がログインすると確認QRを表示できます。'):'変更を反映しました。');
    } catch (error) {
      if (!controller.signal.aborted) {
        if(error instanceof PlatformControlError && error.code==='reauthentication-required'){
          setApprovalVerification(undefined);
          setFailure('本人確認の有効時間が切れました。もう一度本人確認して保存してください。');
        }else reject(error);
        if (saved) setNotice('変更は保存済みです。最新の状態を再確認してください。');
      }
    } finally {
      const password = form.elements.namedItem('password');
      if (password instanceof HTMLInputElement) password.value = '';
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <section aria-labelledby="platform-access" className="covo-section min-w-0 space-y-4">
    <h2 id="platform-access" className="font-bold">登録と利用制限</h2>
    {canRegister && canRestrict && <div className="flex flex-wrap gap-2">
      {(['registration', 'account'] as const).map((item) => <button key={item} type="button"
        className={tab === item ? 'covo-primary min-h-11' : 'covo-secondary min-h-11'} aria-pressed={tab === item}
        disabled={busy || !!pending} onClick={() => {
          if (tab === item) return;
          setSettings(undefined);
          setAccount(undefined);
          setTab(item);
          setFailure('');
          setNotice('');
        }}>
        {item === 'registration' ? '登録申請' : 'アカウント制限'}
      </button>)}
    </div>}
    {failure && <p role="alert" className="text-sm">{failure}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    <fieldset onChange={() => setNotice('')} disabled={busy || !!pending} className="min-w-0 space-y-4">
    {tab === 'registration' && canRegister && <>
      <RegistrationInvite user={user}/>
      <SignerSetup key={user.uid} user={user}/>
      {approved && <RegistrationKeyCheck key={approved.uid} target={approved.uid} label={approved.label} user={user}/>}
      {!settings && !failure && <LoadingRows label="申請を取得中…" count={3}/>}
      {!settings && failure && <button type="button" className="covo-secondary min-h-11" disabled={busy}
        onClick={() => { setFailure(''); setRefresh((value) => value + 1); }}>申請を再取得</button>}
      {settings && <div className="space-y-4">
        <p className="text-sm text-[var(--dc-text-secondary)]">メール確認と鍵の準備が済んだ申請は、登録と鍵を一緒に承認できます。メール未確認の申請は、別の連絡手段で本人を確認してください。</p>
        <button type="button" className="covo-secondary min-h-11" onClick={()=>{setSettings(undefined);setFailure('');setRefresh(v=>v+1);}}>申請一覧を更新</button>
        {!settings.applications.length && <p role="status">承認待ちの申請はありません。</p>}
        {settings.applications.length > 0 && <div className="border-t border-[var(--dc-border-subtle)] pt-3">
          <h3 className="text-sm font-semibold">登録申請</h3>
          <ul className="divide-y divide-[var(--dc-border-subtle)]">
            {settings.applications.map((item) => <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={item.uid}>
              <div className="min-w-0"><span className="break-all text-sm">{item.email}</span>
                <p className="text-xs text-[var(--dc-text-secondary)]">{item.verifiedDevice?'メール確認済み · 鍵の準備完了':item.invitation?'招待リンクからの申請':item.unverified?'メール未確認 · 本人確認が必要':'メール確認済み'} · {when(item.at)}</p></div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="covo-secondary min-h-11" disabled={busy}
                  onClick={() => prepare(item.email + ' の登録申請を承認', { op: 'resolveApplication', uid: item.uid, at:item.at, manual:item.unverified===true && !item.invitation && !item.verifiedDevice, invited:!!(item.invitation || item.verifiedDevice), enabled: true })}>承認</button>
                <button type="button" className="covo-secondary min-h-11" disabled={busy}
                  onClick={() => prepare(item.email + ' の登録申請を却下', { op: 'resolveApplication', uid: item.uid, at:item.at, enabled: false })}>却下</button>
              </div>
            </li>)}
          </ul>
        </div>}
      </div>}
    </>}
    {tab === 'account' && <>
      <section className="control-directory" aria-labelledby="control-users">
        <header><div><h3 id="control-users" className="font-semibold">ユーザー一覧</h3>
          <p className="text-sm text-[var(--dc-text-secondary)]">ユーザーを選択して利用状態を確認できます。</p></div>
          <button type="button" className="covo-secondary min-h-11" disabled={busy || !!pending}
            onClick={() => void listUsers(directoryAfter)}>{directory ? '更新' : '一覧を表示'}</button></header>
        {loadingDirectory && <LoadingStatus>ユーザー一覧を取得しています…</LoadingStatus>}
        {directory && <><ul aria-busy={loadingDirectory}>
          {directory.users.map(entry => <li key={entry.uid}><button type="button" disabled={busy || !!pending}
            aria-pressed={account?.uid === entry.uid} onClick={() => void lookup(entry.uid)}>
            {entry.avatarUrl ? <img src={entry.avatarUrl} alt="" /> : <span className="control-initial" aria-hidden="true">{Array.from(entry.displayName)[0] ?? '・'}</span>}
            <span className="min-w-0"><strong className="block truncate">{entry.displayName}</strong>
              <span className="block truncate text-sm text-[var(--dc-text-secondary)]">@{entry.username}</span></span>
            <span className="ml-auto" aria-hidden="true">›</span>
          </button></li>)}
        </ul>
        {directory.users.length === 0 && <p className="text-sm">表示できるユーザーはいません。</p>}
        <footer>{directoryAfter && <button type="button" className="covo-secondary min-h-11" disabled={busy || !!pending} onClick={() => void listUsers()}>先頭に戻る</button>}
          {directory.next && <button type="button" className="covo-secondary min-h-11" disabled={busy || !!pending} onClick={() => void listUsers(directory.next)}>次のページ</button>}</footer></>}
      </section>
      <form onSubmit={(event) => { event.preventDefault(); void lookup(uid); }} className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1 text-sm">アカウントIDで直接検索
          <input value={uid} required maxLength={128} className="covo-field w-full" onChange={(event) => {
            setUid(event.target.value);
            setAccount(undefined);
            setFailure('');
            setNotice('');
          }} />
        </label>
        <button type="submit" className="covo-secondary min-h-11" disabled={busy}>アカウントを確認</button>
      </form>
      {account && <div key={account.uid + ':' + account.revision} className="control-account space-y-3">
        <p className="break-all text-sm font-semibold">{account.displayName} · {account.uid}</p>
        {canRegister && account.uid!==user.uid && <details><summary className="cursor-pointer py-2">初回DMの鍵を確認する</summary>
          <RegistrationKeyCheck key={account.uid} user={user} target={account.uid} label={account.displayName}/></details>}
        <p className="text-sm">{expired ? '一時停止の期限終了' : accountModes[account.mode]}{account.mode === 'suspended' && ' · ' + when(account.until)}</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const mode = data.get('mode') as keyof typeof accountModes;
          const hours = mode === 'suspended' ? Number(data.get('hours')) : 0;
          if (mode === (expired ? 'active' : account.mode) && mode !== 'suspended') { setNotice('利用状態に変更はありません。'); return; }
          prepare(account.uid + ' を「' + accountModes[mode] + '」に変更' + (hours ? '（' + hours + '時間）' : ''),
            { op: 'restrict', uid: account.uid, revision: account.revision, mode, hours });
        }}>
          <label className="grid gap-1 text-sm">変更後の利用状態
            <select key={String(expired)} name="mode" defaultValue={expired ? 'active' : account.mode} className="covo-field">
              {Object.entries(accountModes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">一時停止の時間
            <input name="hours" type="number" min="1" max="720" defaultValue="24" required className="covo-field w-28" />
          </label>
          <button type="submit" className="covo-secondary min-h-11" disabled={busy}>利用状態の変更を確認</button>
        </form>
        <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const feature = data.get('feature') as keyof typeof restrictedFeatures;
          const hours = Number(data.get('hours'));
          if (!hours && (account.limits[feature] ?? 0) <= Date.now()) { setNotice('この機能は制限されていません。'); return; }
          prepare(account.uid + ' の「' + restrictedFeatures[feature] + '」' + (hours ? 'を' + hours + '時間制限' : 'の制限を解除'),
            { op: 'restrict', uid: account.uid, revision: account.revision, feature, hours });
        }}>
          <label className="grid gap-1 text-sm">対象の機能
            <select name="feature" className="covo-field">
              {Object.entries(restrictedFeatures).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">制限する時間（0時間で解除）
            <input name="hours" type="number" min="0" max="720" defaultValue="24" required className="covo-field w-28" />
          </label>
          <button type="submit" className="covo-secondary min-h-11" disabled={busy}>機能制限を確認</button>
        </form>
        {Object.entries(account.limits).filter(([, until]) => until > now).map(([feature, until]) =>
          <p key={feature} className="text-xs text-[var(--dc-text-secondary)]">{restrictedFeatures[feature as keyof typeof restrictedFeatures]} · {when(until)}まで</p>)}
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          const warning = String(new FormData(event.currentTarget).get('warning'));
          if (warning.trim() === account.warning) { setNotice('お知らせに変更はありません。'); return; }
          prepare(account.uid + ' に表示するお知らせを変更', { op: 'restrict', uid: account.uid, revision: account.revision, warning });
        }}>
          <label className="grid gap-1 text-sm">利用者に表示するお知らせ（空欄で解除）
            <textarea name="warning" defaultValue={account.warning} maxLength={200} rows={2} className="covo-field w-full" />
          </label>
          <button type="submit" className="covo-secondary min-h-11" disabled={busy}>お知らせを確認</button>
        </form>
      </div>}
    </>}
    </fieldset>
    {pending && <form onSubmit={(event) => void save(event)} className="space-y-3 rounded-xl border border-[var(--dc-border-subtle)] p-3">
      {pending.body.manual===true && <label className="flex gap-2 text-sm"><input type="checkbox" name="identityChecked" required disabled={busy}/>メールの所有は未確認です。別の連絡手段で本人と申請アドレスを確認しました。</label>}
      {pending.body.enabled && pending.body.op==='resolveApplication' && <p className="text-sm">{pending.body.invited?'登録と鍵の確認を同時に承認します。':'承認後、本人の初回ログインが済んだら、この画面で公開鍵も確認できます。'}</p>}
      <h3 ref={review} tabIndex={-1} className="break-all font-semibold">{pending.label}</h3>
      {!pending.body.invited && <label className="grid gap-1 text-sm">変更理由（監査ログに記録）
        <input name="reason" disabled={busy} className="covo-field w-full" maxLength={200} required />
      </label>}
      {provider === 'password' && !reuseApproval && <label className="grid gap-1 text-sm">現在のパスワード
        <input name="password" disabled={busy} type="password" autoComplete="current-password" required className="covo-field w-full" />
      </label>}
      {reuseApproval && <p className="text-sm text-[var(--dc-text-secondary)]">直前の本人確認で承認できます。</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => {
          setPending(undefined);
        }}>キャンセル</button>
        <button type="submit" className="covo-primary min-h-11" disabled={busy || !provider}>{reuseApproval?'承認を保存':'本人確認して保存'}</button>
      </div>
    </form>}
  </section>;
}
