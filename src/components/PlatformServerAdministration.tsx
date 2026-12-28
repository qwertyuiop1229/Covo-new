import { ColorPaletteField } from './RoleColorPalette';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import type { ServerRole } from '../types/covo';
import { ALL_SERVER_PERMISSIONS, DEFAULT_MEMBER_PERMISSIONS } from '../utils/covoModel';
import { confirmPlatformUser, platformReauthentication, PlatformControlError, requestPlatform } from '../services/platformControlClient';

const labels = {
  createChannel: 'チャンネルを作成', updateChannel: 'チャンネル名・説明を変更', channelAccess: '閲覧ロールを変更',
  createThread: 'スレッドを作成', deleteChannel: 'チャンネル・スレッドを削除',
  saveRole: 'ロールを保存', deleteRole: 'ロールを削除', assignRoles: 'メンバーのロールを変更',
  kick: 'メンバーをキック', ban: 'メンバーをBAN', unban: 'BANを解除', timeout: 'タイムアウトを変更',
} as const;
type Operation = keyof typeof labels;
type Overview = {
  channelsAllowed: boolean; rolesAllowed: boolean; membersAllowed: boolean; roles: ServerRole[];
  channels: { id: string; name: string; topic: string; parentId: string | null; accessRoleId: string | null }[];
};
type Member = { uid: string; present: boolean; protected: boolean; roleIds: string[]; joinedAt: number | null;
  timeoutUntil: number; banAt: number | null };
const channelActions: Operation[] = ['createChannel', 'updateChannel', 'channelAccess', 'createThread', 'deleteChannel'];
const roleActions: Operation[] = ['saveRole', 'deleteRole', 'assignRoles'];
const memberActions: Operation[] = ['kick', 'ban', 'unban', 'timeout'];
const field = 'covo-field w-full';
const label = 'grid min-w-0 gap-1 text-sm';

