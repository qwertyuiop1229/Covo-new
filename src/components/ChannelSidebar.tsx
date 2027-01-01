import React, { useState, useRef, useEffect, useContext } from 'react';
import {
  ArrowRight,
  Search,
  ChevronDown,
  Ellipsis,
  Hash,
  Volume2,
  Megaphone,
  MessageSquare,
  Lock,
  Plus,
  UserPlus,
  Settings,
  Users,
  X,
  Bell,
  Shield,
  Calendar,
  LogOut,
  Check,
  MicOff,
  HeadphoneOff,
  Trash2,
  Tag,
  PencilLine,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { Channel } from '../types/covo';
import { canOpenServerChannel, hasServerPermission } from '../utils/covoModel';
import { ChatDraftRooms } from './ChatDraftRooms';
import { AvatarWithStatus } from './AvatarWithStatus';
import { Tooltip } from './Tooltip';
import { AnimatedPresence } from './AnimatedPresence';

interface ChannelSidebarProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onSelectProfilePopout: (userId: string, rect: DOMRect) => void;
  onLeaveServer?: (serverId: string) => void;
  onOpenConversation?: () => void;
  emptyDmLabel?: string;
  visibleThreads?: CovoState['dmThreads'];
  compact?: boolean;
  onReturn?: () => void;
}

function DraftMarker() {
  return <span className="covo-draft-marker" role="img" aria-label="下書きあり" title="下書きあり"><PencilLine size={13} aria-hidden="true" /></span>;
}

const ChannelIcon: React.FC<{ channel: Channel; active: boolean }> = ({ channel, active }) => {
  const cls = `w-[18px] h-[18px] shrink-0 ${
    active ? 'text-[var(--dc-text-primary)]' : 'text-[var(--dc-text-muted)]'
  }`;
  if (channel.type === 'voice') return <Volume2 className={cls} />;
  if (channel.type === 'announcement') return <Megaphone className={cls} />;
  if (channel.type === 'forum') return <MessageSquare className={cls} />;
  if (channel.locked) return <Lock className={cls} />;
  return <Hash className={cls} />;
};

