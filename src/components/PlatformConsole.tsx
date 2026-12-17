import { LoadingStatus } from './LoadingStatus';
import './platformConsole.css';
import { useEffect, useState, type FormEvent } from 'react';
import { Activity, ArrowLeft, ChevronRight, ClipboardList, Database, Flag, KeyRound, LifeBuoy, Server, ShieldCheck, SlidersHorizontal, UsersRound } from 'lucide-react';
import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { updateServerAdministration } from '../services/serverAdminClient';
import { confirmPlatformUser, PlatformControlError, platformReauthentication, requestPlatformWithTimeout } from '../services/platformControlClient';
import type { PlatformCapabilities, PlatformServerState } from '../types/platformControl';
import { PlatformAudit, PlatformGrants, PlatformServerEditor } from './PlatformManagement';
import { PlatformServerAdministration } from './PlatformServerAdministration';
import { PlatformServerDeletion } from './PlatformServerDeletion';
import { PlatformDiagnostics } from './PlatformDiagnostics';
import { PlatformAccess } from './PlatformAccess';
import { PlatformRecoverySupport } from './PlatformRecoverySupport';
import { PlatformStorage } from './PlatformStorage';
import { PlatformOperations } from './PlatformOperations';
import { PlatformReports } from './PlatformReports';

interface ServerPage {
  servers: { id: string; name: string; ownerId: string | null; memberCount: number | null; deleting: boolean;
    suspended?: boolean; management?: PlatformServerState }[];
  next: string | null;
  canModerate: boolean;
  capabilities?: PlatformCapabilities;
  canManageServers?: boolean;
  canSuspendServers?: boolean;
  canAdministerServers?: boolean;
  canDeleteServers?: boolean;
}

const sectionLabels = { servers: 'サーバー', grants: '運営権限', audit: '監査ログ', diagnostics: '診断情報', reports: '通報センター', access: '登録と利用制限', operations: 'サービス運用', storage: 'ストレージ', recovery: '復旧支援' } as const;
type Section = keyof typeof sectionLabels;
const sectionIcons = {
  servers: Server, grants: KeyRound, audit: ClipboardList, diagnostics: Activity,
  reports: Flag, access: UsersRound, operations: SlidersHorizontal,
  storage: Database, recovery: LifeBuoy,
};

