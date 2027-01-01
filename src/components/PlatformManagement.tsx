import {AccountPicker} from './AccountPicker';
import {LoadingRows} from './LoadingSkeleton';
import { ColorPaletteField } from './RoleColorPalette';
import { LoadingStatus } from './LoadingStatus';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { confirmPlatformUser, platformReauthentication, PlatformControlError, requestPlatform } from '../services/platformControlClient';
import { platformPermissions, type AuditAction, type PlatformAuditPage, type PlatformGrantChange, type PlatformGrantSnapshot,
  type PlatformGrantView, type PlatformPermission, type PlatformServerChange, type PlatformServerState } from '../types/platformControl';

function permissionName(permission: string) {
  return Object.hasOwn(platformPermissions, permission) ? platformPermissions[permission as PlatformPermission] : permission;
}

function usePanelSignal(user: User) {
  const lifetime = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [user]);
  return lifetime;
}

export function PlatformGrants({ user, onOwnGrantChange, handleLookup = false, notify }: { notify?:(message:string)=>void; user: User; onOwnGrantChange(): void; handleLookup?: boolean }) {
  const lifetime = usePanelSignal(user);
  const [handle,setHandle]=useState('');
  const [uid, setUid] = useState('');
  const [grant, setGrant] = useState<PlatformGrantView>();
  const [owner, setOwner] = useState(false);
  const [permissions, setPermissions] = useState<PlatformPermission[]>([]);
  const [revoke, setRevoke] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pending = useRef<{ key: string; requestId: string }>(undefined);
  const provider = platformReauthentication(user);

  const validId = handleLookup ? /^@?[A-Za-z0-9_-]{1,128}$/ : /^[A-Za-z0-9_-]{1,128}$/;
  const unchanged = !!grant && grant.active && !revoke && owner === grant.owner
    && grant.assignablePermissions.every((item) => grant.permissions.includes(item) === permissions.includes(item));
  const prerequisites = new Set<PlatformPermission>();
  for (const permission of permissions) {
    if (permission === 'global.storage.open' || permission === 'global.storage.delete') prerequisites.add('global.storage.read');
    if (permission === 'global.reports.manage') prerequisites.add('global.reports.read');
    if (permission === 'global.diagnostics.export' || permission === 'global.diagnostics.manage') prerequisites.add('global.diagnostics.read');
    if (['global.servers.manage', 'global.servers.suspend', 'global.servers.delete',
      'global.channels.manage', 'global.serverRoles.manage', 'global.serverMembers.manage'].includes(permission)) prerequisites.add('global.servers.list');
  }
  const missing = [...prerequisites].filter((item) => !permissions.includes(item));
  const incomplete = !revoke && missing.length > 0;

  async function lookup(event: FormEvent) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    const target = uid.trim();
    if (busy || !signal || !validId.test(target)) return;
    setBusy(true);
    setError('');
    setNotice('');
    setGrant(undefined);
    pending.current = undefined;
    try {
      const result = await requestPlatform<PlatformGrantView>(user, 'grants/' + target, signal);
      if (signal.aborted) return;
      setOwner(result.owner);
      setPermissions(result.assignablePermissions.filter((permission) => result.permissions.includes(permission)));
      setRevoke(false);
      setGrant(handle&&result.uid===target?{...result,displayName:'@'+handle}:result);
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof PlatformControlError && reason.status === 404 ? '指定したアカウントが見つかりません。'
        : reason instanceof PlatformControlError && reason.status === 403 ? 'このアカウントの権限を管理できません。'
        : '権限情報を取得できませんでした。');
    } finally { if (!signal.aborted) setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (busy || !signal || !grant || grant.readOnly || !provider || unchanged || incomplete) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const changes = { expectedRevision: grant.revision, active: !revoke, owner: !revoke && owner,
      permissions: revoke ? [] : permissions, reason: String(data.get('reason') ?? '').trim() };
    if (!changes.reason || (!revoke && !owner && permissions.length === 0)) {
      setError('権限を1つ以上選び、変更理由を入力してください。'); return;
    }
    const key = JSON.stringify([grant.uid, changes]);
    if (pending.current?.key !== key) pending.current = { key, requestId: crypto.randomUUID() };
    const change: PlatformGrantChange = { ...changes, requestId: pending.current.requestId };
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
    } catch {
      if (!signal.aborted) { setError('本人確認を完了できませんでした。'); setBusy(false); }
      return;
    } finally {
      const input = form.elements.namedItem('password');
      if (input instanceof HTMLInputElement) input.value = '';
    }
    try {
      await requestPlatform(user, 'grants/' + grant.uid, signal, change);
      if (signal.aborted) return;
      pending.current = undefined;
      setGrant(undefined);
      (notify??setNotice)(revoke ? '運営権限を失効させました。' : '運営権限を更新しました。');
      if (grant.uid === user.uid) onOwnGrantChange();
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof PlatformControlError && reason.code === 'owner-limit') {
        setError('サービスオーナーは10人までです。');
      } else if (reason instanceof PlatformControlError && reason.code === 'account-unavailable') {
        setError('利用が停止されているアカウントには権限を付与できません。');
      } else if (reason instanceof PlatformControlError && reason.code === 'last-service-owner') {
        setError('最後のサービスオーナーは失効・降格できません。');
      } else if (reason instanceof PlatformControlError && reason.code === 'reauthentication-required') {
        setError('本人確認の有効期限が切れました。もう一度本人確認してください。');
      } else if (reason instanceof PlatformControlError && (reason.status === 409 || reason.status === 403 || reason.status === 401)) {
        pending.current = undefined;
        setGrant(undefined);
        setError(reason.status === 409 ? '別の操作で権限が変わりました。対象を再確認してください。'
          : '権限を変更できませんでした。ログインと現在の運営権限を確認してください。');
      } else {
        setError('変更を確認できませんでした。再試行すると同じ操作を照合します。');
      }
    } finally { if (!signal.aborted) setBusy(false); }
  }

  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-grants-heading">
    <h2 id="platform-grants-heading" className="font-bold">運営権限</h2>
    <form className="flex flex-wrap items-end gap-2" onSubmit={lookup}>
      <AccountPicker user={user} scope="grants" label="運営者を検索" required disabled={busy} onPick={p=>{setUid(p?.uid??'');setHandle(p?.name??'');setGrant(undefined);setError('');setNotice('')}}/>
      <button className="covo-secondary min-h-11" disabled={busy || !validId.test(uid.trim())}>権限を確認</button>
    </form>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {busy && <LoadingStatus>処理中…</LoadingStatus>}
    {grant && <form key={grant.uid + ':' + grant.revision} onSubmit={save} className="space-y-4 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:p-4">
      <div className="min-w-0">
        <h3 className="break-words font-semibold">{grant.displayName}</h3>
        <p className="break-all text-xs text-[var(--dc-text-secondary)]">{grant.uid} · {grant.active ? '有効' : '無効'}</p>
        {grant.permissions.length > 0 && <p className="mt-2 break-words text-xs text-[var(--dc-text-secondary)]">
          現在の権限 {grant.permissions.map(permissionName).join('、')}
        </p>}
      </div>
      {grant.readOnly ? <p role="status" className="text-sm">このアカウントの権限は閲覧できます。</p> : provider ? <fieldset disabled={busy} className="min-w-0 space-y-3">
        {grant.hasGrant && grant.active && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={revoke} onChange={(event) => setRevoke(event.target.checked)} />運営権限を失効する
        </label>}
        {!revoke && <div className="grid gap-1 sm:grid-cols-2">
          {grant.canChangeOwner && <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={owner} onChange={(event) => setOwner(event.target.checked)} />サービスオーナー
          </label>}
          {grant.assignablePermissions.map((permission) => <label key={permission} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={permissions.includes(permission)} onChange={(event) => {
              setPermissions((current) => event.target.checked ? [...current, permission] : current.filter((entry) => entry !== permission));
            }} />{platformPermissions[permission]}
          </label>)}
        </div>}
        {!revoke && !incomplete && permissions.includes('global.messages.delete') && !permissions.includes('global.servers.list')
          && <p className="text-sm">運営コンソールで投稿の削除先を一覧から選ぶには「サーバー一覧」も必要です。</p>}
        {incomplete && <p role="status" className="text-sm">選んだ操作には「{missing.map(permissionName).join('」「')}」も必要です。</p>}
        <label className="grid gap-1 text-sm">変更理由<input name="reason" className="covo-field w-full" maxLength={200} required /></label>
        {provider === 'password' && <label className="grid gap-1 text-sm">ログインパスワード
          <input name="password" className="covo-field w-full" type="password" autoComplete="current-password" required />
        </label>}
        <button disabled={unchanged || incomplete} className="covo-primary min-h-11 disabled:opacity-50">{revoke ? '本人確認して失効' : '本人確認して保存'}</button>
      </fieldset> : <p role="status" className="text-sm">このログイン方法では権限変更の本人確認ができません。</p>}
    </form>}
  </section>;
}