export const ChannelSidebar: React.FC<ChannelSidebarProps> = ({
  state,
  dispatch,
  onSelectProfilePopout,
  onLeaveServer,
  onOpenConversation,
  emptyDmLabel,
  visibleThreads = state.dmThreads,
  compact = false,
  onReturn,
}) => {
  const drafts = useContext(ChatDraftRooms);
  const [serverMenuOpen, setServerMenuOpen] = useState(false);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ pointer: number; x: number; width: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !e.composedPath().includes(menuRef.current)) {
        setServerMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const activeServer = state.servers.find((s) => s.id === state.activeServerId);
  const directory = useRef<HTMLElement>(null);
  const previousServer = useRef(activeServer?.id);
  React.useLayoutEffect(() => {
    const changed = previousServer.current !== activeServer?.id;
    previousServer.current = activeServer?.id;
    if (!changed) return;
    setServerMenuOpen(false);
    if ('__COVO_DESKTOP__' in window || !activeServer || state.appSettings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = directory.current?.animate(
      [{ opacity: .72, transform: 'translateX(-4px)' }, { opacity: 1, transform: 'none' }],
      { duration: 155, easing: 'cubic-bezier(.2,.75,.3,1)' }
    );
    return () => animation?.cancel();
  }, [activeServer?.id, state.appSettings.reduceMotion]);
  const isServerOwner = Boolean(activeServer && activeServer.ownerId === state.currentUserId);
  const canCreateInvites = hasServerPermission(activeServer, state.currentUserId, 'createInvites');
  const canManageRoles = hasServerPermission(activeServer, state.currentUserId, 'manageRoles');
  const canManageChannels = hasServerPermission(activeServer, state.currentUserId, 'manageChannels');
  const bottomPadding = state.connectedVoiceChannelId ? 'pb-[148px]' : 'pb-[76px]';

  return (
    <aside ref={directory}
      aria-label="チャンネルとダイレクトメッセージ"
      className="dc-theme-surface relative shrink-0 flex flex-col border-t border-l border-r rounded-tl-[12px] overflow-hidden"
      style={{
        width: `min(calc(100vw - 72px), ${state.sidebarWidth}px)`,
        backgroundColor: 'var(--dc-bg-sidebar)',
        borderColor: 'var(--dc-border-subtle)',
      }}
    >
      {state.activeNav === 'dm' || state.activeNav === 'discover' ? (
        /* DM Sidebar */
        <>
          <div
            className="covo-wide-directory-search h-[calc(3rem-1px)] px-2.5 flex items-center border-b shrink-0"
            style={{ borderColor: 'var(--dc-border-subtle)' }}
          >
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}
              className="covo-directory-search w-full h-8 md:h-7 px-2.5 rounded-md text-left text-xs font-medium flex items-center justify-between transition-colors cursor-pointer"
              style={{
                backgroundColor: 'var(--dc-bg-input)',
                color: 'var(--dc-text-muted)',
              }}
            >
              <span className="truncate">ユーザーを検索・DM開始</span>
              <kbd className="text-[10px] font-mono-tabular opacity-75">Ctrl+K</kbd>
            </button>
          </div>

          <div className={`covo-dm-list flex-1 overflow-y-auto dc-scroll px-2 pt-2 space-y-0.5 ${bottomPadding}`}>
            <button
              type="button"
              onClick={() => {
                dispatch({ type: 'SELECT_HOME', subView: 'friends' });
                onOpenConversation?.();
              }}
              className={`covo-wide-friends-link w-full h-10 px-2.5 rounded-lg flex items-center justify-between text-sm font-medium transition-colors cursor-pointer ${
                state.activeNav === 'dm' && state.dmSubView === 'friends'
                  ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                  : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
              }`}
            >
              <span className="flex items-center gap-3">
                <Users className="w-5 h-5" />
                <span>フレンド</span>
              </span>
              {state.friends.filter((f) => f.type === 'pending_in').length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-[#F23F42] text-white tabular-nums">
                  {state.friends.filter((f) => f.type === 'pending_in').length}
                </span>
              )}
            </button>

            <div className="covo-dm-list-heading pt-4 pb-1 px-2 flex items-center justify-between">
              <span className="text-[11px] font-bold text-[var(--dc-text-muted)] tracking-wide">
                {compact ? '会話一覧' : 'ダイレクトメッセージ'}
              </span>
              {!compact && <Tooltip label="DMを作成" side="top">
                <button
                  type="button"
                  onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}
                  aria-label="DMを作成"
                  className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </Tooltip>}
            </div>

            {visibleThreads.length === 0 && emptyDmLabel && <p role="status" className="px-3 py-5 text-sm text-[var(--dc-text-secondary)]">{emptyDmLabel}</p>}
            {visibleThreads.map((thread) => {
              const user = state.users[thread.userId];
              if (!user) return null;
              const isSelected =
                state.activeNav === 'dm' &&
                typeof state.dmSubView === 'object' &&
                state.dmSubView.threadId === thread.id;

              const details = compact && state.appMode === 'demo' ? thread.lastMessagePreview : undefined;
              const activity = user.activity;
              const status = activity
                ? activity.name + (activity.type === 'listening' ? ' を再生中' : activity.type === 'working' ? ' を実行中' : ' をプレイ中')
                : user.customStatus;
              function openThreadMenu(x: number, y: number) {
                dispatch({ type: 'SET_CONTEXT_MENU', menu: { x, y, kind: 'dm', targetId: thread.id, extraId: user.id } });
              }

              return (
                <div
                  key={thread.id}
                  data-unread={(state.appSettings.unreadBadge && thread.unreadCount > 0) || undefined}
                  data-hold-menu="" onContextMenu={(e) => {
                    e.preventDefault();
                    openThreadMenu(e.clientX, e.clientY);
                  }}
                  className={`covo-dm-item group relative rounded-lg flex items-center transition-colors ${
                    isSelected
                      ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                      : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                  }`}
                >
                  <button type="button" className="covo-dm-avatar" aria-label={user.displayName + 'のプロフィールを表示'}
                    onClick={(event) => onSelectProfilePopout(user.id, event.currentTarget.getBoundingClientRect())}>
                    <AvatarWithStatus user={user} size={compact ? 40 : 32} statusSize="sm" ringColor="var(--dc-bg-sidebar)" />
                  </button>
                  <button
                    type="button"
                    onClick={event => {
                      if(event.ctrlKey && !window.dispatchEvent(new CustomEvent('covo-background-tab',{cancelable:true,detail:{key:'dm:'+thread.id}})))return;
                      dispatch({ type: 'SELECT_HOME', subView: { threadId: thread.id } });
                      onOpenConversation?.();
                    }}
                    aria-current={isSelected ? 'true' : undefined}
                    className="covo-directory-row flex-1 min-w-0 flex items-center gap-2.5 px-2 py-1.5 text-left cursor-pointer"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="covo-dm-name covo-name-with-draft text-[14px] font-medium leading-tight">
                        <span className="truncate">{user.displayName}</span>
                        {drafts?.has(thread.id) && <DraftMarker />}
                      </div>
                      {(details || status) && (
                        <div className="covo-dm-description text-[11px] text-[var(--dc-text-muted)] truncate leading-tight">
                          {details || status}
                        </div>
                      )}
                    </div>
                  </button>

                  {state.appSettings.unreadBadge && thread.unreadCount > 0 && (
                    <span className="covo-dm-unread" role="img" aria-label="未読メッセージ" />
                  )}

                  {compact ? (
                    <button type="button" className="covo-dm-options" aria-label={user.displayName + 'とのトークの操作'}
                      onClick={(event) => {
                        const anchor = event.currentTarget.getBoundingClientRect();
                        openThreadMenu(anchor.right, anchor.bottom);
                      }}><Ellipsis size={19} /></button>
                  ) : <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      dispatch({ type: 'CLOSE_DM_THREAD', threadId: thread.id });
                    }}
                    aria-label={`${user.displayName} のDMを閉じる`}
                    className="covo-directory-close opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 p-1 mr-1 rounded hover:bg-[var(--dc-bg-modifier-active)] text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-opacity cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>}
                </div>
              );
            })}
          </div>
        </>
      ) : (
        /* Server Channel Sidebar */
        activeServer && (activeServer.suspended || activeServer.deletionJob ? (
          <div className="min-w-0 space-y-3 p-4">
            <h2 className="break-words font-semibold">{activeServer.name}</h2>
            <p className="text-sm text-[var(--dc-text-secondary)]">{activeServer.deletionJob ? '削除処理中' : '利用停止中'}</p>
            {!activeServer.deletionJob && activeServer.ownerId !== state.currentUserId && onLeaveServer &&
              <button type="button" className="covo-secondary min-h-11" onClick={() => onLeaveServer(activeServer.id)}>
                サーバーから脱退
              </button>}
          </div>
        ) : (
          <>
            <div className="covo-server-heading relative shrink-0" ref={menuRef}>
              <button
                type="button"
                onClick={() => setServerMenuOpen((prev) => !prev)}
                aria-expanded={serverMenuOpen}
                className="covo-server-title w-full h-[calc(3rem-1px)] px-4 flex items-center justify-between border-b hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
                style={{ borderColor: 'var(--dc-border-subtle)' }}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[15px] font-bold text-[var(--dc-text-primary)] truncate">
                    {activeServer.name}
                  </span>
                </span>
                {serverMenuOpen ? (
                  <X className="w-4 h-4 text-[var(--dc-text-secondary)] shrink-0" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[var(--dc-text-secondary)] shrink-0" />
                )}
              </button>

              {compact && <div className="covo-directory-toolbar">
                <button type="button" className="covo-directory-action covo-server-search"
                  onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'quick_switcher' } })}><Search size={17} />検索</button>
                {canCreateInvites && <button type="button" className="covo-directory-action" aria-label="招待"
                  onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'invite', serverId: activeServer.id } })}><UserPlus size={18} /></button>}
                <button type="button" className="covo-directory-action" aria-label="イベント"
                  onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'server_events', serverId: activeServer.id } })}><Calendar size={18} /></button>
                {onReturn && <button type="button" className="covo-directory-action" aria-label="開いていた画面に戻る"
                  onClick={onReturn}><ArrowRight size={18} /></button>}
              </div>}
              <AnimatedPresence show={serverMenuOpen} durationMs={125}>
                {(isExiting) => (
                  <div
                    inert={isExiting || undefined}
                    className={`${
                      isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                    } dc-floating-surface absolute top-[52px] left-2 right-2 rounded-xl p-1.5 z-50 border space-y-0.5`}
                  >
                    {canCreateInvites && (
                      <button
                        type="button"
                        onClick={() => {
                          dispatch({
                            type: 'SET_MODAL',
                            modal: { type: 'invite', serverId: activeServer.id },
                          });
                          setServerMenuOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-link)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                      >
                        <span>友達を招待</span>
                        <UserPlus className="w-4 h-4" />
                      </button>
                    )}

                    {canManageChannels && (
                      <button
                        type="button"
                        onClick={() => {
                          dispatch({
                            type: 'SET_MODAL',
                            modal: {
                              type: 'create_channel',
                              serverId: activeServer.id,
                              categoryId: activeServer.categories[0]?.id ?? null,
                            },
                          });
                          setServerMenuOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                      >
                        <span>チャンネルを作成</span>
                        <Plus className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        dispatch({
                          type: 'SET_MODAL',
                          modal: { type: 'server_settings', serverId: activeServer.id, tab: 'overview' },
                        });
                        setServerMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                    >
                      <span>サーバー設定</span>
                      <Settings className="w-4 h-4" />
                    </button>

                    {canManageRoles && <button
                      type="button"
                      onClick={() => {
                        dispatch({
                          type: 'SET_MODAL',
                          modal: { type: 'server_settings', serverId: activeServer.id, tab: 'roles' },
                        });
                        setServerMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                    >
                      <span>ロール・権限管理</span>
                      <Shield className="w-4 h-4" />
                    </button>}

                    <button
                      type="button"
                      onClick={() => {
                        dispatch({
                          type: 'SET_MODAL',
                          modal: { type: 'server_nickname', serverId: activeServer.id },
                        });
                        setServerMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                    >
                      <span>サーバーニックネームを設定</span>
                      <Tag className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        dispatch({ type: 'MARK_SERVER_READ', serverId: activeServer.id, done: ok => {
                          if (ok) dispatch({ type: 'SHOW_TOAST', message: 'すべてのチャンネルを既読にしました' });
                        } });
                        setServerMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                    >
                      <span>すべて既読にする</span>
                      <Check className="w-4 h-4" />
                    </button>

                    <div className="h-px my-1" style={{ backgroundColor: 'var(--dc-border-subtle)' }} />

                    {isServerOwner ? (
                      <button
                        type="button"
                        onClick={() => {
                          dispatch({
                            type: 'SET_MODAL',
                            modal: { type: 'server_settings', serverId: activeServer.id, tab: 'overview', confirmDelete: true },
                          });
                          setServerMenuOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[#F23F42] hover:bg-[#F23F42] hover:text-white transition-colors cursor-pointer"
                      >
                        <span>サーバーを削除</span>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (onLeaveServer) {
                            onLeaveServer(activeServer.id);
                          } else {
                            dispatch({
                              type: 'SHOW_TOAST',
                              message: 'サーバー脱退アクション（プレビュー）',
                            });
                          }
                          setServerMenuOpen(false);
                        }}
                        className="w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center justify-between text-[#F23F42] hover:bg-[#F23F42] hover:text-white transition-colors cursor-pointer"
                      >
                        <span>サーバーから脱退</span>
                        <LogOut className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                )}
              </AnimatedPresence>
            </div>

            {/* Boost & Quick server shortcuts */}
            <div className={`flex-1 overflow-y-auto dc-scroll pl-2.5 pr-2 pt-2 ${bottomPadding}`}>
              <div
                className="covo-wide-server-shortcuts space-y-0.5 pb-2 mb-2 border-b"
                style={{ borderColor: 'var(--dc-border-subtle)' }}
              >
                <button
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: 'SET_MODAL',
                      modal: { type: 'server_events', serverId: activeServer.id },
                    })
                  }
                  className="w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-xs font-medium text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-[var(--dc-text-muted)]" />
                    <span>イベント</span>
                  </span>
                  {(activeServer.events?.length ?? 0) > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-[var(--dc-brand)] text-white tabular-nums">
                      {activeServer.events?.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatch({ type: 'SET_MODAL', modal: { type: 'quick_switcher' } })
                  }
                  className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-xs font-medium text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                >
                  <Bell className="w-4 h-4 text-[var(--dc-text-muted)]" />
                  <span>チャンネル一覧</span>
                </button>
              </div>

              {/* Categories & Channels */}
              <div className="space-y-3">
                {activeServer.categories.map((cat) => {
                  const inCategory = activeServer.channels.filter((c) => c.categoryId === cat.id);
                  const catChannels = inCategory.filter((c) => !c.parentId).flatMap((parent) => [parent,
                    ...inCategory.filter((child) => child.parentId === parent.id)]);
                  return (
                    <div key={cat.id}>
                      <div className="group flex items-center justify-between px-1 py-1">
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: 'TOGGLE_CATEGORY',
                              serverId: activeServer.id,
                              categoryId: cat.id,
                            })
                          }
                          aria-expanded={!cat.collapsed}
                          className="flex items-center gap-1 min-w-0 text-left text-[11px] font-bold tracking-wide text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                        >
                          <ChevronDown
                            className={`w-3 h-3 shrink-0 transition-transform duration-200 ${
                              cat.collapsed ? '-rotate-90' : 'rotate-0'
                            }`}
                          />
                          <span className="truncate">{cat.name}</span>
                        </button>

                        {canManageChannels && (
                          <Tooltip label="チャンネルを作成" side="top">
                            <button
                              type="button"
                              onClick={() =>
                                dispatch({
                                  type: 'SET_MODAL',
                                  modal: {
                                    type: 'create_channel',
                                    serverId: activeServer.id,
                                    categoryId: cat.id,
                                  },
                                })
                              }
                              aria-label={`${cat.name} にチャンネルを作成`}
                              className="opacity-70 hover:opacity-100 text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-opacity cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </Tooltip>
                        )}
                      </div>

                      <div className="space-y-0.5">
                        {catChannels.map((ch) => {
                          const allowed = canOpenServerChannel(activeServer, state.currentUserId, ch);
                          const isSelected =
                            ch.type !== 'voice'
                              ? state.activeChannelId === ch.id
                              : state.connectedVoiceChannelId === ch.id;
                          const isMuted = state.mutedChannelIds.includes(ch.id);
                          const isVisible =
                            !cat.collapsed || isSelected || ch.unread || Boolean(ch.mentionCount);

                          return (
                            <div
                              key={ch.id}
                              className="dc-accordion"
                              data-collapsed={isVisible ? 'false' : 'true'}
                            >
                              <div>
                                <div
                                  className={`covo-directory-row group relative rounded-md flex items-center transition-colors ${
                                    isSelected
                                      ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                                      : state.appSettings.unreadBadge && ch.unread && !isMuted
                                        ? 'text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)]'
                                        : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                                  }`}
                                  style={{ height: 'var(--dc-channel-h)' }}
                                >
                                  {state.appSettings.unreadBadge && ch.unread && !isSelected && !isMuted && (
                                    <span aria-hidden="true" className="absolute -left-2 top-1/2 -translate-y-1/2 w-1 h-2 rounded-r-full bg-[var(--dc-text-primary)]" />
                                  )}

                                  <button
                                    type="button"
                                    aria-disabled={!allowed || undefined}
                                    onClick={event => {
                                      if (!allowed) return;
                                      if(event.ctrlKey && !window.dispatchEvent(new CustomEvent('covo-background-tab',{cancelable:true,detail:{key:'c:'+ch.id}})))return;
                                      dispatch({
                                        type: 'SELECT_CHANNEL',
                                        serverId: activeServer.id,
                                        channelId: ch.id,
                                      });
                                      onOpenConversation?.();
                                    }}
                                    data-hold-menu="" onContextMenu={(e) => {
                                      e.preventDefault();
                                      dispatch({
                                        type: 'SET_CONTEXT_MENU',
                                        menu: {
                                          x: e.clientX,
                                          y: e.clientY,
                                          kind: 'channel',
                                          targetId: ch.id,
                                          extraId: activeServer.id,
                                        },
                                      });
                                    }}
                                    className="flex-1 min-w-0 h-full px-2 flex items-center gap-2 text-left cursor-pointer"
                                  >
                                    {!allowed ? <Lock size={15} className="shrink-0 opacity-65" aria-label="ロール限定" />
                                      : ch.parentId ? <MessageSquare size={15} className="ml-3 shrink-0" aria-label="スレッド" />
                                      : <ChannelIcon channel={ch} active={isSelected} />}
                                    <span className="covo-name-with-draft">
                                      <span
                                        className={`text-[14px] truncate ${
                                          state.appSettings.unreadBadge && ch.unread && !isMuted ? 'font-semibold' : 'font-medium'
                                        } ${isMuted ? 'opacity-50' : ''}`}
                                      >
                                        {ch.name}
                                      </span>
                                      {allowed && drafts?.has(ch.id) && <DraftMarker />}
                                    </span>
                                  </button>

                                  <div className="flex items-center gap-1 pr-1.5 shrink-0">
                                    {state.appSettings.unreadBadge && ch.mentionCount && ch.mentionCount > 0 ? (
                                      <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#F23F42] text-white tabular-nums">
                                        {ch.mentionCount}
                                      </span>
                                    ) : null}
                                    {ch.type === 'voice' && ch.userLimit ? (
                                      <span className="text-[10px] font-mono-tabular px-1 py-0.5 rounded bg-[var(--dc-bg-elevated)] text-[var(--dc-text-muted)]">
                                        {(ch.voiceUsers ?? []).length}/{ch.userLimit}
                                      </span>
                                    ) : null}
                                    {canCreateInvites && (
                                      <Tooltip label="招待を作成" side="top">
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            dispatch({
                                              type: 'SET_MODAL',
                                              modal: {
                                                type: 'invite',
                                                serverId: activeServer.id,
                                                channelName: ch.name,
                                              },
                                            });
                                          }}
                                          aria-label={`${ch.name} に招待`}
                                          className="opacity-0 group-hover:opacity-100 p-0.5 text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-opacity cursor-pointer"
                                        >
                                          <UserPlus className="w-3.5 h-3.5" />
                                        </button>
                                      </Tooltip>
                                    )}
                                    {canManageChannels && (
                                      <Tooltip label="チャンネルを編集" side="top">
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            dispatch({
                                              type: 'SET_MODAL',
                                              modal: {
                                                type: 'edit_channel',
                                                serverId: activeServer.id,
                                                channelId: ch.id,
                                              },
                                            });
                                          }}
                                          aria-label={`${ch.name} を編集`}
                                          className="opacity-0 group-hover:opacity-100 p-0.5 text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-opacity cursor-pointer"
                                        >
                                          <Settings className="w-3.5 h-3.5" />
                                        </button>
                                      </Tooltip>
                                    )}
                                  </div>
                                </div>

                                {/* Connected Voice Users */}
                                {ch.type === 'voice' && ch.voiceUsers && ch.voiceUsers.length > 0 && (
                                  <div className="pl-6 pr-2 py-0.5 space-y-0.5">
                                    {ch.voiceUsers.map((uid) => {
                                      const vUser = state.users[uid];
                                      if (!vUser) return null;
                                      const isMe = uid === state.currentUserId;
                                      const userMuted = isMe ? state.muted : uid === 'u_aoi';
                                      const userDeafened = isMe ? state.deafened : false;
                                      const displayName =
                                        vUser.serverNicknames?.[activeServer.id] || vUser.displayName;

                                      return (
                                        <button
                                          key={uid}
                                          type="button"
                                          onClick={(e) =>
                                            onSelectProfilePopout(
                                              uid,
                                              e.currentTarget.getBoundingClientRect(),
                                            )
                                          }
                                          className="w-full h-7 px-1.5 rounded flex items-center justify-between gap-2 hover:bg-[var(--dc-bg-modifier-hover)] transition-colors text-left cursor-pointer"
                                        >
                                          <div className="flex items-center gap-2 min-w-0">
                                            <AvatarWithStatus
                                              user={vUser}
                                              size={22}
                                              showStatus={false}
                                              speaking={!userMuted}
                                            />
                                            <span className="text-xs font-medium text-[var(--dc-text-secondary)] truncate">
                                              {displayName}
                                            </span>
                                          </div>
                                          <div className="flex items-center gap-1 shrink-0 text-[var(--dc-text-muted)]">
                                            {userMuted && <MicOff className="w-3 h-3 text-[#F23F42]" />}
                                            {userDeafened && (
                                              <HeadphoneOff className="w-3 h-3 text-[#F23F42]" />
                                            )}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ))
      )}

      {/* Resize Width Pill while dragging */}
      {resizing && (
        <div
          className="fixed bottom-4 left-20 z-50 px-2.5 py-1 rounded-md text-[11px] font-mono-tabular font-bold border pointer-events-none"
          style={{
            backgroundColor: 'var(--dc-bg-floating)',
            color: 'var(--dc-text-primary)',
            borderColor: 'var(--dc-border-strong)',
            boxShadow: 'var(--dc-shadow-floating)',
          }}
        >
          {state.sidebarWidth}px
        </div>
      )}

      {/* Visual Refresh: Resizable Sidebar Handle (double click to reset 248px) */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="チャンネルリストの幅を調整"
        aria-valuemin={210}
        aria-valuemax={380}
        aria-valuenow={state.sidebarWidth}
        tabIndex={0}
        onKeyDown={(e) => {
          const widths: Record<string, number> = {
            ArrowLeft: state.sidebarWidth - 12, ArrowRight: state.sidebarWidth + 12,
            Home: 210, End: 380, Enter: 248,
          };
          if (!Object.hasOwn(widths, e.key)) return;
          e.preventDefault();
          dispatch({ type: 'SET_SIDEBAR_WIDTH', width: widths[e.key] });
        }}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          drag.current = { pointer: e.pointerId, x: e.clientX, width: state.sidebarWidth };
          e.currentTarget.setPointerCapture(e.pointerId);
          setResizing(true);
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (start?.pointer === e.pointerId)
            dispatch({ type: "SET_SIDEBAR_WIDTH", width: start.width + e.clientX - start.x });
        }}
        onLostPointerCapture={() => { drag.current = null; setResizing(false); }}
        onDoubleClick={() => dispatch({ type: "SET_SIDEBAR_WIDTH", width: 248 })}
        data-dragging={resizing || undefined}
        className="covo-sidebar-resizer hidden md:block absolute inset-y-0 right-0 cursor-col-resize z-20"
      />
    </aside>
  );
};