export function PlatformConsole({ user }: { user: User }) {
  const [cursor, setCursor] = useState('');
  const [page, setPage] = useState<ServerPage>();
  const [notice, setNotice] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [retryable, setRetryable] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<Section>('servers');
  const [reload, setReload] = useState(0);
  const [serverEditor, setServerEditor] = useState<{ id: string; mode: 'overview' | 'suspension' }>();
  const [administration, setAdministration] = useState<string>();
  const [deletion, setDeletion] = useState<string>();
  const provider = platformReauthentication(user);
  const capabilities = page?.capabilities;
  const available: Section[] = [];
  if (page && (capabilities?.canList ?? true)) available.push('servers');
  if (capabilities?.canManageGrants) available.push('grants');
  if (capabilities?.canReadAudit) available.push('audit');
  if (capabilities?.canReadDiagnostics) available.push('diagnostics');
  if (capabilities?.canReadReports) available.push('reports');
  if (capabilities?.canInspectRecovery) available.push('recovery');
  if (capabilities?.canReadStorage) available.push('storage');
  if (capabilities?.canManageOperations) available.push('operations');
  if (capabilities?.canManageRegistration || capabilities?.canRestrictAccounts) available.push('access');
  const shown = available.includes(section) ? section : available[0];
  const editedServer = page?.servers.find((server) => server.id === serverEditor?.id);
  function navigate(after: string) {
    setCursor(after);
    setPage(undefined);
    setFailure(undefined);
    setServerEditor(undefined);
    setAdministration(undefined);
    setDeletion(undefined);
  }
  useEffect(() => {
    const controller = new AbortController();
    void requestPlatformWithTimeout<ServerPage>(user, 'servers?control=1&after=' + encodeURIComponent(cursor), controller.signal).then((result) => {
      if (!controller.signal.aborted && auth.currentUser === user) setPage(result);
    }).catch((reason) => {
      if (controller.signal.aborted || auth.currentUser !== user) return;
      setRetryable(!(reason instanceof PlatformControlError && [401, 403].includes(reason.status)));
      setFailure(reason instanceof PlatformControlError && reason.status === 403
        ? 'このアカウントには運営コンソールの閲覧権限がありません。' : '運営コンソールを読み込めませんでした。');
    });
    return () => controller.abort();
  }, [user, cursor, reload]);

  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!page?.canModerate || !selected || busy || auth.currentUser !== user) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const operation = {
      op: 'platformModerateMessage' as const, channel: String(data.get('channel') ?? '').trim(),
      target: String(data.get('target') ?? '').trim(), reason: String(data.get('reason') ?? '').trim(),
    };
    setNotice(undefined);
    setFailure(undefined);
    setBusy(true);
    try {
      await confirmPlatformUser(user, String(data.get('password') ?? ''));
      await updateServerAdministration(user, selected, operation);
      form.reset();
      setSelected(undefined);
      setNotice('対応端末でメッセージを非表示にする更新を記録しました。');
    } catch {
      setFailure('削除を確定できませんでした。本人確認、運営権限、対象IDを確認してください。');
    } finally {
      const field = form.elements.namedItem('password');
      if (field instanceof HTMLInputElement) field.value = '';
      setBusy(false);
    }
  }

  return <main className="control-shell">
    <div className="control-frame">
      <a className="inline-flex items-center gap-2 text-sm text-[var(--dc-text-secondary)]" href="/"><ArrowLeft size={17} />Covo に戻る</a>
      <header className="control-header">
        <ShieldCheck size={24} aria-hidden="true" /><h1 className="text-xl font-bold">運営コンソール</h1>
      </header>
      {failure && <p role="alert" className="covo-section text-sm">{failure}</p>}
      {!page && failure && retryable && <button type="button" className="covo-secondary min-h-11"
        onClick={() => { navigate(cursor); setReload((count) => count + 1); }}>再試行</button>}
      {notice && <p role="status" className="covo-section text-sm">{notice}</p>}
      {!page && !failure && <LoadingStatus>運営コンソールを読み込んでいます…</LoadingStatus>}
      <div className="control-layout" data-navigation={available.length > 1}>
      {available.length > 1 && <nav className="control-nav" aria-label="運営コンソールの画面">
        {available.map((item) => {
          const Icon = sectionIcons[item];
          return <button type="button" key={item} aria-current={item === shown ? 'page' : undefined}
            className={item === shown ? 'covo-primary min-h-11' : 'covo-secondary min-h-11'} disabled={busy}
            onClick={() => {
              setSection(item);
              setSelected(undefined);
              setServerEditor(undefined);
              setAdministration(undefined);
              setDeletion(undefined);
              setFailure(undefined);
              setNotice(undefined);
            }}>
            <Icon size={17} aria-hidden="true" />
            {sectionLabels[item]}
          </button>;
        })}
      </nav>}
      <div className="control-content space-y-4" key={shown}>
      {shown === 'grants' && <PlatformGrants user={user} onOwnGrantChange={() => {
        setNotice('自分の運営権限の変更を反映しました。');
        navigate('');
        setReload((count) => count + 1);
      }} />}
      {shown === 'audit' && <PlatformAudit user={user} />}
      {shown === 'diagnostics' && <PlatformDiagnostics user={user} canExport={!!capabilities?.canExportDiagnostics}
        canManage={!!capabilities?.canManageDiagnostics} />}
      {shown === 'recovery' && <PlatformRecoverySupport user={user} />}
      {shown === 'storage' && <PlatformStorage user={user} />}
      {shown === 'operations' && <PlatformOperations user={user} />}
      {shown === 'access' && <PlatformAccess user={user} canRegister={!!capabilities?.canManageRegistration}
        canRestrict={!!capabilities?.canRestrictAccounts} />}
      {shown === 'reports' && <PlatformReports user={user} canManage={!!capabilities?.canManageReports} />}
      {page && shown === 'servers' && <section className="covo-section space-y-3" aria-labelledby="platform-servers">
        <div className="flex items-center justify-between gap-2">
          <div><h2 id="platform-servers" className="font-bold">サーバー一覧</h2>
            <p className="control-help">サーバーを選び、チャンネル・ロール・利用状態を管理できます。</p></div>
          {!selected && !serverEditor && !administration && !deletion && <button type="button" className="covo-secondary min-h-11"
            onClick={() => { navigate(cursor); setReload((count) => count + 1); }}>一覧を更新</button>}
        </div>
        {page.servers.length === 0 && <p className="text-sm">表示できるサーバーはありません。</p>}
        <ul className="divide-y divide-[var(--dc-border-subtle)]">
          {page.servers.map((server) => <li key={server.id} className="control-server-row">
            <div className="min-w-0">
              <p className="break-words font-semibold">{server.name}</p>
              {(server.deleting || server.suspended) && <span className="control-tag" data-tone="warning">{server.deleting ? '削除処理中' : '利用停止中'}</span>}
              <p className="break-all text-xs text-[var(--dc-text-secondary)]">
                ID {server.id}{server.memberCount !== null && ' · メンバー ' + server.memberCount + '人'}
              </p>
              {server.ownerId && <p className="break-all text-xs text-[var(--dc-text-secondary)]">オーナーID {server.ownerId}</p>}
            </div>
            {provider && !serverEditor && !selected && !administration && !deletion && <div className="flex flex-wrap gap-2">
              {!server.deleting && <>
              {page.canModerate && <button type="button" className="covo-secondary min-h-11"
                disabled={busy} onClick={() => { setSelected(server.id); setFailure(undefined); setNotice(undefined); }}>メッセージ削除</button>}
              {server.management && page.canManageServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setServerEditor({ id: server.id, mode: 'overview' })}>サーバー情報を編集</button>}
              {server.management && page.canSuspendServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setServerEditor({ id: server.id, mode: 'suspension' })}>{server.suspended ? '利用停止を解除' : '利用停止'}</button>}
              {page.canAdministerServers && !server.suspended && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setAdministration(server.id)}>チャンネル・ロール管理</button>}
              </>}
              {page.canDeleteServers && <button type="button" className="covo-secondary min-h-11"
                onClick={() => setDeletion(server.id)}>{server.deleting ? '削除状況' : 'サーバー削除'}</button>}
            </div>}
          </li>)}
        </ul>
        {selected && <form key={selected} className="grid gap-3 rounded-xl border border-[var(--dc-border-subtle)] p-4" onSubmit={remove}>
          <h3 className="break-all font-semibold">メッセージ削除 · {selected}</h3>
          <p className="text-sm text-[var(--dc-text-secondary)]">投稿IDを指定し、理由を記録します。理由に会話本文を含めないでください。</p>
          <label className="grid gap-1 text-sm">チャンネルID<input className="covo-field w-full" name="channel" maxLength={128} required disabled={busy} /></label>
          <label className="grid gap-1 text-sm">メッセージID<input className="covo-field w-full" name="target" maxLength={36} required disabled={busy} /></label>
          <label className="grid gap-1 text-sm">削除理由<input className="covo-field w-full" name="reason" maxLength={200} required disabled={busy} /></label>
          {provider === 'password' && <label className="grid gap-1 text-sm">ログインパスワード<input className="covo-field w-full"
            name="password" type="password" autoComplete="current-password" required disabled={busy} /></label>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="covo-secondary min-h-11" disabled={busy} onClick={() => setSelected(undefined)}>キャンセル</button>
            <button type="submit" className="covo-primary min-h-11" disabled={busy}>本人確認して削除</button>
          </div>
        </form>}
        {serverEditor && editedServer?.management && <PlatformServerEditor
          key={serverEditor.id + ':' + serverEditor.mode} user={user} id={editedServer.id} state={editedServer.management}
          mode={serverEditor.mode} onClose={() => setServerEditor(undefined)} onRefresh={(message) => {
            setNotice(message || undefined);
            navigate(cursor);
            setReload((count) => count + 1);
          }} />}
        {administration && <PlatformServerAdministration user={user} key={administration} server={administration}
          onClose={(refresh) => {
            if (!refresh) { setAdministration(undefined); return; }
            navigate(cursor); setReload((count) => count + 1);
          }} />}
        {deletion && <PlatformServerDeletion user={user} key={deletion} server={deletion}
          onClose={(refresh) => {
            if (!refresh) { setDeletion(undefined); return; }
            navigate(cursor); setReload((count) => count + 1);
          }} />}
        {!selected && !serverEditor && !administration && !deletion && <div className="flex flex-wrap gap-2">
          {cursor && <button type="button" className="covo-secondary min-h-11" onClick={() => navigate('')}>先頭に戻る</button>}
          {page.next && <button type="button" className="covo-secondary inline-flex min-h-11 items-center gap-2"
            onClick={() => navigate(page.next ?? '')}>次の25件<ChevronRight size={17} /></button>}
        </div>}
      </section>}
      </div>
      </div>
    </div>
  </main>;
}