export function PlatformServerEditor({ user, id, state, mode, onClose, onRefresh }: {
  user: User; id: string; state: PlatformServerState; mode: 'overview' | 'suspension';
  onClose(): void; onRefresh(notice: string): void;
}) {
  const lifetime = usePanelSignal(user);
  const pending = useRef<{ key: string; id: string }>(undefined);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState('');
  const provider = platformReauthentication(user);
  const title = mode === 'overview' ? 'サーバー設定を変更' : state.suspended ? 'サーバーの利用停止を解除' : 'サーバーの利用を停止';

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = lifetime.current?.signal;
    if (!signal || busy || !provider || changed) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const reason = String(data.get('reason') ?? '').trim();
    if (!reason || (mode === 'overview' && !String(data.get('name') ?? '').trim())) {
      setError('名前と変更理由を入力してください。'); return;
    }
    const change: PlatformServerChange['change'] = mode === 'overview'
      ? { type: 'overview', overview: { name: String(data.get('name')), description: String(data.get('description')),
        accentColor: String(data.get('accent')) } }
      : { type: 'suspension', suspended: !state.suspended };
    const key = JSON.stringify([change, reason]);
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    const payload: PlatformServerChange = { requestId: pending.current.id, reason, expected: state, change };
    setBusy(true);
    setError('');
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
      await requestPlatform(user, 'servers/' + id, signal, payload);
      if (!signal.aborted) onRefresh(mode === 'overview' ? 'サーバー設定を更新しました。'
        : state.suspended ? '利用停止を解除しました。' : 'サーバーの利用を停止しました。');
    } catch (reason) {
      if (signal.aborted) return;
      if (reason instanceof PlatformControlError && [403, 404, 409].includes(reason.status)) {
        if (reason.code === 'reauthentication-required') setError('もう一度本人確認してください。');
        else {
          setChanged(true);
          setError(reason.status === 403 ? '操作する権限がありません。'
            : 'サーバーの状態が変わりました。最新の状態を確認してください。');
        }
      } else setError('更新を確認できませんでした。本人確認後に同じ内容で再試行できます。');
    } finally {
      const input = form.elements.namedItem('password');
      if (input instanceof HTMLInputElement) input.value = '';
      if (!signal.aborted) setBusy(false);
    }
  }

  return <form className="grid min-w-0 gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:p-4" onSubmit={save}>
    <h3 className="break-words font-semibold">{title} · {state.name}</h3>
    {mode === 'suspension' && <p className="text-sm text-[var(--dc-text-secondary)]">
      {state.suspended ? 'メンバーはチャンネルを再び利用できます。' : 'メンバーは解除されるまでチャンネルを利用できません。'}
    </p>}
    {error && <p role="alert" className="text-sm">{error}</p>}
    <fieldset disabled={busy || changed} className="grid min-w-0 gap-3">
      {mode === 'overview' && <>
        <label className="grid gap-1 text-sm">サーバー名
          <input className="covo-field w-full" name="name" defaultValue={state.name} maxLength={50} required />
        </label>
        <label className="grid gap-1 text-sm">サーバーの説明
          <textarea className="covo-field w-full" name="description" defaultValue={state.description} maxLength={240} rows={3} />
        </label>
        <div className="flex min-h-11 items-center gap-3 text-sm">アクセント色
          <ColorPaletteField key={id+state.accentColor} name="accent" defaultValue={state.accentColor}
            label="サーバーのアクセント色" disabled={busy || changed} />
        </div>
      </>}
      <label className="grid gap-1 text-sm">変更理由
        <input className="covo-field w-full" name="reason" maxLength={200} required />
      </label>
      {provider === 'password' && <label className="grid gap-1 text-sm">ログインパスワード
        <input className="covo-field w-full" name="password" type="password" autoComplete="current-password" required />
      </label>}
    </fieldset>
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" disabled={busy} className="covo-secondary min-h-11" onClick={onClose}>キャンセル</button>
      {changed ? <button type="button" className="covo-secondary min-h-11" onClick={() => onRefresh('')}>最新の状態を取得</button>
        : <button className="covo-primary min-h-11" disabled={busy || !provider}>{busy ? '処理中…'
          : mode === 'overview' ? '本人確認して保存' : state.suspended ? '本人確認して解除' : '本人確認して停止'}</button>}
    </div>
  </form>;
}

