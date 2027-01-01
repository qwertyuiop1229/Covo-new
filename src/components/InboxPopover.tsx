import React, { useState } from 'react';
import {
  Inbox,
  CheckCheck,
  Check,
  X,
  Hash,
  AtSign,
  SlidersHorizontal,
  UserPlus,
  ArrowUpRight,
  Sparkles,
  BellOff,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { Channel, Message, Server, User } from '../types/covo';
import { formatCovoTimestamp } from '../utils/covoLogic';
import { AvatarWithStatus } from './AvatarWithStatus';
import { Tooltip } from './Tooltip';
import { AnimatedPresence } from './AnimatedPresence';

const FALLBACK_INBOX_USER: User = {
  id: 'unknown',
  username: 'member',
  displayName: 'メンバー',
  avatarColor: '#5865F2',
  bannerColor: '#3B429F',
  status: 'offline',
  bio: '',
  joinedAt: '',
};

interface InboxPopoverProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
  onClose: () => void;
}

type InboxTab = 'for_you' | 'unread' | 'mentions';

export const InboxPopover: React.FC<InboxPopoverProps> = ({
  state,
  dispatch,
  isExiting = false,
  onClose,
}) => {
  const [tab, setTab] = useState<InboxTab>('for_you');
  const [filterOpen, setFilterOpen] = useState(false);
  const [includeEveryone, setIncludeEveryone] = useState(true);
  const [includePersonal, setIncludePersonal] = useState(true);
  const [markingRead, setMarkingRead] = useState(false);

  const pendingIncoming = state.friends
    .filter((f) => f.type === 'pending_in')
    .map((f) => state.users[f.userId])
    .filter(Boolean);
  const unreadDms = state.dmThreads.filter(thread => thread.unreadCount > 0);

  const unreadItems: Array<{ server: Server; channel: Channel; messages: Message[] }> =
    state.servers.flatMap((server) =>
      server.channels
        .filter((c) => c.unread || (c.mentionCount && c.mentionCount > 0))
        .map((channel) => ({
          server,
          channel,
          messages: state.messages[channel.id] ?? [],
        })),
    );

  const mentionItems: Array<{ server: Server; channel: Channel; message: Message }> = [];
  for (const server of state.servers) {
    for (const channel of server.channels) {
      const msgs = state.messages[channel.id] ?? [];
      for (const msg of msgs) {
        if (state.dismissedMentionIds.includes(msg.id)) continue;
        if (!msg.mentionMe && !msg.mentionRoleOrEveryone) continue;
        if (msg.mentionRoleOrEveryone && !includeEveryone) continue;
        if (msg.mentionMe && !msg.mentionRoleOrEveryone && !includePersonal) continue;
        mentionItems.push({ server, channel, message: msg });
      }
    }
  }
  mentionItems.sort((a, b) => b.message.timestamp.localeCompare(a.message.timestamp));

  const unreadBadgeCount = unreadItems.length + unreadDms.length;
  const mentionBadgeCount = mentionItems.length;

  const jumpTo = (serverId: string, channelId: string, highlightMessageId?: string) => {
    dispatch({
      type: 'SELECT_CHANNEL',
      serverId,
      channelId,
      highlightMessageId,
    });
    onClose();
  };

  const directItems = unreadDms.map(thread => {
    const peer = state.users[thread.userId] ?? FALLBACK_INBOX_USER;
    return (
      <button
        key={thread.id}
        type="button"
        onClick={() => {
          dispatch({ type: 'SELECT_HOME', subView: { threadId: thread.id } });
          onClose();
        }}
        className="w-full flex items-center gap-2.5 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] px-3 py-2.5 text-left hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
      >
        <AvatarWithStatus user={peer} size={30} showStatus={false} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-bold text-[var(--dc-text-primary)]">{peer.displayName}</span>
          <span className="block text-[11px] text-[var(--dc-text-muted)]">ダイレクトメッセージ</span>
        </span>
        <span className="shrink-0 text-[11px] text-[var(--dc-text-secondary)]">未読{thread.unreadCount}件</span>
      </button>
    );
  });

  return (
    <div
      role="dialog"
      aria-label="受信ボックス"
      className={`${
        isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
      } covo-inbox-popover dc-floating-surface absolute top-9 right-3 w-[440px] max-w-[calc(100vw-24px)] rounded-xl overflow-hidden z-50 border`}
    >
      {/* Header */}
      <div
        className="px-4 pt-3 pb-2.5 border-b space-y-2.5"
        style={{ borderColor: 'var(--dc-border-subtle)' }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div
              className="w-7 h-7 rounded-lg flex items-center justify-center"
              style={{ backgroundColor: 'var(--dc-bg-elevated)' }}
            >
              <Inbox className="w-4 h-4 text-[var(--dc-text-primary)]" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[var(--dc-text-primary)] leading-tight">
                受信ボックス
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-1 relative">
            {tab === 'mentions' && (
              <Tooltip label="メンションを絞り込み" side="bottom">
                <button
                  type="button"
                  onClick={() => setFilterOpen((p) => !p)}
                  aria-label="メンションフィルター"
                  className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                    filterOpen
                      ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                      : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                  }`}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>
              </Tooltip>
            )}

            {unreadItems.length > 0 && (
              <Tooltip label="すべて既読にする" side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    const servers = new Set(unreadItems.map(item => item.server.id));
                    let pending = servers.size;
                    let failed = false;
                    setMarkingRead(true);
                    const done = (ok: boolean) => {
                      if (!ok) failed = true;
                      if (--pending) return;
                      setMarkingRead(false);
                      if (!failed) dispatch({ type: 'SHOW_TOAST', message: '受信ボックスをすべて既読にしました' });
                    };
                    servers.forEach(serverId => dispatch({ type: 'MARK_SERVER_READ', serverId, done }));
                  }}
                  disabled={markingRead}
                  aria-label="すべて既読にする"
                  className="p-1.5 rounded-md text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                >
                  <CheckCheck className="w-4 h-4" />
                </button>
              </Tooltip>
            )}

            <AnimatedPresence show={filterOpen && tab === 'mentions'} durationMs={125}>
              {(filterExiting) => (
                <div
                  className={`${
                    filterExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                  } dc-floating-surface absolute top-9 right-0 w-56 rounded-lg border p-2.5 z-50 space-y-2 text-xs`}
                >
                  <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">
                    表示するメンション
                  </div>
                  <label className="flex items-center justify-between cursor-pointer py-1">
                    <span className="text-[var(--dc-text-primary)]">@自分へのメンション</span>
                    <input
                      type="checkbox"
                      checked={includePersonal}
                      onChange={(e) => setIncludePersonal(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[var(--dc-brand)] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer py-1">
                    <span className="text-[var(--dc-text-primary)]">@everyone / @here</span>
                    <input
                      type="checkbox"
                      checked={includeEveryone}
                      onChange={(e) => setIncludeEveryone(e.target.checked)}
                      className="w-3.5 h-3.5 accent-[var(--dc-brand)] cursor-pointer"
                    />
                  </label>
                </div>
              )}
            </AnimatedPresence>
          </div>
        </div>

        {/* Visual Refresh Pill Tabs */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab('for_you')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'for_you'
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            <span>あなたへ</span>
            {pendingIncoming.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-[var(--dc-brand)] text-white tabular-nums">
                {pendingIncoming.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('unread')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'unread'
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            <span>未読</span>
            {unreadBadgeCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-[var(--dc-bg-elevated)] text-[var(--dc-text-primary)] tabular-nums">
                {unreadBadgeCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setTab('mentions')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
              tab === 'mentions'
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            <span>メンション</span>
            {mentionBadgeCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-[#F23F42] text-white tabular-nums">
                {mentionBadgeCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="max-h-[420px] overflow-y-auto dc-scroll p-3 space-y-3">
        {tab === 'for_you' && (
          <>
            {state.serverInvites?.map(invite=><button key={invite.ticket} type="button"
              className="flex items-center w-full text-left gap-3 p-3 rounded-lg cursor-pointer hover:bg-[var(--dc-bg-modifier-hover)]"
              onClick={()=>{onClose();dispatch({type:'SET_MODAL',modal:{type:'create_server'}})}}>
              <span className="grid place-items-center shrink-0 size-10 rounded-xl overflow-hidden text-white" style={{backgroundColor:invite.accent||'#354961'}}>
               {invite.icon?<img className="size-full object-cover" alt="" src={invite.icon}/>:Array.from(invite.title).slice(0,2).join('')}
              </span>
              <span className="min-w-0"><strong className="block truncate">{invite.title}</strong>
              <span className="text-xs text-[var(--dc-text-secondary)]">{invite.sender}さんからのサーバー招待</span></span>
            </button>)}
            {pendingIncoming.length > 0 && (
              <div className="space-y-2">
                <div className="px-1 text-[11px] font-bold text-[var(--dc-text-muted)] flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>フレンド申請 ({pendingIncoming.length})</span>
                </div>
                {pendingIncoming.map((user) => (
                  <div
                    key={user.id}
                    className="p-3 rounded-xl border flex items-center justify-between gap-3"
                    style={{
                      backgroundColor: 'var(--dc-bg-elevated)',
                      borderColor: 'var(--dc-border-subtle)',
                    }}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AvatarWithStatus
                        user={user}
                        size={36}
                        statusSize="sm"
                        ringColor="var(--dc-bg-elevated)"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--dc-text-primary)] truncate">
                          {user.displayName}
                        </div>
                        <div className="text-[11px] text-[var(--dc-text-muted)] truncate">
                          @{user.username} からフレンド申請が届いています
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Tooltip label="承認" side="top">
                        <button
                          type="button"
                          onClick={() => dispatch({ type: 'ACCEPT_FRIEND', userId: user.id })}
                          aria-label={`${user.displayName} を承認`}
                          className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] text-white transition-colors cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                      <Tooltip label="無視" side="top">
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })
                          }
                          aria-label={`${user.displayName} を無視`}
                          className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--dc-bg-sidebar)] hover:text-[#F23F42] text-[var(--dc-text-secondary)] transition-colors cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {directItems}
            <div className="space-y-2">
              <div className="px-1 text-[11px] font-bold text-[var(--dc-text-muted)] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" />
                <span>最近のハイライト</span>
              </div>

              {mentionItems.length === 0 && unreadBadgeCount === 0 && !state.serverInvites?.length && pendingIncoming.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <Inbox className="w-10 h-10 mx-auto text-[var(--dc-text-muted)] opacity-50" />
                  <div className="text-xs font-semibold text-[var(--dc-text-primary)]">
                    すべて確認済みです！
                  </div>
                  <p className="text-[11px] text-[var(--dc-text-muted)]">
                    新しいアクティビティやメンションが届くとここに表示されます。
                  </p>
                </div>
              ) : (
                mentionItems.slice(0, 3).map(({ server, channel, message }) => {
                  const author =
                    state.users[message.authorId] ??
                    state.users[state.currentUserId] ??
                    FALLBACK_INBOX_USER;
                  return (
                    <button
                      key={message.id}
                      type="button"
                      onClick={() => jumpTo(server.id, channel.id, message.id)}
                      className="w-full text-left p-3 rounded-xl border hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer space-y-1.5"
                      style={{
                        backgroundColor: 'var(--dc-bg-elevated)',
                        borderColor: 'var(--dc-border-subtle)',
                      }}
                    >
                      <div className="flex items-center justify-between text-[11px] text-[var(--dc-text-muted)]">
                        <span className="truncate font-semibold text-[var(--dc-text-secondary)]">
                          {server.name} · #{channel.name}
                        </span>
                        <span className="shrink-0 tabular-nums">
                          {formatCovoTimestamp(message.timestamp)}
                        </span>
                      </div>
                      <div className="flex items-start gap-2.5">
                        <AvatarWithStatus
                          user={author}
                          size={28}
                          showStatus={false}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-[var(--dc-text-primary)]">
                            {author.displayName}
                          </div>
                          <p className="text-xs text-[var(--dc-text-secondary)] line-clamp-2 leading-relaxed">
                            {message.content}
                          </p>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}

        {tab === 'unread' && (
          <>
            {directItems}
            {unreadBadgeCount === 0 ? (
              <div className="py-12 text-center space-y-2">
                <CheckCheck className="w-10 h-10 mx-auto text-[var(--dc-green)] opacity-75" />
                <div className="text-sm font-bold text-[var(--dc-text-primary)]">
                  未読のメッセージはありません
                </div>
                <p className="text-xs text-[var(--dc-text-muted)]">
                  すべてのチャンネルをチェックしました。
                </p>
              </div>
            ) : (
              unreadItems.map(({ server, channel, messages }) => {
                const latestMsg = messages[messages.length - 1];
                const author = latestMsg ? state.users[latestMsg.authorId] : undefined;
                return (
                  <div
                    key={channel.id}
                    className="rounded-xl border overflow-hidden"
                    style={{
                      backgroundColor: 'var(--dc-bg-elevated)',
                      borderColor: 'var(--dc-border-subtle)',
                    }}
                  >
                    <div
                      className="px-3 py-2 flex items-center justify-between gap-2 border-b"
                      style={{ borderColor: 'var(--dc-border-subtle)' }}
                    >
                      <button
                        type="button"
                        onClick={() => jumpTo(server.id, channel.id)}
                        className="flex items-center gap-2 min-w-0 text-left hover:underline cursor-pointer"
                      >
                        <span
                          className="w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-bold text-white shrink-0"
                          style={{ backgroundColor: server.accentColor }}
                        >
                          {server.shortName.slice(0, 2)}
                        </span>
                        <Hash className="w-3.5 h-3.5 text-[var(--dc-text-muted)] shrink-0" />
                        <span className="text-xs font-bold text-[var(--dc-text-primary)] truncate">
                          {channel.name}
                        </span>
                        <span className="text-[11px] text-[var(--dc-text-muted)] truncate">
                          — {server.name}
                        </span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        {channel.mentionCount ? (
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#F23F42] text-white tabular-nums">
                            {channel.mentionCount}
                          </span>
                        ) : null}
                        <Tooltip label="既読にする" side="top">
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: 'MARK_CHANNEL_READ',
                                serverId: server.id,
                                channelId: channel.id,
                              })
                            }
                            aria-label={`${channel.name} を既読にする`}
                            className="p-1 rounded hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>

                    {latestMsg && author && (
                      <button
                        type="button"
                        onClick={() => jumpTo(server.id, channel.id, latestMsg.id)}
                        className="w-full text-left p-3 hover:bg-[var(--dc-bg-modifier-hover)] flex items-start gap-2.5 transition-colors cursor-pointer"
                      >
                        <AvatarWithStatus user={author} size={30} showStatus={false} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[var(--dc-text-primary)]">
                              {author.displayName}
                            </span>
                            <span className="text-[10px] text-[var(--dc-text-muted)] tabular-nums">
                              {formatCovoTimestamp(latestMsg.timestamp)}
                            </span>
                          </div>
                          <p className="text-xs text-[var(--dc-text-secondary)] line-clamp-2 mt-0.5 leading-relaxed">
                            {latestMsg.content}
                          </p>
                        </div>
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}

        {tab === 'mentions' && (
          <>
            {mentionItems.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <AtSign className="w-10 h-10 mx-auto text-[var(--dc-text-muted)] opacity-50" />
                <div className="text-sm font-bold text-[var(--dc-text-primary)]">
                  メンションはありません
                </div>
                <p className="text-xs text-[var(--dc-text-muted)]">
                  あなた宛てのメンションや @everyone がここに集約されます。
                </p>
              </div>
            ) : (
              mentionItems.map(({ server, channel, message }) => {
                const author =
                  state.users[message.authorId] ??
                  state.users[state.currentUserId] ??
                  FALLBACK_INBOX_USER;
                return (
                  <div
                    key={message.id}
                    className="group p-3 rounded-xl border space-y-2"
                    style={{
                      backgroundColor: 'var(--dc-bg-elevated)',
                      borderColor: 'var(--dc-border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0 text-[11px] text-[var(--dc-text-muted)]">
                        <span className="font-semibold text-[var(--dc-text-secondary)] truncate">
                          {server.name}
                        </span>
                        <span>›</span>
                        <span className="truncate">#{channel.name}</span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => jumpTo(server.id, channel.id, message.id)}
                          className="px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 bg-[var(--dc-bg-sidebar)] hover:bg-[var(--dc-brand)] text-[var(--dc-text-secondary)] hover:text-white transition-colors cursor-pointer"
                        >
                          <span>ジャンプ</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                        <Tooltip label="非表示にする" side="top">
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({ type: 'DISMISS_MENTION', messageId: message.id })
                            }
                            aria-label="メンションを閉じる"
                            className="p-1 rounded hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>

                    <div className="flex items-start gap-2.5">
                      <AvatarWithStatus user={author} size={32} showStatus={false} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-[var(--dc-text-primary)]">
                            {author.displayName}
                          </span>
                          <span className="text-[10px] text-[var(--dc-text-muted)] tabular-nums">
                            {formatCovoTimestamp(message.timestamp)}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed mt-0.5">
                          {message.content}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}
      </div>

      {/* Footer note */}
      <div
        className="px-4 py-2 border-t flex items-center justify-between text-[11px] text-[var(--dc-text-muted)]"
        style={{ borderColor: 'var(--dc-border-subtle)' }}
      >
        <span className="flex items-center gap-1.5">
          <BellOff className="w-3.5 h-3.5" />
          <span>通知設定はユーザー設定から変更できます</span>
        </span>
        <button
          type="button"
          onClick={() => {
            dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'notifications' } });
            onClose();
          }}
          className="text-[var(--dc-text-link)] hover:underline cursor-pointer"
        >
          通知設定
        </button>
      </div>
    </div>
  );
};