export function PlatformServerAdministration({ user, server, onClose }: { user: User; server: string; onClose(refresh: boolean): void }) {
  const path = 'servers/' + server + '/administration';
  const controller = useRef<AbortController>(null);
  const attempted = useRef(false);
  const receipt = useRef<{ signature: string; requestId: string; newId?: string }>(undefined);
  const [version, setVersion] = useState(0);
  const [details, setDetails] = useState<Overview>();
  const [op, setOp] = useState<Operation | ''>('');
  const [target, setTarget] = useState('');
  const [uid, setUid] = useState('');
  const [member, setMember] = useState<Member>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const provider = platformReauthentication(user);
  useEffect(() => {
    const active = new AbortController();
    controller.current = active;
    void requestPlatform<Overview>(user, path, active.signal).then((value) => {
      if (!active.signal.aborted) setDetails(value);
    }).catch(() => { if (!active.signal.aborted) setError('サーバーの管理情報を取得できませんでした。'); });
    return () => active.abort();
  }, [path, user, version]);
  const channel = details?.channels.find((entry) => entry.id === target);
  const role = details?.roles.find((entry) => entry.id === target);
  const needsChannel = op !== '' && channelActions.includes(op) && op !== 'createChannel';
  const needsMember = op === 'assignRoles' || (op !== '' && memberActions.includes(op));
  const memberReady = member && !member.protected && (op === 'unban' ? member.banAt !== null : member.present);
  function refresh() {
    setDetails(undefined); setTarget(''); setMember(undefined); setError(''); setOp('');
    receipt.current = undefined;
    setVersion((current) => current + 1);
  }
  async function lookup(event: FormEvent) {
    event.preventDefault();
    const signal = controller.current?.signal;
    if (!signal || busy) return;
    setBusy(true); setError(''); setMember(undefined);
    try {
      const result = await requestPlatform<Member>(user, path + '?member=' + encodeURIComponent(uid.trim()), signal);
      if (!signal.aborted) setMember(result);
    } catch { if (!signal.aborted) setError('対象メンバーまたはBANの記録を確認できませんでした。'); }
    finally { if (!signal.aborted) setBusy(false); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const signal = controller.current?.signal;
    if (!signal || busy || !op || !provider || (needsChannel && !channel) || (needsMember && !memberReady)) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const reason = String(data.get('reason') ?? '').trim();
    if (!reason) { setError('操作理由を入力してください。'); return; }
    const signature = JSON.stringify([op, target, member, Array.from(data.entries()).filter(([key]) => key !== 'password')]);
    if (receipt.current?.signature !== signature) receipt.current = { signature, requestId: crypto.randomUUID(),
      ...(op === 'saveRole' && !role && { newId: crypto.randomUUID() }) };
    const operation: Record<string, unknown> = { op };
    if (channel) Object.assign(operation, { channel: channel.id, expectedAccessRoleId: channel.accessRoleId,
      parent: channel.id, expectedName: channel.name, expectedTopic: channel.topic });
    if (op === 'channelAccess') operation.roleId = data.get('access') || null;
    if (op === 'createChannel' || op === 'updateChannel' || op === 'createThread') {
      Object.assign(operation, { name: String(data.get('name') ?? '').trim(), topic: String(data.get('topic') ?? '').trim() });
    }
    if (op === 'saveRole') operation.role = { id: role?.id ?? receipt.current.newId, revision: role?.revision ?? 0,
      name: data.get('name'), color: data.get('color'), position: Number(data.get('position')), hoist: data.has('hoist'),
      permissions: Object.fromEntries(ALL_SERVER_PERMISSIONS.map(({ key }) => [key, data.has('perm-' + key)])) };
    if (op === 'deleteRole') Object.assign(operation, { roleId: role?.id, revision: role?.revision ?? 0 });
    if (member) Object.assign(operation, { target: member.uid, expectedJoinedAt: member.joinedAt, expectedBanAt: member.banAt,
      expectedTimeoutUntil: member.timeoutUntil, expectedRoleIds: member.roleIds, roleIds: data.getAll('roles'), minutes: Number(data.get('minutes')) });
    setBusy(true); setError(''); setNotice('');
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
      if (signal.aborted) return;
      attempted.current = true;
      await requestPlatform(user, path, signal, { requestId: receipt.current.requestId, reason, operation });
      if (!signal.aborted) { refresh(); setNotice('管理操作を確定しました。'); }
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof PlatformControlError && failure.status === 409) {
        refresh(); setNotice('対象の状態が変わったか、操作の上限に達しました。最新の状態を確認してください。');
      } else if (failure instanceof PlatformControlError && failure.status === 403) setError('この操作は許可されていません。権限と本人確認を確認してください。');
      else setError('操作を確定できませんでした。同じ内容で再試行できます。');
    } finally {
      const password = form.elements.namedItem('password');
      if (password instanceof HTMLInputElement) password.value = '';
      if (!signal.aborted) setBusy(false);
    }
  }

  return <section className="min-w-0 space-y-4 rounded-xl border border-[var(--dc-border-subtle)] p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">サーバー管理</h3>
      <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => onClose(attempted.current || !!error || !details)}>閉じる</button></div>
    {error && <p role="alert" className="text-sm">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {!details && !error && <p role="status" className="text-sm">管理情報を読み込み中…</p>}
    {!details && error && <button type="button" className="covo-secondary min-h-11" onClick={refresh}>再読み込み</button>}
    {details && <>
      <label className={label}>管理操作<select className={field} disabled={busy} value={op} onChange={(event) => {
        setOp(event.target.value as Operation | ''); setTarget(''); setMember(undefined); setError(''); setNotice('');
      }}><option value="">操作を選択</option>
        {[...(details.channelsAllowed ? channelActions : []), ...(details.rolesAllowed ? roleActions : []),
          ...(details.membersAllowed ? memberActions : [])].map((action) => <option key={action} value={action}>{labels[action]}</option>)}
      </select></label>
      {needsChannel && <label className={label}>対象チャンネル<select className={field} disabled={busy} value={target}
        onChange={(event) => setTarget(event.target.value)}><option value="">チャンネルを選択</option>
        {details.channels.filter((entry) => !entry.parentId || (op !== 'channelAccess' && op !== 'createThread'))
          .map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
      </select></label>}
      {(op === 'saveRole' || op === 'deleteRole') && <label className={label}>対象ロール<select className={field} disabled={busy}
        value={target} onChange={(event) => setTarget(event.target.value)}>
        <option value="">{op === 'saveRole' ? '新しいロール' : 'ロールを選択'}</option>
        {details.roles.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
      </select></label>}
      {needsMember && <form className="flex flex-wrap items-end gap-2" onSubmit={lookup}>
        <label className={label + ' flex-1'}>対象ユーザーID<input className={field} required maxLength={128} disabled={busy}
          value={uid} onChange={(event) => { setUid(event.target.value); setMember(undefined); }} /></label>
        <button className="covo-secondary min-h-11" disabled={busy}>対象を確認</button>
      </form>}
      {needsMember && member?.protected && <p className="text-sm">このアカウントには操作できません。</p>}
      {needsMember && member && !member.protected && !memberReady && <p className="text-sm">この操作の対象になる記録がありません。</p>}
      {op === 'deleteChannel' && channel && <p className="text-sm">「{channel.name}」と、その配下のスレッドが利用できなくなります。</p>}
      {op && (!needsChannel || channel) && (!needsMember || memberReady) && (op !== 'deleteRole' || role) &&
        <form key={op + ':' + target + ':' + member?.uid} onSubmit={save}>
          <fieldset disabled={busy} className="grid min-w-0 gap-3">
            {op === 'channelAccess' && <label className={label}>閲覧ロール<select name="access" className={field} defaultValue={channel?.accessRoleId ?? ''}>
              <option value="">サーバーのメンバー全員</option>{details.roles.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select></label>}
            {['createChannel', 'updateChannel', 'createThread', 'saveRole'].includes(op) &&
              <label className={label}>名前<input name="name" className={field} required maxLength={op === 'saveRole' ? 32 : 40}
                defaultValue={role?.name ?? (op === 'updateChannel' ? channel?.name : '')} /></label>}
            {(op === 'createChannel' || op === 'updateChannel') &&
              <label className={label}>説明<input name="topic" className={field} maxLength={200} defaultValue={channel?.topic} /></label>}
            {op === 'saveRole' && <>
              <div className={label}>色<ColorPaletteField name="color" defaultValue={role?.color ?? '#949CF7'}
                label="管理するロールの色" disabled={busy} /></div>
              <label className={label}>階層の位置<input name="position" type="number" className={field} min={0} max={1000} defaultValue={role?.position ?? 0} required /></label>
              <label className="flex gap-2 text-sm"><input name="hoist" type="checkbox" defaultChecked={role?.hoist} />メンバー一覧で分けて表示</label>
              <div className="grid gap-2 sm:grid-cols-2">{ALL_SERVER_PERMISSIONS.map(({ key, label }) =>
                <label key={key} className="flex items-center gap-2 text-sm"><input name={'perm-' + key} type="checkbox"
                  defaultChecked={(role?.permissions ?? DEFAULT_MEMBER_PERMISSIONS)[key]} />{label}</label>)}</div>
            </>}
            {op === 'assignRoles' && <div className="grid gap-2 sm:grid-cols-2">{details.roles.map((entry) =>
              <label key={entry.id} className="flex min-w-0 items-center gap-2 break-all text-sm"><input name="roles" type="checkbox"
                value={entry.id} defaultChecked={member?.roleIds.includes(entry.id)} />{entry.name}</label>)}</div>}
            {op === 'timeout' && <label className={label}>期間<select name="minutes" className={field}>{[0, 1, 5, 10, 60, 1440, 10080].map((minutes) =>
              <option key={minutes} value={minutes}>{minutes ? minutes + '分' : '解除'}</option>)}</select></label>}
            <label className={label}>操作理由<input className={field} name="reason" maxLength={200} required /></label>
            {provider === 'password' && <label className={label}>ログインパスワード<input name="password" className={field}
              type="password" autoComplete="current-password" required /></label>}
            <button className="covo-primary min-h-11 justify-self-end" disabled={!provider}>{busy ? '処理中…' : '本人確認して実行'}</button>
          </fieldset>
        </form>}
    </>}
  </section>;
}