const accessAuditLabels: Record<string, string> = {
  mode: '新規登録の公開範囲', allowEmail: 'メール許可リスト', invite: '登録用の招待',
  resolveApplication: '登録申請の処理', restrict: '利用制限・お知らせの変更',
};
const auditLabels: Record<AuditAction, string> = {
  platformStorageDeleted: 'ストレージのファイル削除',
  platformGrantChanged: '運営権限の変更', messageRemoved: '投稿の運営削除', platformServerChanged: 'サーバーの運営管理',
  platformServerAdministration: 'チャンネル・ロール・メンバーの管理',
  accountAccessChanged: 'アカウントの利用制限', registrationChanged: '登録・招待の変更', serviceOperationsChanged: 'サービス運用の変更', recoverySupportViewed: '復旧状態の確認',
};
const auditFields: Record<string, string> = { name: '名前', description: '説明', accentColor: 'アクセント色', suspended: '利用状態' };
const administrationLabels: Record<string, string> = {
  channelCreated: 'チャンネル作成', channelUpdated: 'チャンネル編集', channelDeleted: 'チャンネル削除',
  channelAccess: '閲覧ロールの変更', threadCreated: 'スレッド作成', roleCreated: 'ロール作成',
  roleUpdated: 'ロール編集', roleDeleted: 'ロール削除', rolesAssigned: 'ロール割り当て',
  kick: 'キック', serverBan: 'BAN', serverUnban: 'BAN解除', timeout: 'タイムアウト', timeoutCleared: 'タイムアウト解除',
  serverDeletionStarted: 'サーバー削除の開始', serverDeletionCompleted: 'サーバー削除の完了',
};

