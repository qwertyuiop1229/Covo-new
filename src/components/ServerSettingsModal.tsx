import { AvatarEditor } from './AvatarEditor';
import { ServerExpressionsSettings } from './ServerExpressions';
import { Smile, Sticker } from 'lucide-react';
import { fetchServerAudit, fetchServerBans } from '../services/covoService';
import { updateServerAdministration } from '../services/serverAdminClient';
import { auth } from '../firebase';
import React, { useEffect, useState } from 'react';
import {
  X,
  Shield,
  Users,
  Sliders,
  Plus,
  Trash2,
  Crown,
  Check,
  Search,
  UserMinus,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { Server, ServerPermission, ServerPermissionsMap, ServerRole, User } from '../types/covo';
import {
  ALL_SERVER_PERMISSIONS,
  COVO_LIMITS,
  DEFAULT_MEMBER_PERMISSIONS,
  getMemberServerRoles,
  canModerateServerMember,
  canEditServerRole,
  canOpenServerChannel,
  serverRoleRank, serverRoleManagementRank, compareServerRolePriority,
  hasServerPermission,
  isValidHexColor,
  isValidRoleName,
} from '../utils/covoModel';
import { AvatarWithStatus } from './AvatarWithStatus';
import { AnimatedPresence } from './AnimatedPresence';

interface ServerSettingsModalProps {
  state: CovoState;
  server: Server;
  confirmDelete?: boolean;
  onReturn?: () => void;
  initialTab?: 'overview' | 'roles' | 'members' | 'emoji' | 'sticker';
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
  embedded?: boolean;
}

const auditNames: Record<string, string> = {
  inviteCreated: '共有招待リンクを作成', inviteRevoked: '共有招待リンクを無効化', serverUpdated: 'サーバー概要を変更',
  channelBan: 'チャンネルBAN', serverBan: 'サーバーBAN', serverUnban: 'サーバーBAN解除',
  timeout: 'タイムアウト', timeoutCleared: 'タイムアウト解除', kick: 'キック',
  roleCreated: 'ロール作成', roleUpdated: 'ロール変更', roleDeleted: 'ロール削除', rolesAssigned: 'ロール割り当て',
  channelCreated: 'チャンネル作成', channelUpdated: 'チャンネル設定を変更', channelArranged: 'チャンネルの配置を変更',
  channelAccess: 'チャンネルの閲覧権限を変更', channelDeleted: 'チャンネル削除', threadCreated: 'スレッド作成',
  messageRemoved: 'メッセージ削除',
};

const ROLE_COLOR_SWATCHES = [
  '#949CF7',
  '#5865F2',
  '#43A25A',
  '#EB459E',
  '#F0B232',
  '#00A8FC',
  '#E67E22',
  '#F23F42',
];

const SERVER_ACCENT_SWATCHES = ['#354961', '#43A25A', '#EB459E', '#F0B232', '#00A8FC', '#E67E22'];

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  label: string;
}> = ({ checked, onChange, disabled = false, label }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    onClick={onChange}
    className={`w-10 h-6 rounded-full p-0.5 transition-colors shrink-0 ${
      disabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
    } ${checked ? 'bg-[var(--dc-green-btn)]' : 'bg-[var(--dc-bg-modifier-active)]'}`}
  >
    <span
      className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-4' : 'translate-x-0'
      }`}
    />
  </button>
);

export const ServerSettingsModal: React.FC<ServerSettingsModalProps> = ({
  state,
  server,
  initialTab = 'overview',
  dispatch,
  isExiting = false,
  embedded = false,
  confirmDelete = false,
  onReturn,
}) => {
  const [activeTab, setActiveTab] = useState<'overview' | 'channels' | 'roles' | 'members' | 'emoji' | 'sticker'>(initialTab);
  const myUid = state.currentUserId;
  const isOwner = hasServerPermission(server, myUid, 'administrator');
  const canManageServer = hasServerPermission(server, myUid, 'manageServer');
  const canManageRoles = hasServerPermission(server, myUid, 'manageRoles');

  // Overview state
  const [srvName, setSrvName] = useState(server.name);
  const [srvDesc, setSrvDesc] = useState(server.description);
  const [srvIcon, setSrvIcon] = useState(server.iconUrl ?? '');
  const [overviewSaving, setOverviewSaving] = useState(false);
  const [srvColor, setSrvColor] = useState(server.accentColor);
  const [deleteServerConfirm, setDeleteServerConfirm] = useState(confirmDelete && isOwner);
  const [audit, setAudit] = useState<Awaited<ReturnType<typeof fetchServerAudit>>>();
  const [auditStatus, setAuditStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  useEffect(() => { setAudit(undefined); setAuditStatus('idle'); }, [server.id]);

  async function loadAudit() {
    setAuditStatus('loading');
    try { setAudit(await fetchServerAudit(server.id)); setAuditStatus('idle'); }
    catch { setAuditStatus('error'); }
  }

  // Roles state
  const sortedRoles = [...(server.roles ?? [])].sort(compareServerRolePriority);
  const [selectedRoleId, setSelectedRoleId] = useState<string>(sortedRoles[0]?.id ?? '');
  const [draftRole, setDraftRole] = useState<ServerRole | null>(sortedRoles[0] ?? null);
  const [roleDirty, setRoleDirty] = useState(false);
  const [deleteRoleConfirm, setDeleteRoleConfirm] = useState<ServerRole | null>(null);

  // Members state
  const [memberQuery, setMemberQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const activeRoleFilter = sortedRoles.some((role) => role.id === roleFilter) ? roleFilter : '';
  const [kickConfirmMember, setKickConfirmMember] = useState<User | null>(null);
  const [{ target: moderationTarget, operation, minutes }, setModeration] = useState<{ target: string; operation: 'ban' | 'timeout'; minutes: number }>({ target: '', operation: 'timeout', minutes: 10 });
  const moderationForm = React.useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!moderationTarget) return;
    moderationForm.current?.scrollIntoView({ block: 'nearest' });
    moderationForm.current?.querySelector<HTMLElement>('select, button')?.focus({ preventScroll: true });
  }, [moderationTarget]);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [bans, setBans] = useState<Awaited<ReturnType<typeof fetchServerBans>>>();
  const [channelId, setChannelId] = useState('');
  const [threadName, setThreadName] = useState('');
  const channel = server.channels.find((item) => item.id === channelId && !item.parentId);
  const actorRank = serverRoleRank(server, myUid);
  const roleManagementRank=serverRoleManagementRank(server,myUid);
  const canKick = hasServerPermission(server, myUid, 'kickMembers');
  const firebaseMode = state.appMode === 'firebase';
  const canCreateExpressions = hasServerPermission(server, myUid, 'createExpressions');
  const canManageExpressions = hasServerPermission(server, myUid, 'manageExpressions');
  const canManageChannels = hasServerPermission(server, myUid, 'manageChannels');

  async function perform(action: Parameters<typeof updateServerAdministration>[2]) {
    const user = auth.currentUser;
    if (!user || user.uid !== myUid || adminBusy) return false;
    setAdminBusy(true);
    setAdminError('');
    try { await updateServerAdministration(user, server.id, action); return true; }
    catch (error) { setAdminError(error instanceof Error ? error.message : '操作に失敗しました。'); return false; }
    finally { setAdminBusy(false); }
  }

  async function loadBans() {
    setAdminBusy(true);
    setAdminError('');
    try { setBans(await fetchServerBans(server.id)); }
    catch { setAdminError('BANの一覧を取得できませんでした。'); }
    finally { setAdminBusy(false); }
  }

  useEffect(() => { setSrvIcon(server.iconUrl ?? ''); }, [server.id, server.iconUrl]);

  // Sync overview inputs when switching servers
  useEffect(() => {
    setSrvName(server.name);
    setSrvDesc(server.description);
    setSrvColor(server.accentColor);
  }, [server.id, server.name, server.description, server.accentColor]);

  // Keep selected role in sync with server.roles
  useEffect(() => {
    if (roleDirty) return;
    const found = sortedRoles.find((r) => r.id === selectedRoleId) ?? sortedRoles[0] ?? null;
    if (found) {
      setSelectedRoleId(found.id);
      setDraftRole({ ...found, permissions: { ...found.permissions } });
    } else {
      setSelectedRoleId('');
      setDraftRole(null);
    }
  }, [server.id, server.roles, selectedRoleId, roleDirty]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (deleteServerConfirm) {
          setDeleteServerConfirm(false);
        } else if (deleteRoleConfirm) {
          setDeleteRoleConfirm(null);
        } else if (kickConfirmMember) {
          setKickConfirmMember(null);
        } else {
          dispatch({ type: 'SET_MODAL', modal: null });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dispatch, deleteServerConfirm, deleteRoleConfirm, kickConfirmMember]);

  const handleSelectRole = (role: ServerRole) => {
    setSelectedRoleId(role.id);
    setDraftRole({ ...role, permissions: { ...role.permissions } });
    setRoleDirty(false);
  };

  const handleCreateRole = () => {
    if (!canManageRoles || (!isOwner && roleManagementRank <= 0)) return;
    const maxPos = sortedRoles.reduce((acc, r) => Math.max(acc, r.position), 0);
    const newRole: ServerRole = {
      id: `role_${Date.now().toString(36)}`,
      serverId: server.id,
      name: '新しいロール',
      color: '#949CF7',
      position: isOwner ? Math.min(1000, maxPos + 10) : 0,
      hoist: false,
      permissions: isOwner ? { ...DEFAULT_MEMBER_PERMISSIONS } : { ...DEFAULT_MEMBER_PERMISSIONS,
        sendMessages: hasServerPermission(server, myUid, 'sendMessages'), createInvites: hasServerPermission(server, myUid, 'createInvites') },
    };
    setSelectedRoleId(newRole.id);
    setDraftRole(newRole);
    setRoleDirty(true);
  };

  const handleSaveRole = async () => {
    if (!draftRole || !canManageRoles) return;
    if (!isValidRoleName(draftRole.name)) {
      dispatch({
        type: 'SHOW_TOAST',
        message: `ロール名は1〜${COVO_LIMITS.ROLE_NAME_MAX}文字で入力してください`,
      });
      return;
    }
    const safeColor = isValidHexColor(draftRole.color) ? draftRole.color : '#949CF7';
    const nextRole: ServerRole = {
      ...draftRole,
      name: draftRole.name.trim().slice(0, COVO_LIMITS.ROLE_NAME_MAX),
      color: safeColor,
    };
    if (firebaseMode) { if (await perform({ op: 'saveRole', role: nextRole })) setRoleDirty(false); }
    else { dispatch({ type: 'UPSERT_SERVER_ROLE', serverId: server.id, role: nextRole }); setRoleDirty(false); }
  };

  const navItems: Array<{
    id: 'overview' | 'channels' | 'roles' | 'members' | 'emoji' | 'sticker';
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { id: 'overview', label: 'サーバー概要', icon: <Sliders className="w-4 h-4" /> },
    {
      id: 'roles',
      label: 'ロール・権限',
      icon: <Shield className="w-4 h-4" />,
      badge: sortedRoles.length,
    },
    {
      id: 'members',
      label: 'メンバー管理',
      icon: <Users className="w-4 h-4" />,
      badge: server.memberIds.length,
    },
  ];
  // Channel management is provided by the connected workspace.
  if (firebaseMode && (canCreateExpressions || canManageExpressions)) navItems.push(
    { id: 'emoji', label: '絵文字', icon: <Smile size={17} /> },
    { id: 'sticker', label: 'スタンプ', icon: <Sticker size={17} /> },
  );

  const memberList = server.memberIds
    .map((id) => state.users[id])
    .filter((u): u is User => Boolean(u))
    .filter((u) => {
      if (activeRoleFilter && !(server.memberRoles?.[u.id] ?? []).includes(activeRoleFilter)) return false;
      const q = memberQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        u.serverNicknames?.[server.id]?.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.username.toLowerCase().includes(q)
      );
    })
    .sort((a,b)=>serverRoleRank(server,b.id)-serverRoleRank(server,a.id));

  const isRoleLockedForMe = Boolean(
    draftRole && !canEditServerRole(server, myUid, draftRole),
  );

  return (
    <div
      role={embedded ? "region" : "dialog"}
      aria-modal={embedded ? undefined : true}
      aria-label={`${server.name} のサーバー設定`}
      className={`${
        isExiting ? 'animate-dc-settings-out' : 'animate-dc-settings'
      } ${embedded ? 'covo-inline-server-settings relative' : 'covo-overlay-pane fixed inset-0 z-50'} flex flex-col md:flex-row overflow-hidden`}
      style={{ backgroundColor: 'var(--dc-bg-canvas)' }}
    >
      {embedded && <header className="covo-server-settings-heading">
        <div className="min-w-0">
          <h1 className="text-lg font-bold">サーバー設定</h1>
          <p className="truncate text-sm text-[var(--dc-text-secondary)]">{server.name}</p>
        </div>
        <button type="button" className="covo-secondary shrink-0" onClick={onReturn ?? (() => dispatch({ type: 'SET_MODAL', modal: null }))}>
          チャンネルに戻る
        </button>
      </header>}
      {/* Mobile Header Strip */}
      {!embedded && <div
        className="md:hidden px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
        style={{
          backgroundColor: 'var(--dc-bg-sidebar)',
          borderColor: 'var(--dc-border-subtle)',
        }}
      >
        <div className="min-w-0">
          <div className="text-[11px] font-bold text-[var(--dc-text-muted)] truncate">
            サーバー設定
          </div>
          <div className="text-sm font-bold text-[var(--dc-text-primary)] truncate">
            {server.name}
          </div>
        </div>
        <button
          type="button"
          onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
          aria-label="閉じる"
          className="w-8 h-8 rounded-full border border-[var(--dc-border-strong)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>}

      {/* Mobile Tab Strip */}
      <div
        className="md:hidden px-3 py-2 border-b flex items-center gap-1.5 overflow-x-auto dc-scroll shrink-0"
        style={{
          backgroundColor: 'var(--dc-bg-sidebar)',
          borderColor: 'var(--dc-border-subtle)',
        }}
      >
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            aria-pressed={activeTab === item.id}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
              activeTab === item.id
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)]'
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* Desktop Left Sidebar */}
      <div
        className={`hidden md:flex shrink-0 border-r overflow-y-auto dc-scroll px-4 ${embedded ? 'w-48 py-4' : 'w-64 lg:w-72 justify-end py-12'}`}
        style={{
          backgroundColor: 'var(--dc-bg-sidebar)',
          borderColor: 'var(--dc-border-subtle)',
        }}
      >
        <nav aria-label="設定項目" className="w-full max-w-48 space-y-1">
          <div className={embedded ? "sr-only" : "px-2.5 pb-2"}>
            <div className="text-[11px] font-bold tracking-wider uppercase text-[var(--dc-text-muted)]">
              サーバー設定
            </div>
            <div className="text-sm font-bold text-[var(--dc-text-primary)] truncate mt-0.5">
              {server.name}
            </div>
          </div>

          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-pressed={activeTab === item.id}
              className={`w-full px-2.5 py-2 rounded-lg text-[13px] font-medium flex items-center justify-between transition-colors cursor-pointer ${
                activeTab === item.id
                  ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                  : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2">
                {item.icon}
                <span>{item.label}</span>
              </span>
              {typeof item.badge === 'number' && (
                <span className="text-[11px] font-mono-tabular text-[var(--dc-text-muted)]">
                  {item.badge}
                </span>
              )}
            </button>
          ))}

          {isOwner && (
            <>
              <div className="h-px my-3" style={{ backgroundColor: 'var(--dc-border-subtle)' }} />
              <button
                type="button"
                onClick={() => setDeleteServerConfirm(true)}
                className="w-full px-2.5 py-2 rounded-lg text-[13px] font-medium flex items-center justify-between text-[#F23F42] hover:bg-[#F23F42]/15 transition-colors cursor-pointer"
              >
                <span>サーバーを削除</span>
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          )}
        </nav>
      </div>

      {/* Right Content Area */}
      <div className="flex-1 min-w-0 overflow-y-auto dc-scroll relative">
        {/* Desktop Upper-Right ESC Close Button */}
        {!embedded && <div className="hidden md:flex fixed top-5 right-6 z-30 flex-col items-center gap-1">
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="サーバー設定を閉じる"
            className="w-9 h-9 rounded-full border border-[var(--dc-border-strong)] bg-[var(--dc-bg-floating)]/90 backdrop-blur-sm flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] hover:border-[var(--dc-text-primary)] transition-colors cursor-pointer shadow-lg"
          >
            <X className="w-5 h-5" />
          </button>
          <span className="text-[10px] font-bold tracking-wider text-[var(--dc-text-muted)]">
            ESC
          </span>
        </div>}

        <div className={`max-w-4xl mx-auto px-5 space-y-8 ${embedded ? 'py-5 lg:px-8' : 'py-7 md:py-12 md:pr-24'}`}>
          {firebaseMode && (activeTab === 'emoji' || activeTab === 'sticker') && (canCreateExpressions || canManageExpressions) &&
            <ServerExpressionsSettings key={server.id + activeTab} scope={{ server: server.id, uid: myUid }} kind={activeTab}
              canCreate={canCreateExpressions} canManage={canManageExpressions} />}
          {/* OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">サーバー概要</h2>
                <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                  サーバー名やテーマカラー、コミュニティの説明を管理します。
                </p>
              </div>

              <fieldset disabled={overviewSaving} className="min-w-0 space-y-5">
              {!canManageServer && (
                <div className="p-3.5 rounded-xl border border-[#F0B232]/40 bg-[#F0B232]/10 text-xs text-[#F0B232] flex items-center gap-2.5">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>
                    「サーバーの管理」権限がないため、現在は閲覧専用モードです。
                  </span>
                </div>
              )}

              <div
                className="rounded-xl border p-5 space-y-5"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <div className="covo-server-icon-row flex flex-wrap items-start gap-4">
                  {embedded && canManageServer
                    ? <AvatarEditor kind="server" value={srvIcon} change={setSrvIcon} avatar={<div
                    className="w-16 h-16 rounded-2xl flex items-center justify-center text-xl font-bold text-white shrink-0 shadow-md"
                    style={{ backgroundColor: srvColor }}
                  >
                    {srvIcon ? <img src={srvIcon} alt="" className="w-full h-full rounded-2xl object-cover"/> : srvName.trim().slice(0, 2) || server.shortName}
                  </div>} />
                    : <div
                    className="w-16 h-16 rounded-2xl flex items-center justify-center text-xl font-bold text-white shrink-0 shadow-md"
                    style={{ backgroundColor: srvColor }}
                  >
                    {srvIcon ? <img src={srvIcon} alt="" className="w-full h-full rounded-2xl object-cover"/> : srvName.trim().slice(0, 2) || server.shortName}
                  </div>}
                  <div className="min-w-0">
                    <div className="text-base font-bold text-[var(--dc-text-primary)] truncate">
                      {srvName || server.name}
                    </div>
                    <div className="text-xs text-[var(--dc-text-muted)] tabular-nums mt-0.5">
                      メンバー {server.memberIds.length}人 · チャンネル {server.channels.length}件 · ロール{' '}
                      {sortedRoles.length}個
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                      サーバー名
                    </label>
                    <input
                      type="text"
                      value={srvName}
                      disabled={!canManageServer}
                      maxLength={COVO_LIMITS.SERVER_NAME_MAX}
                      onChange={(e) => setSrvName(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)] disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--dc-bg-input)',
                        color: 'var(--dc-text-primary)',
                        borderColor: 'var(--dc-border-strong)',
                      }}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                      アイコンカラー
                    </label>
                    <div className="flex items-center gap-2 pt-1">
                      {SERVER_ACCENT_SWATCHES.map((c) => (
                        <button
                          key={c}
                          type="button"
                          disabled={!canManageServer}
                          onClick={() => setSrvColor(c)}
                          aria-label={`カラー ${c}`}
                          className={`w-7 h-7 rounded-full transition-transform ${
                            canManageServer ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                          } ${srvColor === c ? 'ring-2 ring-white scale-110' : 'opacity-80 hover:opacity-100'}`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                    サーバーの説明
                  </label>
                  <textarea
                    rows={3}
                    value={srvDesc}
                    disabled={!canManageServer}
                    maxLength={COVO_LIMITS.SERVER_DESC_MAX}
                    onChange={(e) => setSrvDesc(e.target.value)}
                    placeholder="サーバーの雰囲気や参加ルールなどを記入..."
                    className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)] resize-none disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--dc-bg-input)',
                      color: 'var(--dc-text-primary)',
                      borderColor: 'var(--dc-border-strong)',
                    }}
                  />
                </div>

                {canManageServer && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={!srvName.trim()}
                      onClick={() => {
                        if (embedded) setOverviewSaving(true);
                        dispatch({
                          type: 'UPDATE_SERVER_OVERVIEW',
                          serverId: server.id,
                          name: srvName,
                          description: srvDesc,
                          accentColor: srvColor,
                          ...(embedded ? { iconUrl: srvIcon, done: (ok: boolean) => { setOverviewSaving(false);dispatch({type:'SHOW_TOAST',message:ok?'設定を保存しました。':'設定を保存できませんでした。'}); } } : {}),
                        });
                      }}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-45 text-white transition-colors cursor-pointer"
                    >
                      変更を保存
                    </button>
                  </div>
                )}
              </div>

              </fieldset>
              {isOwner && (
                <div className="rounded-xl border border-[#F23F42]/35 bg-[#F23F42]/5 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-bold text-[#F23F42]">サーバーを削除</h3>
                    <p className="text-xs text-[var(--dc-text-muted)] mt-0.5">
                      サーバー・チャンネル・ロール・メッセージが完全に削除され、元に戻せません。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDeleteServerConfirm(true)}
                    className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white transition-colors cursor-pointer shrink-0"
                  >
                    サーバーを削除
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ROLES & PERMISSIONS TAB */}
          {activeTab === 'roles' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">
                    ロール・権限設定
                  </h2>
                  <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                    ロールごとの色・メンバーリスト表示グループ・細かな管理権限を設定できます。
                  </p>
                </div>
                {canManageRoles && (
                  <button
                    type="button"
                    onClick={handleCreateRole}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>ロールを作成</span>
                  </button>
                )}
              </div>

              {!canManageRoles && (
                <div className="p-3.5 rounded-xl border border-[#F0B232]/40 bg-[#F0B232]/10 text-xs text-[#F0B232] flex items-center gap-2.5">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>
                    オーナーから委任されると、下位のロールを管理できます。
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-4 items-start">
                {/* Role List Column */}
                <div
                  className="rounded-xl border p-2 space-y-1"
                  style={{
                    backgroundColor: 'var(--dc-bg-elevated)',
                    borderColor: 'var(--dc-border-subtle)',
                  }}
                >
                  {sortedRoles.length === 0 ? (
                    <div className="py-8 px-3 text-center text-xs text-[var(--dc-text-muted)]">
                      まだカスタムロールがありません
                    </div>
                  ) : (
                    sortedRoles.map((role) => {
                      const assignedCount = server.memberIds.filter((uid) =>
                        (server.memberRoles?.[uid] ?? []).includes(role.id),
                      ).length;
                      const selected = draftRole?.id === role.id;
                      return (
                        <div
                          key={role.id}
                          className={`rounded-lg flex items-center justify-between gap-1 px-2 py-1.5 transition-colors ${
                            selected
                              ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                              : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleSelectRole(role)}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                          >
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: role.color }}
                            />
                            <span className="text-xs font-semibold truncate">{role.name}</span>
                          </button>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <span className="text-[10px] font-mono-tabular text-[var(--dc-text-muted)] px-1">
                              {assignedCount}
                            </span>
                            <span className="px-1 text-xs tabular-nums text-[var(--dc-text-secondary)]">順位 {role.position}</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Role Editor Column */}
                <div
                  className="rounded-xl border p-5 space-y-5"
                  style={{
                    backgroundColor: 'var(--dc-bg-elevated)',
                    borderColor: 'var(--dc-border-subtle)',
                  }}
                >
                  {!draftRole ? (
                    <div className="py-12 text-center space-y-3">
                      <Shield className="w-8 h-8 mx-auto text-[var(--dc-text-muted)]" />
                      <div className="text-sm font-semibold text-[var(--dc-text-primary)]">
                        ロールを作成して権限を割り当てましょう
                      </div>
                      <p className="text-xs text-[var(--dc-text-muted)] max-w-sm mx-auto leading-relaxed">
                        管理者・モデレーター・イベント担当など、役職に応じた細かな権限管理ができます。
                      </p>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--dc-border-subtle)]">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3.5 h-3.5 rounded-full shrink-0"
                            style={{ backgroundColor: draftRole.color }}
                          />
                          <h3 className="text-base font-bold text-[var(--dc-text-primary)] truncate">
                            {draftRole.name || 'ロール編集'}
                          </h3>
                          {draftRole.permissions.administrator && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#F0B232]/20 text-[#F0B232]">
                              管理者
                            </span>
                          )}
                        </div>
                        {canManageRoles && !isRoleLockedForMe && (
                          <button
                            type="button"
                            onClick={() => setDeleteRoleConfirm(draftRole)}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#F23F42] hover:bg-[#F23F42]/15 flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>削除</span>
                          </button>
                        )}
                      </div>

                      {isRoleLockedForMe && (
                        <div className="p-3 rounded-lg border border-[#F0B232]/40 bg-[#F0B232]/10 text-xs text-[#F0B232] flex items-center gap-2">
                          <Lock className="w-4 h-4 shrink-0" />
                          <span>
                            このロールは所属ロールの順位または持っている権限の範囲外です。
                          </span>
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                            ロール名
                          </label>
                          <input
                            type="text"
                            value={draftRole.name}
                            maxLength={COVO_LIMITS.ROLE_NAME_MAX}
                            disabled={!canManageRoles || isRoleLockedForMe}
                            onChange={(e) => {
                              setDraftRole({ ...draftRole, name: e.target.value });
                              setRoleDirty(true);
                            }}
                            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)] disabled:opacity-55"
                            style={{
                              backgroundColor: 'var(--dc-bg-input)',
                              color: 'var(--dc-text-primary)',
                              borderColor: 'var(--dc-border-strong)',
                            }}
                          />
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                            ロールカラー
                          </label>
                          <div className="flex items-center gap-1.5 flex-wrap pt-1">
                            {ROLE_COLOR_SWATCHES.map((c) => (
                              <button
                                key={c}
                                type="button"
                                disabled={!canManageRoles || isRoleLockedForMe}
                                onClick={() => {
                                  setDraftRole({ ...draftRole, color: c });
                                  setRoleDirty(true);
                                }}
                                aria-label={`ロールカラー ${c}`}
                                className={`w-6 h-6 rounded-full transition-transform ${
                                  canManageRoles && !isRoleLockedForMe
                                    ? 'cursor-pointer'
                                    : 'cursor-not-allowed opacity-55'
                                } ${
                                  draftRole.color.toUpperCase() === c.toUpperCase()
                                    ? 'ring-2 ring-white scale-110'
                                    : 'opacity-80 hover:opacity-100'
                                }`}
                                style={{ backgroundColor: c }}
                              />
                            ))}
                            <input
                              type="color"
                              aria-label="カスタムカラー"
                              disabled={!canManageRoles || isRoleLockedForMe}
                              value={isValidHexColor(draftRole.color) ? draftRole.color : '#949CF7'}
                              onChange={(e) => {
                                setDraftRole({ ...draftRole, color: e.target.value.toUpperCase() });
                                setRoleDirty(true);
                              }}
                              className="w-7 h-7 rounded cursor-pointer bg-transparent border-0"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-4 py-2 border-y border-[var(--dc-border-subtle)]">
                        <div>
                          <div className="text-xs font-bold text-[var(--dc-text-primary)]">
                            メンバーリストで別グループとして表示
                          </div>
                          <div className="text-[11px] text-[var(--dc-text-muted)]">
                            オンにすると右側のメンバーリストでこのロール名ごとに分けて表示されます。
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={draftRole.hoist}
                          disabled={!canManageRoles || isRoleLockedForMe}
                          label="メンバーリストで別グループ表示"
                          onChange={() => {
                            setDraftRole({ ...draftRole, hoist: !draftRole.hoist });
                            setRoleDirty(true);
                          }}
                        />
                      </div>

                      <label className="grid gap-1.5 text-sm">ロールの順位
                        <input type="number" inputMode="numeric" min={0} max={isOwner ? 1000 : roleManagementRank - 1}
                          className="covo-field min-h-11 w-full sm:w-32" value={draftRole.position} disabled={!canManageRoles || isRoleLockedForMe}
                          onChange={(event) => { setDraftRole({ ...draftRole, position: Math.max(0, Math.min(isOwner ? 1000 : roleManagementRank - 1, Math.trunc(Number(event.target.value)))) }); setRoleDirty(true); }} />
                        <span className="text-xs text-[var(--dc-text-secondary)]">数字が大きいほど上位です。同順位のメンバーは管理できません。</span>
                      </label>
                      <div className="space-y-2.5">
                        <div className="text-xs font-bold text-[var(--dc-text-secondary)]">
                          権限設定
                        </div>
                        <div className="space-y-2">
                          {ALL_SERVER_PERMISSIONS.map((perm) => {
                            const permDisabled =
                              !canManageRoles ||
                              isRoleLockedForMe ||
                              (!isOwner && (perm.key === 'administrator' || perm.key === 'manageRoles' || !hasServerPermission(server, myUid, perm.key)));
                            const checked = Boolean(draftRole.permissions[perm.key]);
                            return (
                              <div
                                key={perm.key}
                                className="p-3 rounded-lg border flex items-center justify-between gap-4"
                                style={{
                                  backgroundColor: 'var(--dc-bg-sidebar)',
                                  borderColor: 'var(--dc-border-subtle)',
                                }}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs font-bold text-[var(--dc-text-primary)]">
                                      {perm.label}
                                    </span>
                                    {perm.dangerous && (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#F23F42]/15 text-[#F23F42]">
                                        重要権限
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-[var(--dc-text-muted)] mt-0.5 leading-relaxed">
                                    {perm.description}
                                  </p>
                                  {!isOwner&&perm.key==='administrator'&&<p className="text-[11px] text-[var(--dc-text-secondary)] mt-1">所有者または全権限の管理者が変更できます。</p>}
                                </div>
                                <ToggleSwitch
                                  checked={checked}
                                  disabled={permDisabled}
                                  label={perm.label}
                                  onChange={() => {
                                    const nextPerms: ServerPermissionsMap = {
                                      ...draftRole.permissions,
                                      [perm.key as ServerPermission]: !checked,
                                    };
                                    setDraftRole({ ...draftRole, permissions: nextPerms });
                                    setRoleDirty(true);
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {canManageRoles && !isRoleLockedForMe && (
                        <div className="flex items-center justify-end gap-2.5 pt-2">
                          {roleDirty && (
                            <button
                              type="button"
                              onClick={() => {
                                const orig = sortedRoles.find((r) => r.id === draftRole.id);
                                if (orig) handleSelectRole(orig);
                              }}
                              className="px-3.5 py-2 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                            >
                              変更を破棄
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleSaveRole()}
                            className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] text-white transition-colors cursor-pointer"
                          >
                            ロールを保存
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {activeTab === 'overview' && canManageServer && state.appMode === 'firebase' && (
            <section className="covo-server-audit covo-section grid gap-3" aria-label="操作履歴">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h2 className="font-semibold">操作履歴</h2><p className="text-xs text-[var(--dc-text-secondary)]">{audit ? `最新${audit.length}件` : '最新30件まで'}</p></div>
                <button type="button" className="covo-secondary min-h-11" disabled={auditStatus === 'loading'}
                  onClick={() => void loadAudit()}>{auditStatus === 'loading' ? '読み込み中…' : audit ? '更新' : '履歴を表示'}</button>
              </div>
              {auditStatus === 'error' && <p role="alert">履歴を取得できませんでした。</p>}
              {audit?.length === 0 && <p role="status">記録された操作はありません。</p>}
              <ul className="divide-y divide-[var(--dc-border-subtle)]">
                {audit?.map((row) => <li key={row.id} className="covo-server-audit-row break-words text-sm">
                  <span><strong>{auditNames[row.action] ?? row.action}</strong> · {row.action === 'rolesAssigned' ? (state.users[row.targetId]?.displayName ?? row.targetId) + ' · ' + (row.label || 'ロールなし') : row.label ?? state.users[row.targetId]?.displayName ?? server.channels.find((item) => item.id === row.targetId)?.name ?? row.targetId}{row.minutes ? ' · ' + row.minutes + '分' : ''}</span>
                  <span className="text-xs text-[var(--dc-text-secondary)]">{state.users[row.actorId]?.displayName ?? row.actorId}{row.channelId && (' · #' + (server.channels.find((channel) => channel.id === row.channelId)?.name ?? row.channelId))} · <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString('ja-JP')}</time></span>
                  {row.reason && <span className="text-xs text-[var(--dc-text-secondary)]">{row.reason}</span>}
                </li>)}
              </ul>
            </section>
          )}

          {adminError && <p role="alert" className="covo-feedback mt-3">{adminError}</p>}
          {firebaseMode && moderationTarget && (
            <form ref={moderationForm} className="covo-section covo-server-confirm mt-4 grid gap-3" aria-label="モデレーションの確認" onSubmit={(event) => {
              event.preventDefault();
              void perform(operation === 'ban' ? { op: 'ban', target: moderationTarget } : { op: 'timeout', target: moderationTarget, minutes })
                .then((ok) => { if (ok) { setModeration({ target: '', operation: 'timeout', minutes: 10 }); setBans(undefined); dispatch({ type: 'SHOW_TOAST', message: operation === 'ban' ? 'メンバーをBANしました。' : 'タイムアウトを設定しました。' }); } });
            }}>
              <h2 className="font-semibold">{state.users[moderationTarget]?.displayName ?? moderationTarget} {operation === 'ban' ? 'をBANしますか？' : 'をタイムアウト'}</h2>
              {operation === 'ban' ? <p className="text-sm">サーバーから退出し、解除されるまで招待からの再参加もできません。</p> : (
                <label className="grid gap-1 text-sm">期間<select className="covo-field min-h-11" value={minutes}
                  onChange={(event) => setModeration({ target: moderationTarget, operation, minutes: Number(event.target.value) })}>
                  {[[1, '1分'], [5, '5分'], [10, '10分'], [60, '1時間'], [1440, '1日'], [10080, '7日']].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select></label>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className="covo-secondary" onClick={() => setModeration({ target: '', operation, minutes })}>キャンセル</button>
                <button className="covo-primary" disabled={adminBusy}>{operation === 'ban' ? 'BANする' : '適用する'}</button>
              </div>
            </form>
          )}

          {firebaseMode && activeTab === 'members' && canKick && (
            <section className="covo-section mb-4 grid gap-2" aria-label="BANしたメンバー">
              <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">BANしたメンバー</h2>
                <button type="button" className="covo-secondary min-h-11" disabled={adminBusy} onClick={() => void loadBans()}>{bans ? '一覧を更新' : '一覧を表示'}</button>
              </div>
              {bans?.length === 0 && <p className="text-sm">BAN中のメンバーはいません。</p>}
              {bans?.map((ban) => <div key={ban.uid} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--dc-border-subtle)] pt-2">
                <span className="min-w-0 break-all text-sm">{state.users[ban.uid]?.displayName ?? ban.uid}</span>
                {(isOwner || (!ban.protected && ban.rank < actorRank)) && <button type="button" className="covo-secondary min-h-11" disabled={adminBusy}
                  onClick={() => void perform({ op: 'unban', target: ban.uid }).then((ok) => { if (ok) { setBans((old) => old?.filter((row) => row.uid !== ban.uid)); dispatch({ type: 'SHOW_TOAST', message: 'BANを解除しました。' }); } })}>BAN解除</button>}
              </div>)}
            </section>
          )}

          {firebaseMode && activeTab === 'overview' && canManageChannels && (
            <section className="covo-section covo-server-access grid gap-3" aria-label="チャンネルの公開範囲とスレッド">
              <h2 className="font-semibold">チャンネルの公開範囲とスレッド</h2>
              <p className="text-sm text-[var(--dc-text-secondary)]">チャンネルを選んで、閲覧範囲の変更やスレッドの作成ができます。</p>
              <label className="grid gap-1 text-sm">親チャンネル<select value={channelId} className="covo-field min-h-11" onChange={(event) => setChannelId(event.target.value)}>
                <option value="">チャンネルを選択</option>
                {server.channels.filter((item) => !item.parentId && item.type !== 'voice' && canOpenServerChannel(server, myUid, item)).map((item) =>
                  <option key={item.id} value={item.id}>#{item.name}</option>)}
              </select></label>
              {channel && (isOwner || hasServerPermission(server, myUid, 'administrator')) && <label className="covo-server-access-option grid gap-1 text-sm">閲覧できるロール
                <select value={channel.accessRoleId ?? ''} className="covo-field min-h-11" disabled={adminBusy} onChange={(event) => {
                  void perform({ op: 'channelAccess', channel: channel.id, roleId: event.target.value || null }).then(ok => { if (ok) dispatch({type:'SHOW_TOAST',message:'閲覧範囲を変更しました。'}); });
                }}><option value="">サーバーメンバー全員</option>
                  {channel.accessRoleId && !sortedRoles.some((role) => role.id === channel.accessRoleId) && <option value={channel.accessRoleId}>削除済みのロール</option>}
                  {sortedRoles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select>
              </label>}
              {channel && <form className="covo-server-access-option flex flex-wrap items-end gap-2" onSubmit={(event) => {
                event.preventDefault();
                void perform({ op: 'createThread', parent: channel.id, name: threadName }).then((ok) => { if (ok) { setThreadName(''); dispatch({type:'SHOW_TOAST',message:'スレッドを作成しました。'}); } });
              }}><label className="grid min-w-0 flex-1 gap-1 text-sm">スレッド名
                <input value={threadName} maxLength={40} className="covo-field min-h-11" onChange={(event) => setThreadName(event.target.value)} /></label>
                <button className="covo-primary min-h-11" disabled={adminBusy || !threadName.trim()}>スレッドを作成</button>
              </form>}
            </section>
          )}

          {/* MEMBERS TAB */}
          {activeTab === 'members' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">
                    メンバー管理
                  </h2>
                  <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                    メンバーのロールと、実際に使える権限を確認できます。
                  </p>
                </div>
                <div
                  className="flex items-center gap-2 px-3 py-1.5 rounded-lg border w-full sm:w-64"
                  style={{
                    backgroundColor: 'var(--dc-bg-input)',
                    borderColor: 'var(--dc-border-strong)',
                  }}
                >
                  <Search className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                  <input
                    type="text"
                    value={memberQuery}
                    onChange={(e) => setMemberQuery(e.target.value)}
                    placeholder="メンバーを検索..."
                    className="w-full bg-transparent text-xs text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                  />
                </div>
              </div>

              {sortedRoles.length > 0 && (
                <label className="flex flex-wrap items-center gap-2 text-sm text-[var(--dc-text-secondary)]">
                  ロールで絞り込み
                  <select className="covo-field min-h-11 w-full sm:w-auto" value={activeRoleFilter}
                    onChange={(event) => setRoleFilter(event.target.value)}>
                    <option value="">すべてのロール</option>
                    {sortedRoles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                  </select>
                </label>
              )}
              <div className="space-y-2">
                {memberList.length === 0 && <p className="text-sm text-[var(--dc-text-secondary)]">該当するメンバーがいません。</p>}
                {memberList.map((member) => {
                  const isTargetOwner = server.ownerId === member.id;
                  const isSelf = member.id === myUid;
                  const targetRoles = getMemberServerRoles(server, member.id);
                  const targetRoleIds = server.memberRoles?.[member.id] ?? [];
                  const targetIsAdmin = hasServerPermission(server, member.id, 'administrator');
                  const canEditTargetRoles = canManageRoles && (isOwner || (!isSelf && !isTargetOwner && !targetIsAdmin && roleManagementRank > serverRoleRank(server, member.id)));
                  const canKickTarget = canModerateServerMember(server, myUid, member.id);

                  return (
                    <div
                      key={member.id}
                      className="rounded-xl border p-4 space-y-3"
                      style={{
                        backgroundColor: 'var(--dc-bg-elevated)',
                        borderColor: 'var(--dc-border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <AvatarWithStatus
                            user={member}
                            size={36}
                            statusSize="sm"
                            ringColor="var(--dc-bg-elevated)"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-sm font-bold text-[var(--dc-text-primary)] truncate">
                                {member.serverNicknames?.[server.id] || member.displayName}
                              </span>
                              {isTargetOwner && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#F0B232]/20 text-[#F0B232]">
                                  <Crown className="w-3 h-3" />
                                  オーナー
                                </span>
                              )}
                              {targetIsAdmin && !isTargetOwner && (
                                <span className="rounded bg-[var(--dc-bg-modifier-active)] px-1.5 py-0.5 text-[10px] font-semibold">管理者</span>
                              )}
                              {isSelf && (
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[var(--dc-brand)]/20 text-[#949CF7]">
                                  自分
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-[var(--dc-text-muted)] truncate">
                              @{member.username}
                            </div>
                          </div>
                        </div>

                        {canKickTarget && (
                          <button
                            type="button"
                            onClick={() => setKickConfirmMember(member)}
                            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#F23F42] border border-[#F23F42]/35 hover:bg-[#F23F42] hover:text-white flex items-center gap-1 transition-colors cursor-pointer shrink-0"
                          >
                            <UserMinus className="w-3.5 h-3.5" />
                            <span>キック</span>
                          </button>
                        )}
                      </div>

                      <details className="rounded-lg border border-[var(--dc-border-subtle)] px-3">
                        <summary className="cursor-pointer py-2.5 text-sm text-[var(--dc-text-secondary)]">使える権限</summary>
                        <ul className="grid gap-x-4 gap-y-2 pb-3 sm:grid-cols-2">
                          {ALL_SERVER_PERMISSIONS.map(({ key, label }) => {
                            const allowed = hasServerPermission(server, member.id, key);
                            return <li key={key} className="flex items-start justify-between gap-2 text-xs">
                              <span>{label}</span>
                              <span className="shrink-0 text-[var(--dc-text-secondary)]">{allowed ? '許可' : '権限なし'}</span>
                            </li>;
                          })}
                        </ul>
                      </details>

                      {canKickTarget && firebaseMode && <div className="flex flex-wrap gap-2">
                        <button type="button" className="covo-secondary min-h-11" disabled={adminBusy} aria-label={member.displayName + 'をタイムアウト'}
                          onClick={() => setModeration({ target: member.id, operation: 'timeout', minutes: 10 })}>タイムアウト</button>
                        <button type="button" className="covo-secondary min-h-11 text-[var(--dc-red)]" aria-label={member.displayName + 'をサーバーからBAN'} disabled={adminBusy}
                          onClick={() => setModeration({ target: member.id, operation: 'ban', minutes: 0 })}>サーバーからBAN</button>
                        {(server.memberTimeouts?.[member.id] ?? 0) > Date.now() && <button type="button" className="covo-secondary min-h-11"
                          onClick={() => void perform({ op: 'timeout', target: member.id, minutes: 0 })} disabled={adminBusy}>タイムアウト解除</button>}
                      </div>}

                      {/* Assigned Role Chips / Toggle Pills */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {sortedRoles.length === 0 ? (
                          <span className="text-[11px] text-[var(--dc-text-muted)]">
                            「ロール・権限」タブからロールを作成すると割り当てできます
                          </span>
                        ) : (
                          sortedRoles.map((role) => {
                            const hasRole = targetRoleIds.includes(role.id);
                            const roleForbiddenForMe =
                              !canEditServerRole(server, myUid, role);
                            const toggleAllowed = canEditTargetRoles && !roleForbiddenForMe;
                            if (!toggleAllowed && !hasRole) return null;

                            return (
                              <button
                                key={role.id}
                                type="button"
                                disabled={!toggleAllowed}
                                onClick={() => {
                                  const nextIds = hasRole
                                    ? targetRoleIds.filter((id) => id !== role.id)
                                    : [...targetRoleIds, role.id];
                                  dispatch({
                                    type: 'SET_MEMBER_ROLES',
                                    serverId: server.id,
                                    userId: member.id,
                                    roleIds: nextIds,
                                  });
                                }}
                                className={`px-2 py-1 rounded-md text-[11px] font-semibold border flex items-center gap-1.5 transition-colors ${
                                  toggleAllowed ? 'cursor-pointer' : 'cursor-default opacity-85'
                                }`}
                                style={{
                                  backgroundColor: hasRole
                                    ? `${role.color}22`
                                    : 'var(--dc-bg-sidebar)',
                                  borderColor: hasRole ? role.color : 'var(--dc-border-subtle)',
                                  color: hasRole
                                    ? 'var(--dc-text-primary)'
                                    : 'var(--dc-text-muted)',
                                }}
                              >
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: role.color }}
                                />
                                <span>{role.name}</span>
                                {hasRole ? (
                                  <Check className="w-3 h-3" style={{ color: role.color }} />
                                ) : (
                                  <Plus className="w-3 h-3 opacity-60" />
                                )}
                              </button>
                            );
                          })
                        )}
                        {targetRoles.length === 0 && sortedRoles.length > 0 && !canEditTargetRoles && (
                          <span className="text-[11px] text-[var(--dc-text-muted)]">
                            割り当てロールなし（一般メンバー）
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Confirmation: Delete Role */}
      <AnimatedPresence show={Boolean(deleteRoleConfirm)} durationMs={130}>
        {(confirmExiting) =>
          deleteRoleConfirm && (
            <div
              className={`${
                confirmExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
              } covo-dialog-backdrop fixed inset-0 z-[60] bg-black/70 flex items-center justify-center px-4`}
              onMouseDown={() => setDeleteRoleConfirm(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="ロールの削除確認"
                onMouseDown={(e) => e.stopPropagation()}
                className={`${
                  confirmExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
                } covo-server-confirm dc-floating-surface rounded-xl border p-5 space-y-4`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-full bg-[#F23F42]/15 text-[#F23F42] flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[var(--dc-text-primary)]">
                      ロール「{deleteRoleConfirm.name}」を削除しますか？
                    </h3>
                    <p className="text-xs text-[var(--dc-text-muted)] mt-1 leading-relaxed">
                      このロールを割り当てられているメンバーからも権限が外れます。
                    </p>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDeleteRoleConfirm(null)}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      dispatch({
                        type: 'DELETE_SERVER_ROLE',
                        serverId: server.id,
                        roleId: deleteRoleConfirm.id,
                      });
                      setRoleDirty(false);
                      setDeleteRoleConfirm(null);
                    }}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white cursor-pointer"
                  >
                    削除する
                  </button>
                </div>
              </div>
            </div>
          )
        }
      </AnimatedPresence>

      {/* Confirmation: Kick Member */}
      <AnimatedPresence show={Boolean(kickConfirmMember)} durationMs={130}>
        {(confirmExiting) =>
          kickConfirmMember && (
            <div
              className={`${
                confirmExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
              } covo-dialog-backdrop fixed inset-0 z-[60] bg-black/70 flex items-center justify-center px-4`}
              onMouseDown={() => setKickConfirmMember(null)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="メンバーのキック確認"
                onMouseDown={(e) => e.stopPropagation()}
                className={`${
                  confirmExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
                } covo-server-confirm dc-floating-surface rounded-xl border p-5 space-y-4`}
              >
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-full bg-[#F23F42]/15 text-[#F23F42] flex items-center justify-center shrink-0">
                    <UserMinus className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[var(--dc-text-primary)]">
                      {kickConfirmMember.displayName} をキックしますか？
                    </h3>
                    <p className="text-xs text-[var(--dc-text-muted)] mt-1 leading-relaxed">
                      サーバーから退出させます。新しい招待リンクがあれば再参加できます。
                    </p>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setKickConfirmMember(null)}
                    className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                  >
                    キャンセル
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      dispatch({
                        type: 'KICK_MEMBER',
                        serverId: server.id,
                        userId: kickConfirmMember.id,
                      });
                      setKickConfirmMember(null);
                    }}
                    className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white cursor-pointer"
                  >
                    キックする
                  </button>
                </div>
              </div>
            </div>
          )
        }
      </AnimatedPresence>

      {/* Confirmation: Delete Server */}
      <AnimatedPresence show={deleteServerConfirm} durationMs={130}>
        {(confirmExiting) => (
          <div
            className={`${
              confirmExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
            } covo-dialog-backdrop fixed inset-0 z-[60] bg-black/70 flex items-center justify-center px-4`}
            onMouseDown={() => setDeleteServerConfirm(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="サーバーの削除確認"
              onMouseDown={(e) => e.stopPropagation()}
              className={`${
                confirmExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
              } covo-server-confirm dc-floating-surface rounded-xl border p-5 space-y-4`}
            >
              <div className="flex items-start gap-3">
                <div className="w-9 h-9 rounded-full bg-[#F23F42]/15 text-[#F23F42] flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-[var(--dc-text-primary)]">
                    サーバー「{server.name}」を削除しますか？
                  </h3>
                  <p className="text-xs text-[var(--dc-text-muted)] mt-1 leading-relaxed">
                    この操作は取り消せません。すべてのチャンネル・ロール・メッセージが削除されます。
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteServerConfirm(false)}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                >
                  キャンセル
                </button>
                <button
                  type="button"
                  onClick={() => {
                    dispatch({ type: 'DELETE_SERVER', serverId: server.id });
                    setDeleteServerConfirm(false);
                  }}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white cursor-pointer"
                >
                  完全に削除する
                </button>
              </div>
            </div>
          </div>
        )}
      </AnimatedPresence>
    </div>
  );
};