function auditSnapshot(snapshot: PlatformGrantSnapshot | null) {
  if (!snapshot) return '記録なし';
  return [snapshot.active ? '有効' : '無効', ...(snapshot.owner ? ['サービスオーナー'] : []),
    ...snapshot.permissions.map(permissionName)].join(' · ');
}

export function PlatformAudit({ user }: { user: User }) {
  const [action, setAction] = useState<AuditAction | ''>('');
  const [after, setAfter] = useState('');
  const [back,history]=useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState<PlatformAuditPage>();
  const [error, setError] = useState('');
  const request = useRef<AbortController>(null);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const query = new URLSearchParams();
    if (action) query.set('action', action);
    if (after) query.set('after', after);
    void requestPlatform<PlatformAuditPage>(user, 'audit?' + query, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPage(result);
    }).catch((reason) => {
      if (!controller.signal.aborted) setError(reason instanceof PlatformControlError && reason.status === 403
        ? '監査ログの閲覧権限がありません。' : '監査ログを読み込めませんでした。');
    });
    return () => controller.abort();
  }, [user, action, after, refresh]);

  function navigate(cursor: string,previous=false) {
    history(previous?back.slice(0,-1):cursor?[...back,after]:[]);
    request.current?.abort();
    setAfter(cursor);
    setPage(undefined);
    setError('');
    setRefresh((count) => count + 1);
  }
  return <section className="covo-section min-w-0 space-y-4" aria-labelledby="platform-audit-heading">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <h2 id="platform-audit-heading" className="font-bold">監査ログ</h2>
      <label className="grid min-w-44 gap-1 text-sm">操作の種類
        <select className="covo-field" value={action} onChange={(event) => { setAction(event.target.value as AuditAction | ''); navigate(''); }}>
          <option value="">すべて</option>
          {Object.entries(auditLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
    </div>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {!page && !error && <LoadingRows label="監査ログを読み込み中…" count={3}/>}
    {page?.entries.length === 0 && <p role="status" className="next-control-empty text-sm">該当する記録はありません。</p>}
    {page && <ul className="divide-y divide-[var(--dc-border-subtle)]">
      {page.entries.map((entry) => <li key={entry.id} className="min-w-0 space-y-1 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-semibold">{auditLabels[entry.action]}</p>
          <time className="text-xs text-[var(--dc-text-secondary)]">{new Date(entry.at).toLocaleString('ja-JP')}</time>
        </div>
        <p className="break-all text-xs text-[var(--dc-text-secondary)]">実施者 {entry.actorId ?? '不明'} · 対象 {entry.targetId ?? '不明'}</p>
        {entry.reason && <p className="whitespace-pre-wrap break-words text-sm">{entry.reason}</p>}
        {entry.action === 'platformGrantChanged' ? <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-2 text-xs text-[var(--dc-text-secondary)]">
          <dt>変更前</dt><dd className="min-w-0 break-words">{auditSnapshot(entry.before)}</dd>
          <dt>変更後</dt><dd className="min-w-0 break-words">{auditSnapshot(entry.after)}</dd>
        </dl> : entry.action === 'accountAccessChanged' || entry.action === 'registrationChanged'
          ? <p className="break-all text-xs text-[var(--dc-text-secondary)]">
            {accessAuditLabels[entry.operation ?? ''] ?? '管理操作'}
            {entry.mode && ' · ' + entry.mode}{entry.feature && ' · ' + entry.feature}
            {entry.hours !== null && entry.hours > 0 && ' · ' + entry.hours + '時間'}
          </p> : entry.action === 'serviceOperationsChanged' ? <p className="text-xs text-[var(--dc-text-secondary)]">
            {entry.fields.map((field) => ({ maintenance: 'メンテナンス', maintenanceUntil: '解除予定', maintenanceUsers:'停止対象リスト',maintenanceAudience: '停止対象', rollout: '公開範囲', notice: 'お知らせ', testers: 'テストユーザー' }[field])).filter(Boolean).join('、')}
          </p> : entry.action === 'recoverySupportViewed' || entry.action === 'platformStorageDeleted' ? null : <p className="break-all text-xs text-[var(--dc-text-secondary)]">
          サーバー {entry.serverId ?? '不明'}
          {entry.action === 'messageRemoved' ? ' · チャンネル ' + (entry.channelId ?? '不明')
            : entry.action === 'platformServerAdministration' ? ' · ' + (administrationLabels[entry.operation ?? ''] ?? '管理操作')
            : ' · ' + (entry.suspended === null ? entry.fields.map((field) => auditFields[field] ?? field).join('、')
              : entry.suspended ? '利用停止' : '利用停止を解除')}
        </p>}
      </li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      {(page || error) && <button className="covo-secondary min-h-11" onClick={() => navigate('')}>{after ? '先頭に戻る' : '再読み込み'}</button>}
      {!!back.length&&<button className="covo-secondary" onClick={()=>navigate(back.at(-1)!,true)}>前のページ</button>}
      <span className="self-center text-sm">{back.length+1} ページ</span>
      {page?.next && <button className="covo-secondary min-h-11" onClick={() => navigate(page.next!)}>次のページ</button>}
    </div>
  </section>;
}
