import { shouldSendOnEnter } from '../utils/chatComposer';
import { ChatEmojiText, EmojiComposer, insertChatEmoji } from './ChatEmojiPicker';
import { MESSAGE_WRITES_PAUSED } from '../security/phase0';
import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  Ellipsis,
  Hash,
  AtSign,
  Bell,
  BellOff,
  Pin,
  Users,
  Search,
  MessageSquareText,
  PlusCircle,
  Smile,
  Sticker,
  Image as ImageIcon,
  Reply,
  Pencil,
  Trash2,
  X,
  Send,
  Volume2,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Monitor,
  PhoneOff,
  FileArchive,
  Upload,
  Vote,
  Plus,
  RotateCcw,
  AlertTriangle,
  Lock,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import { ChatTimeline, type TimelineHandle } from './ChatTimeline';
import {
  formatDateDivider,
  formatCovoTimestamp,
  formatShortTime,
  isDifferentDay,
  shouldGroupMessages,
} from '../utils/covoLogic';
import {
  canDeleteMessage,
  getMemberTopRole,
  hasServerPermission,
} from '../utils/covoModel';
import { AvatarWithStatus } from './AvatarWithStatus';
import { MemberList } from './MemberList';
import { Tooltip } from './Tooltip';
import { AnimatedPresence, useAnimatedValue } from './AnimatedPresence';

interface ChatAreaProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onSelectProfilePopout: (userId: string, rect: DOMRect) => void;
  onOpenMobileMenu?: () => void;
  onRetryConnection?: () => void;
  onTypingActivity?: (active: boolean, roomId: string) => void;
}

const QUICK_EMOJIS = ['👍', '🔥', '😂', '❤️', '👀', '🎉', '✨', '💯'];
const STICKER_TAGS = [
  { label: 'いいね！', text: '👍✨ 【いいね！】' },
  { label: 'お祝い', text: '🎉🥳 【おめでとう！】' },
  { label: '了解です', text: '🫡✅ 【了解しました！】' },
  { label: 'お疲れ様', text: '☕🌙 【お疲れ様です！】' },
  { label: '開発中', text: '💻🔥 【集中開発中】' },
  { label: 'すごい！', text: '🤩💯 【すごい！】' },
];
const EMOJI_GROUPS = [
  {
    label: 'よく使う絵文字',
    items: ['😀', '😂', '🥰', '😎', '🤔', '🙌', '👏', '🔥', '✨', '🎉', '💯', '❤️', '👍', '👀', '🚀', '☕'],
  },
  {
    label: 'リアクション',
    items: ['✅', '⚡', '💎', '🎮', '🎧', '📌', '💡', '🛠️', '🎨', '📢', '🌸', '🌙'],
  },
];

export const ChatArea: React.FC<ChatAreaProps> = ({
  state,
  dispatch,
  onSelectProfilePopout,
  onOpenMobileMenu,
  onRetryConnection,
  onTypingActivity,
}) => {
  const [composerText, setComposerText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [mobileMembersOpen, setMobileMembersOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [stampPickerOpen, setStampPickerOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [reactingMessageId, setReactingMessageId] = useState<string | null>(null);
  const { rendered: renderedReactingId, isExiting: reactingExiting } = useAnimatedValue(
    reactingMessageId,
    130,
  );
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const timeline = useRef<TimelineHandle>(null);

  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const headerPopoverRef = useRef<HTMLDivElement>(null);
  const composerPopoverRef = useRef<HTMLDivElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);


  const isDmMode = state.activeNav === 'dm';
  const activeServer = state.servers.find((s) => s.id === state.activeServerId);
  const activeChannel = !isDmMode
    ? activeServer?.channels.find((c) => c.id === state.activeChannelId)
    : undefined;

  const dmThread =
    isDmMode && typeof state.dmSubView === 'object'
      ? state.dmThreads.find((t) => t.id === (state.dmSubView as { threadId: string }).threadId)
      : undefined;
  const dmUser = dmThread ? state.users[dmThread.userId] : undefined;
  const isBlockedDm = Boolean(
    isDmMode &&
      dmThread &&
      state.friends.some((f) => f.userId === dmThread.userId && f.type === 'blocked'),
  );
  const isLiveChat = state.appMode === 'firebase';
  const canSendMessages = !isLiveChat && (isDmMode
    ? !isBlockedDm
    : hasServerPermission(activeServer, state.currentUserId, 'sendMessages'));
  const canManageMessages =
    isDmMode || hasServerPermission(activeServer, state.currentUserId, 'manageMessages');

  const targetChannelId = isDmMode ? dmThread?.id ?? '' : activeChannel?.id ?? '';
  const allMessages = state.messages[targetChannelId] ?? [];
  useEffect(() => { setMobileMembersOpen(false); setMobileActionsOpen(false); }, [targetChannelId]);

  const filteredMessages = searchQuery.trim()
    ? allMessages.filter((m) =>
        m.content.toLowerCase().includes(searchQuery.trim().toLowerCase()),
      )
    : allMessages;
  const pinnedMessages = allMessages.filter((m) => m.pinned);
  const isMutedChannel = state.mutedChannelIds.includes(targetChannelId);

  const replyTarget = state.replyToMessageId
    ? allMessages.find((m) => m.id === state.replyToMessageId)
    : undefined;
  const replyAuthor = replyTarget ? state.users[replyTarget.authorId] : undefined;

  useEffect(() => {
    if (!state.highlightedMessageId) return;
    if (searchQuery) { setSearchQuery(''); return; }
    timeline.current?.jump(state.highlightedMessageId);
    const timer = setTimeout(() => dispatch({ type: 'CLEAR_HIGHLIGHT_MESSAGE' }), 2400);
    return () => clearTimeout(timer);
  }, [targetChannelId, state.highlightedMessageId, dispatch, searchQuery]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (headerPopoverRef.current && !headerPopoverRef.current.contains(e.target as Node)) {
        setPinnedOpen(false);
        setThreadsOpen(false);
        setMobileActionsOpen(false);
      }
      if (composerPopoverRef.current && !composerPopoverRef.current.contains(e.target as Node)) {
        setEmojiPickerOpen(false);
        setStampPickerOpen(false);
        setPlusMenuOpen(false);
      }
      const target = e.target as HTMLElement | null;
      if (target && !target.closest('[data-reaction-picker="true"]')) {
        setReactingMessageId(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Voice Channel Stage Grid View
  if (state.voiceChannelViewOpen && state.connectedVoiceChannelId) {
    const voiceChannel = state.servers
      .flatMap((s) => s.channels)
      .find((c) => c.id === state.connectedVoiceChannelId);

    if (voiceChannel) {
      const participants = (voiceChannel.voiceUsers ?? [])
        .map((id) => state.users[id])
        .filter(Boolean);

      return (
        <main className="flex-1 flex flex-col min-w-0 bg-[#0B0C0E] text-white border-t border-[var(--dc-border-subtle)]">
          <div className="covo-chat-header h-12 px-4 flex items-center justify-between border-b border-white/10 shrink-0">
            {onOpenMobileMenu && <button type="button" aria-label="一覧に戻る" className="covo-mobile-back" onClick={onOpenMobileMenu}><ArrowLeft size={21} /></button>}
            <div className="flex items-center gap-2">
              <Volume2 className="w-5 h-5 text-[var(--dc-green)]" />
              <span className="text-sm font-bold">{voiceChannel.name}</span>
              <span className="text-xs text-white/50 tabular-nums">
                · {participants.length}人が参加中
              </span>
            </div>
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_VOICE_VIEW_OPEN', open: false })}
              className="px-3 py-1.5 rounded-md text-xs font-semibold bg-white/10 hover:bg-white/20 transition-colors cursor-pointer"
            >
              テキストチャンネルへ戻る
            </button>
          </div>

          <div className="flex-1 p-6 flex items-center justify-center overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 w-full max-w-4xl">
              {participants.map((u) => {
                const isMe = u.id === state.currentUserId;
                const isMuted = isMe ? state.muted : u.id === 'u_aoi';
                const hasCamera = isMe && state.cameraOn;
                return (
                  <div
                    key={u.id}
                    className={`aspect-video rounded-xl relative flex flex-col items-center justify-center p-4 transition-all border-2 ${
                      !isMuted ? 'border-[var(--dc-green)]' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: u.bannerColor || '#1E1F22' }}
                  >
                    {hasCamera ? (
                      <div className="text-center space-y-2">
                        <Video className="w-10 h-10 mx-auto text-white/80" />
                        <div className="text-xs text-white/75">カメラプレビュー有効</div>
                      </div>
                    ) : (
                      <AvatarWithStatus user={u} size={72} showStatus={false} />
                    )}

                    <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between">
                      <span className="px-2 py-1 rounded-md bg-black/55 text-xs font-semibold flex items-center gap-1.5">
                        {isMuted && <MicOff className="w-3.5 h-3.5 text-[#F23F42]" />}
                        <span>{u.displayName}</span>
                      </span>
                      {isMe && state.screenShareOn && (
                        <span className="px-2 py-0.5 rounded bg-[var(--dc-green)] text-[10px] font-bold">
                          画面共有中
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Voice Stage Bottom Dock */}
          <div className="h-20 flex items-center justify-center gap-3 pb-2 shrink-0">
            <Tooltip label={state.muted ? 'ミュート解除' : 'ミュート'} side="top">
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_MUTE' })}
                aria-label={state.muted ? 'ミュート解除' : 'ミュート'}
                className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  state.muted ? 'bg-white text-black' : 'bg-[#2B2D31] hover:bg-[#383A40] text-white'
                }`}
              >
                {state.muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
              </button>
            </Tooltip>

            <Tooltip label="カメラ切替" side="top">
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_CAMERA' })}
                aria-label="カメラ切替"
                className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  state.cameraOn
                    ? 'bg-white text-black'
                    : 'bg-[#2B2D31] hover:bg-[#383A40] text-white'
                }`}
              >
                {state.cameraOn ? <Video className="w-5 h-5" /> : <VideoOff className="w-5 h-5" />}
              </button>
            </Tooltip>

            <Tooltip label="画面共有切替" side="top">
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_SCREENSHARE' })}
                aria-label="画面共有切替"
                className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  state.screenShareOn
                    ? 'bg-[var(--dc-green)] text-white'
                    : 'bg-[#2B2D31] hover:bg-[#383A40] text-white'
                }`}
              >
                <Monitor className="w-5 h-5" />
              </button>
            </Tooltip>

            <Tooltip label="通話を切断" side="top">
              <button
                type="button"
                onClick={() => dispatch({ type: 'DISCONNECT_VOICE' })}
                aria-label="通話を切断"
                className="w-14 h-12 rounded-full bg-[#DA373C] hover:bg-[#A12828] text-white flex items-center justify-center transition-colors cursor-pointer"
              >
                <PhoneOff className="w-5 h-5" />
              </button>
            </Tooltip>
          </div>
        </main>
      );
    }
  }

  const handleSend = () => {
    if (!canSendMessages || !composerText.trim() || !targetChannelId) return;
    onTypingActivity?.(false, targetChannelId);
    dispatch({
      type: 'SEND_MESSAGE',
      channelId: targetChannelId,
      content: composerText,
    });
    setComposerText('');
  };

  const renderMessageContent = (text: string) => {
    const parts = text.split(/(`[^`]+`|@[^\s]+)/g);
    return parts.map((part, idx) => {
      if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
        return (
          <code
            key={idx}
            className="px-1.5 py-0.5 rounded text-[0.85em] font-mono-tabular border"
            style={{
              backgroundColor: 'var(--dc-bg-elevated)',
              borderColor: 'var(--dc-border-subtle)',
            }}
          >
            <ChatEmojiText text={part.slice(1, -1)} inline />
          </code>
        );
      }
      if (part.startsWith('@') && part.length > 1) {
        return (
          <span
            key={idx}
            className="px-1 rounded font-medium bg-[var(--dc-brand)]/25 text-[var(--dc-text-link)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
          >
            <ChatEmojiText text={part} inline />
          </span>
        );
      }
      return <React.Fragment key={idx}><ChatEmojiText text={part} inline={parts.length > 1} /></React.Fragment>;
    });
  };

  const compactMode = state.appSettings.compactMessageMode;
  const groupSpacingPx = state.appSettings.messageGroupSpacing;

  return (
    <main key={targetChannelId}
      className="pane-enter dc-theme-surface flex-1 flex flex-col min-w-0 border-t"
      style={{
        backgroundColor: 'var(--dc-bg-canvas)',
        borderColor: 'var(--dc-border-subtle)',
      }}
    >
      {/* Channel / DM Header */}
      <div
        className="covo-chat-header h-12 px-3 md:px-4 flex items-center justify-between gap-2 md:gap-3 border-b shrink-0 relative z-20"
        style={{ borderColor: 'var(--dc-border-subtle)' }}
        ref={headerPopoverRef}
      >
        {onOpenMobileMenu && <button type="button" aria-label="一覧に戻る" className="covo-mobile-back" onClick={onOpenMobileMenu}><ArrowLeft size={21} /></button>}
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {isDmMode ? (
            dmUser ? (
              <>
                <AtSign className="w-5 h-5 text-[var(--dc-text-muted)] shrink-0" />
                <h1 className="text-[15px] font-bold text-[var(--dc-text-primary)] whitespace-nowrap">
                  {dmUser.displayName}
                </h1>
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      dmUser.status === 'online'
                        ? 'var(--dc-green)'
                        : dmUser.status === 'idle'
                          ? 'var(--dc-yellow)'
                          : dmUser.status === 'dnd'
                            ? 'var(--dc-red)'
                            : 'var(--dc-offline)',
                  }}
                />
                {dmUser.customStatus && (
                  <>
                    <div className="w-px h-4 bg-[var(--dc-border-strong)] mx-1 hidden sm:block" />
                    <p className="text-xs text-[var(--dc-text-muted)] truncate hidden sm:block">
                      {dmUser.customStatus}
                    </p>
                  </>
                )}
              </>
            ) : (
              <>
                <AtSign className="w-5 h-5 text-[var(--dc-text-muted)] shrink-0" />
                <h1 className="text-[15px] font-bold text-[var(--dc-text-primary)] whitespace-nowrap">
                  ダイレクトメッセージ
                </h1>
              </>
            )
          ) : (
            <>
              <Hash className="w-5 h-5 text-[var(--dc-text-muted)] shrink-0" />
              <h1 className="text-[15px] font-bold text-[var(--dc-text-primary)] whitespace-nowrap">
                {activeChannel?.name ?? 'チャンネル'}
              </h1>
              {activeChannel?.topic && (
                <>
                  <div className="w-px h-4 bg-[var(--dc-border-strong)] mx-1 hidden md:block" />
                  <p className="text-xs text-[var(--dc-text-muted)] truncate hidden md:block">
                    {activeChannel.topic}
                  </p>
                </>
              )}
            </>
          )}
        </div>

        {/* Header Actions */}
        <div className="hidden items-center gap-1.5 shrink-0 md:flex">
          {!isDmMode && (
            <>
              <Tooltip label="スレッド" side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    setThreadsOpen((p) => !p);
                    setPinnedOpen(false);
                  }}
                  aria-label="スレッド"
                  className={`p-1.5 rounded hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer ${
                    threadsOpen ? 'text-[var(--dc-text-primary)]' : 'text-[var(--dc-text-secondary)]'
                  }`}
                >
                  <MessageSquareText className="w-5 h-5" />
                </button>
              </Tooltip>

              <Tooltip label={isMutedChannel ? '通知オン' : 'チャンネルをミュート'} side="bottom">
                <button
                  type="button"
                  onClick={() => {
                    dispatch({ type: 'TOGGLE_MUTE_CHANNEL', channelId: targetChannelId });
                    dispatch({
                      type: 'SHOW_TOAST',
                      message: isMutedChannel
                        ? 'チャンネル通知をオンにしました'
                        : 'チャンネルをミュートしました',
                    });
                  }}
                  aria-label="通知設定"
                  className="p-1.5 rounded hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                >
                  {isMutedChannel ? <BellOff className="w-5 h-5" /> : <Bell className="w-5 h-5" />}
                </button>
              </Tooltip>
            </>
          )}

          <Tooltip label="ピン留めされたメッセージ" side="bottom">
            <button
              type="button"
              onClick={() => {
                setPinnedOpen((p) => !p);
                setThreadsOpen(false);
              }}
              aria-label="ピン留めされたメッセージ"
              className={`relative p-1.5 rounded hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer ${
                pinnedOpen ? 'text-[var(--dc-text-primary)]' : 'text-[var(--dc-text-secondary)]'
              }`}
            >
              <Pin className="w-5 h-5" />
              {pinnedMessages.length > 0 && (
                <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#F23F42]" />
              )}
            </button>
          </Tooltip>

          {!isDmMode && (
            <Tooltip label={state.showMemberList ? 'メンバーリストを非表示' : 'メンバーリストを表示'} side="bottom">
              <button
                type="button"
                onClick={() => dispatch({ type: 'TOGGLE_MEMBER_LIST' })}
                aria-label="メンバーリストを表示または非表示"
                className={`p-1.5 rounded hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer hidden lg:flex ${
                  state.showMemberList
                    ? 'text-[var(--dc-text-primary)]'
                    : 'text-[var(--dc-text-secondary)]'
                }`}
              >
                <Users className="w-5 h-5" />
              </button>
            </Tooltip>
          )}

          {!isDmMode && (
            <button type="button" onClick={() => setMobileMembersOpen(!mobileMembersOpen)}
              aria-label="メンバー一覧" aria-expanded={mobileMembersOpen}
              className="hidden h-10 w-10 place-items-center rounded-md hover:bg-[var(--dc-bg-modifier-hover)] md:grid lg:hidden">
              <Users size={19} />
            </button>
          )}

          {/* Live Message Search */}
          <div
            className="hidden sm:flex items-center gap-1.5 px-2 h-7 w-36 focus-within:w-52 rounded-md transition-all border"
            style={{
              backgroundColor: 'var(--dc-bg-input)',
              borderColor: 'var(--dc-border-subtle)',
            }}
          >
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="検索"
              aria-label="メッセージを検索"
              className="w-full bg-transparent text-xs text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
            />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="検索をクリア"
                className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : (
              <Search className="w-3.5 h-3.5 text-[var(--dc-text-muted)] shrink-0" />
            )}
          </div>
        </div>

        {onOpenMobileMenu && (
          <button type="button" className="covo-mobile-icon" aria-label="会話の操作"
            aria-expanded={mobileActionsOpen} onClick={() => {
              setMobileActionsOpen(!mobileActionsOpen);
              setPinnedOpen(false);
              setThreadsOpen(false);
            }}><Ellipsis size={23} /></button>
        )}
        <AnimatedPresence show={Boolean(onOpenMobileMenu) && mobileActionsOpen} durationMs={130}>
          {(isExiting) => (
            <div className={isExiting ? 'covo-mobile-actions dc-floating-surface animate-dc-pop-out' : 'covo-mobile-actions dc-floating-surface animate-dc-pop'}
              role="group" aria-label="会話の操作">
              <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) setMobileActionsOpen(false); }}
                className="covo-field w-full" placeholder="メッセージを検索" aria-label="メッセージを検索" />
              <button type="button" onClick={() => { setPinnedOpen(true); setMobileActionsOpen(false); }}><Pin size={18} />ピン留めされたメッセージ</button>
              {!isDmMode && <>
                <button type="button" onClick={() => { setThreadsOpen(true); setMobileActionsOpen(false); }}><MessageSquareText size={18} />スレッド</button>
                <button type="button" onClick={() => { setMobileMembersOpen(!mobileMembersOpen); setMobileActionsOpen(false); }}><Users size={18} />{mobileMembersOpen ? 'メンバー一覧を閉じる' : 'メンバー一覧'}</button>
                <button type="button" onClick={() => { dispatch({ type: 'TOGGLE_MUTE_CHANNEL', channelId: targetChannelId }); setMobileActionsOpen(false); }}>
                  {isMutedChannel ? <Bell size={18} /> : <BellOff size={18} />}{isMutedChannel ? 'チャンネル通知をオンにする' : 'チャンネルをミュート'}
                </button>
              </>}
            </div>
          )}
        </AnimatedPresence>

        {/* Pinned Messages Popover */}
        <AnimatedPresence show={pinnedOpen} durationMs={130}>
          {(isExiting) => (
            <div
              className={`${
                isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
              } dc-floating-surface absolute top-12 right-4 w-96 rounded-xl border overflow-hidden z-50`}
            >
              <div
                className="px-4 py-3 border-b flex items-center justify-between"
                style={{ borderColor: 'var(--dc-border-subtle)' }}
              >
                <span className="text-sm font-bold text-[var(--dc-text-primary)]">
                  ピン留めされたメッセージ
                </span>
                <span className="text-xs text-[var(--dc-text-muted)] tabular-nums">
                  {pinnedMessages.length}件
                </span>
              </div>
              <div className="max-h-80 overflow-y-auto dc-scroll p-3 space-y-2.5">
                {pinnedMessages.length === 0 ? (
                  <div className="py-8 text-center text-xs text-[var(--dc-text-muted)]">
                    このチャンネルにはピン留めされたメッセージがありません
                  </div>
                ) : (
                  pinnedMessages.map((pm) => {
                    const author = state.users[pm.authorId];
                    return (
                      <div
                        key={pm.id}
                        className="p-3 rounded-lg border"
                        style={{
                          backgroundColor: 'var(--dc-bg-elevated)',
                          borderColor: 'var(--dc-border-subtle)',
                        }}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs font-bold text-[var(--dc-text-primary)]">
                            {author?.displayName ?? 'ユーザー'}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: 'TOGGLE_PIN_MESSAGE',
                                channelId: targetChannelId,
                                messageId: pm.id,
                              })
                            }
                            className="text-[11px] text-[var(--dc-text-muted)] hover:text-[#F23F42] cursor-pointer"
                          >
                            解除
                          </button>
                        </div>
                        <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed">
                          <ChatEmojiText text={pm.content} inline />
                        </p>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </AnimatedPresence>

        {/* Threads Popover */}
        <AnimatedPresence show={threadsOpen} durationMs={130}>
          {(isExiting) => {
            const replyCounts = new Map<string, number>();
            for (const m of allMessages) {
              if (m.replyToId) {
                replyCounts.set(m.replyToId, (replyCounts.get(m.replyToId) ?? 0) + 1);
              }
            }
            const activeThreadParents = allMessages.filter((m) => (replyCounts.get(m.id) ?? 0) > 0);
            return (
              <div
                className={`${
                  isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                } dc-floating-surface absolute top-12 right-16 w-80 rounded-xl border overflow-hidden z-50`}
              >
                <div
                  className="px-4 py-3 border-b flex items-center justify-between"
                  style={{ borderColor: 'var(--dc-border-subtle)' }}
                >
                  <span className="text-sm font-bold text-[var(--dc-text-primary)]">
                    返信スレッド一覧
                  </span>
                  <span className="text-xs text-[var(--dc-text-muted)] tabular-nums">
                    {activeThreadParents.length}件
                  </span>
                </div>
                <div className="max-h-72 overflow-y-auto dc-scroll p-3 space-y-2">
                  {activeThreadParents.length === 0 ? (
                    <p className="py-5 text-center text-xs text-[var(--dc-text-muted)] leading-relaxed">
                      まだ返信スレッドはありません。メッセージの「返信」から会話を繋げられます。
                    </p>
                  ) : (
                    activeThreadParents.map((parent) => {
                      const author = state.users[parent.authorId];
                      const count = replyCounts.get(parent.id) ?? 0;
                      return (
                        <button
                          key={parent.id}
                          type="button"
                          onClick={() => {
                            if (activeServer && activeChannel) {
                              dispatch({
                                type: 'SELECT_CHANNEL',
                                serverId: activeServer.id,
                                channelId: activeChannel.id,
                                highlightMessageId: parent.id,
                              });
                            } else timeline.current?.jump(parent.id);
                            setThreadsOpen(false);
                          }}
                          className="w-full p-2.5 rounded-lg border text-left hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer space-y-1"
                          style={{
                            backgroundColor: 'var(--dc-bg-elevated)',
                            borderColor: 'var(--dc-border-subtle)',
                          }}
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-[var(--dc-text-primary)]">
                              {author?.displayName ?? 'ユーザー'}
                            </span>
                            <span className="text-[var(--dc-brand)] font-semibold tabular-nums">
                              {count}件の返信
                            </span>
                          </div>
                          <p className="text-xs text-[var(--dc-text-secondary)] truncate">
                            <ChatEmojiText text={parent.content} inline />
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          }}
        </AnimatedPresence>
      </div>

      {onOpenMobileMenu && searchQuery.trim() && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dc-border-subtle)] px-3 text-sm">
          <p className="min-w-0 flex-1 truncate">「{searchQuery}」の検索結果</p>
          <button type="button" className="covo-mobile-icon" aria-label="検索をクリア" onClick={() => setSearchQuery('')}><X size={18} /></button>
        </div>
      )}

      {/* Body + MemberList */}
      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          {state.connectionError && (
            <div className="mx-4 mt-3 px-3.5 py-2.5 rounded-xl border border-[#F23F42]/40 bg-[#F23F42]/12 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-[#F23F42] min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="truncate">{state.connectionError}</span>
              </div>
              {onRetryConnection && (
                <button
                  type="button"
                  onClick={onRetryConnection}
                  className="px-2.5 py-1 rounded-md bg-[#F23F42] text-white font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>再試行</span>
                </button>
              )}
            </div>
          )}

          {/* Empty Workspace Onboarding when no server or channel is selected in Firebase mode */}
          {!targetChannelId ? (
            <div className="flex-1 flex items-center justify-center p-6">
              <div
                className="max-w-md w-full rounded-2xl border p-6 text-center space-y-4"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <div className="w-12 h-12 rounded-2xl bg-[var(--dc-brand)]/15 text-[var(--dc-brand)] flex items-center justify-center mx-auto">
                  <Hash className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold text-[var(--dc-text-primary)]">
                    最初のチャットを始めましょう
                  </h2>
                  <p className="text-xs text-[var(--dc-text-muted)] leading-relaxed">
                    新しいサーバーを作成するか、招待リンクで参加、またはユーザーを検索して1対1のDMを開始できます。
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'create_server' } })}
                    className="flex-1 py-2.5 px-3 rounded-lg text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>サーバー作成・参加</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}
                    className="flex-1 py-2.5 px-3 rounded-lg text-xs font-semibold border border-[var(--dc-border-strong)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <AtSign className="w-4 h-4" />
                    <span>ユーザー検索DM</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
          <div className="relative min-h-0 flex-1">
          <div
            ref={scrollAreaRef}
            className="covo-history covo-demo-history h-full overflow-y-auto dc-scroll px-3 md:px-4 pb-5"
          >
            {/* Welcome Banner */}
            <div
              className="pt-8 pb-5 mb-2 border-b"
              style={{ borderColor: 'var(--dc-border-subtle)' }}
            >
              {isDmMode ? (
                dmUser ? (
                  <div className="space-y-2">
                    <AvatarWithStatus user={dmUser} size={76} showStatus={false} />
                    <h2 className="text-2xl font-bold text-[var(--dc-text-primary)]">
                      {dmUser.displayName}
                    </h2>
                    <p className="text-sm text-[var(--dc-text-secondary)]">
                      @{dmUser.username} さんとのダイレクトメッセージの始まりです。
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div
                      className="w-16 h-16 rounded-full flex items-center justify-center"
                      style={{ backgroundColor: 'var(--dc-bg-elevated)' }}
                    >
                      <AtSign className="w-8 h-8 text-[var(--dc-text-primary)]" />
                    </div>
                    <h2 className="text-2xl font-bold text-[var(--dc-text-primary)]">
                      ダイレクトメッセージ
                    </h2>
                    <p className="text-sm text-[var(--dc-text-secondary)]">
                      会話の履歴を読み込んでいます...
                    </p>
                  </div>
                )
              ) : (
                <div className="space-y-2">
                  <div
                    className="w-16 h-16 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: 'var(--dc-bg-elevated)' }}
                  >
                    <Hash className="w-9 h-9 text-[var(--dc-text-primary)]" />
                  </div>
                  <h2 className="text-2xl font-bold text-[var(--dc-text-primary)]">
                    #{activeChannel?.name ?? '一般'} へようこそ！
                  </h2>
                  <p className="text-sm text-[var(--dc-text-secondary)]">
                    ここは #{activeChannel?.name} チャンネルの始まりです。
                    {activeChannel?.topic ? ` ${activeChannel.topic}` : ''}
                  </p>
                </div>
              )}
            </div>

            {state.messagesLoading && filteredMessages.length === 0 ? (
              <div className="py-6 space-y-4">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="flex items-start gap-3.5 animate-pulse">
                    <div className="w-10 h-10 rounded-full bg-[var(--dc-bg-elevated)] shrink-0" />
                    <div className="flex-1 space-y-2 pt-1">
                      <div className="h-3.5 w-32 rounded bg-[var(--dc-bg-elevated)]" />
                      <div className="h-3.5 w-3/4 rounded bg-[var(--dc-bg-elevated)]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : filteredMessages.length === 0 ? (
              <div className="py-12 text-center text-sm text-[var(--dc-text-muted)]">
                {searchQuery
                  ? `「${searchQuery}」に一致するメッセージはありません`
                  : 'まだメッセージがありません。最初のメッセージを送ってみましょう！'}
              </div>
            ) : (
              <div>
                <ChatTimeline key={targetChannelId + ':' + searchQuery} handle={timeline} scroll={scrollAreaRef}
                  prefix="chat-" roomKey={searchQuery ? '' : JSON.stringify([state.appMode, state.currentUserId, targetChannelId])}
                  lines={filteredMessages} own={(msg) => msg.authorId === state.currentUserId} render={(msg, index) => {
                  const prevMsg = index > 0 ? filteredMessages[index - 1] : undefined;
                  const showDateDivider = isDifferentDay(prevMsg?.timestamp, msg.timestamp);
                  const grouped = !state.appSettings.bubbleMessageMode && !compactMode && !showDateDivider && shouldGroupMessages(prevMsg, msg);
                  const author = state.users[msg.authorId] ?? {
                    id: msg.authorId,
                    username: 'member',
                    displayName: 'メンバー',
                    avatarColor: '#5865F2',
                    bannerColor: '#3B429F',
                    status: 'offline' as const,
                    bio: '',
                    joinedAt: '',
                  };
                  const authorDisplay =
                    !isDmMode && activeServer
                      ? author.serverNicknames?.[activeServer.id] || author.displayName
                      : author.displayName;
                  const replyParent = msg.replyToId
                    ? allMessages.find((m) => m.id === msg.replyToId)
                    : undefined;
                  const replyParentAuthor = replyParent
                    ? state.users[replyParent.authorId]
                    : undefined;
                  const isOwn = msg.authorId === state.currentUserId;
                  const canDelete = canDeleteMessage(
                    activeServer,
                    state.currentUserId,
                    msg.authorId,
                    isDmMode,
                  );
                  const authorRoleColor = !isDmMode
                    ? getMemberTopRole(activeServer, author.id)?.color
                    : undefined;
                  const isHighlighted = state.highlightedMessageId === msg.id;

                  return (
                    <React.Fragment key={msg.id}>
                      {showDateDivider && (
                        <div className="relative flex items-center justify-center my-4">
                          <div
                            className="absolute inset-x-0 h-px"
                            style={{ backgroundColor: 'var(--dc-border-subtle)' }}
                          />
                          <span
                            className="relative px-2.5 text-[11px] font-semibold text-[var(--dc-text-muted)]"
                            style={{ backgroundColor: 'var(--dc-bg-canvas)' }}
                          >
                            {formatDateDivider(msg.timestamp)}
                          </span>
                        </div>
                      )}

                      <div
                        data-mine={isOwn} data-dm={isDmMode || undefined} data-chat-message="" data-menu-selected={state.contextMenu?.kind === 'message' && state.contextMenu.targetId === msg.id || undefined} id={'chat-' + msg.id} tabIndex={state.appSettings.bubbleMessageMode ? 0 : -1}
                        className={`group relative px-2 -mx-2 rounded-md hover:bg-[var(--dc-bg-modifier-hover)] transition-colors ${
                          msg.pinned ? 'bg-[var(--dc-bg-mention)]' : ''
                        } ${isHighlighted ? 'ring-2 ring-[var(--dc-brand)] bg-[var(--dc-brand)]/10' : ''}`}
                        style={{
                          marginTop: compactMode ? '2px' : grouped ? '0px' : `${groupSpacingPx}px`,
                          paddingTop: compactMode ? '2px' : 'var(--dc-msg-py)',
                          paddingBottom: compactMode ? '2px' : 'var(--dc-msg-py)',
                        }}
                        data-hold-menu="" onKeyDown={(e) => {
                          if (e.target !== e.currentTarget || (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10'))) return;
                          e.preventDefault();
                          const position = e.currentTarget.getBoundingClientRect();
                          dispatch({ type: 'SET_CONTEXT_MENU', menu: {
                            x: position.left + 16, y: position.top + position.height / 2,
                            kind: 'message', targetId: msg.id, extraId: targetChannelId,
                          } });
                        }} onContextMenu={(e) => {
                          e.preventDefault();
                          dispatch({
                            type: 'SET_CONTEXT_MENU',
                            menu: {
                              x: e.clientX,
                              y: e.clientY,
                              kind: 'message',
                              targetId: msg.id,
                              extraId: targetChannelId,
                            },
                          });
                        }}
                      >
                        {/* Reply Preview Line */}
                        {replyParent && !compactMode && (
                          <div className="flex items-center gap-2 pl-4 mb-1 text-xs text-[var(--dc-text-muted)] min-w-0">
                            <div className="w-7 h-3 border-l-2 border-t-2 rounded-tl-md border-[var(--dc-text-muted)]/40 translate-y-1 shrink-0" />
                            <div className="shrink-0">
                              <AvatarWithStatus
                                user={replyParentAuthor ?? author}
                                size={16}
                                showStatus={false}
                              />
                            </div>
                            <span className="font-semibold text-[var(--dc-text-secondary)] shrink-0 whitespace-nowrap">
                              @{replyParentAuthor?.displayName ?? 'ユーザー'}
                            </span>
                            <span className="truncate min-w-0 flex-1 opacity-80">
                              <ChatEmojiText text={replyParent.content} inline />
                            </span>
                          </div>
                        )}

                        {compactMode ? (
                          <div className="flex items-baseline gap-2.5">
                            <span className="w-11 shrink-0 text-right text-[10px] font-mono-tabular text-[var(--dc-text-muted)]">
                              {formatShortTime(msg.timestamp)}
                            </span>
                            <button
                              type="button"
                              onClick={(e) =>
                                onSelectProfilePopout(
                                  author.id,
                                  e.currentTarget.getBoundingClientRect(),
                                )
                              }
                              data-hold-menu="" onContextMenu={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                dispatch({
                                  type: 'SET_CONTEXT_MENU',
                                  menu: {
                                    x: e.clientX,
                                    y: e.clientY,
                                    kind: 'user',
                                    targetId: author.id,
                                  },
                                });
                              }}
                              className="text-sm font-semibold text-[var(--dc-text-primary)] hover:underline shrink-0 cursor-pointer"
                            >
                              {authorDisplay}
                            </button>
                            <p
                              className="text-[var(--dc-text-primary)] leading-[1.4] whitespace-pre-wrap break-words min-w-0 flex-1"
                              style={{ fontSize: `${state.fontSize}px` }}
                            >
                              {renderMessageContent(msg.content)}
                            </p>
                          </div>
                        ) : (
                          <div className="covo-chat-line flex items-start gap-4">
                            {grouped ? (
                              <div className="w-10 shrink-0 text-right pt-0.5">
                                <span className="opacity-0 group-hover:opacity-100 text-[10px] font-mono-tabular text-[var(--dc-text-muted)]">
                                  {formatShortTime(msg.timestamp)}
                                </span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={(e) =>
                                  onSelectProfilePopout(
                                    author.id,
                                    e.currentTarget.getBoundingClientRect(),
                                  )
                                }
                                data-hold-menu="" onContextMenu={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  dispatch({
                                    type: 'SET_CONTEXT_MENU',
                                    menu: {
                                      x: e.clientX,
                                      y: e.clientY,
                                      kind: 'user',
                                      targetId: author.id,
                                    },
                                  });
                                }}
                                className="shrink-0 mt-0.5 cursor-pointer hover:opacity-90 transition-opacity"
                                aria-label={`${authorDisplay} のプロフィールを表示`}
                              >
                                <AvatarWithStatus
                                  user={author}
                                  size={40}
                                  showStatus={false}
                                />
                              </button>
                            )}

                            <div className="flex-1 min-w-0">
                              {!grouped && (
                                <div className="bubble-meta flex items-baseline gap-2 mb-0.5">
                                  <button
                                    type="button"
                                    onClick={(e) =>
                                      onSelectProfilePopout(
                                        author.id,
                                        e.currentTarget.getBoundingClientRect(),
                                      )
                                    }
                                    data-hold-menu="" onContextMenu={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      dispatch({
                                        type: 'SET_CONTEXT_MENU',
                                        menu: {
                                          x: e.clientX,
                                          y: e.clientY,
                                          kind: 'user',
                                          targetId: author.id,
                                        },
                                      });
                                    }}
                                    className="text-[15px] font-semibold hover:underline cursor-pointer"
                                    style={{
                                      color: authorRoleColor || 'var(--dc-text-primary)',
                                    }}
                                  >
                                    {authorDisplay}
                                  </button>
                                  <span className="text-[11px] text-[var(--dc-text-muted)] tabular-nums">
                                    {formatCovoTimestamp(msg.timestamp)}
                                  </span>
                                </div>
                              )}

                              {editingMessageId === msg.id ? (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    if (editingText.trim()) {
                                      dispatch({
                                        type: 'EDIT_MESSAGE',
                                        channelId: targetChannelId,
                                        messageId: msg.id,
                                        content: editingText.trim(),
                                      });
                                    }
                                    setEditingMessageId(null);
                                  }}
                                  className="my-1 space-y-1.5"
                                >
                                  <input
                                    type="text"
                                    value={editingText}
                                    onChange={(e) => setEditingText(e.target.value)}
                                    autoFocus
                                    className="w-full px-3 py-2 rounded-lg text-sm outline-none border border-[var(--dc-brand)]"
                                    style={{
                                      backgroundColor: 'var(--dc-bg-composer)',
                                      color: 'var(--dc-text-primary)',
                                    }}
                                  />
                                  <div className="flex items-center gap-2 text-[11px] text-[var(--dc-text-muted)]">
                                    <button
                                      type="button"
                                      onClick={() => setEditingMessageId(null)}
                                      className="text-[var(--dc-text-link)] hover:underline cursor-pointer"
                                    >
                                      キャンセル
                                    </button>
                                    <span>·</span>
                                    <button
                                      type="submit"
                                      className="text-[var(--dc-text-link)] hover:underline cursor-pointer"
                                    >
                                      Enterで保存
                                    </button>
                                  </div>
                                </form>
                              ) : (
                                <p
                                  className="bubble-text text-[var(--dc-text-primary)] leading-[1.45] whitespace-pre-wrap break-words"
                                  style={{ fontSize: `${state.fontSize}px` }}
                                >
                                  {renderMessageContent(msg.content)}
                                  {msg.edited && (
                                    <span className="ml-1.5 text-[10px] text-[var(--dc-text-muted)]">
                                      (編集済み)
                                    </span>
                                  )}
                                </p>
                              )}

                              {/* Attachment Card */}
                              {msg.attachmentName && (
                                <div
                                  className="mt-2 max-w-sm p-3 rounded-lg border flex items-center gap-3"
                                  style={{
                                    backgroundColor: 'var(--dc-bg-elevated)',
                                    borderColor: 'var(--dc-border-strong)',
                                  }}
                                >
                                  <FileArchive className="w-7 h-7 text-[var(--dc-brand)] shrink-0" />
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-semibold text-[var(--dc-text-link)] truncate">
                                      {msg.attachmentName}
                                    </div>
                                    <div className="text-[11px] text-[var(--dc-text-muted)] tabular-nums">
                                      {msg.attachmentSize ?? '1.2 MB'}
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Rich Embed Card */}
                              {msg.embed && state.appSettings.showEmbeds && (
                                <div
                                  className="mt-2 max-w-md rounded-lg p-3.5 border"
                                  style={{
                                    backgroundColor: 'var(--dc-bg-elevated)',
                                    borderColor: 'var(--dc-border-strong)',
                                    boxShadow: `inset 3px 0 0 ${msg.embed.color}`,
                                  }}
                                >
                                  {msg.embed.provider && (
                                    <div className="text-[11px] font-medium text-[var(--dc-text-muted)] mb-1">
                                      {msg.embed.provider}
                                    </div>
                                  )}
                                  <div className="text-sm font-bold text-[var(--dc-text-link)] mb-1">
                                    {msg.embed.title}
                                  </div>
                                  <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed">
                                    {msg.embed.description}
                                  </p>
                                  {msg.embed.footer && (
                                    <div
                                      className="mt-2 pt-2 border-t text-[11px] text-[var(--dc-text-muted)]"
                                      style={{ borderColor: 'var(--dc-border-subtle)' }}
                                    >
                                      {msg.embed.footer}
                                    </div>
                                  )}
                                </div>
                              )}

                              {/* Reactions Row */}
                              {msg.reactions.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                  {msg.reactions.map((r) => (
                                    <button
                                      key={r.emoji}
                                      type="button"
                                      onClick={() =>
                                        dispatch({
                                          type: 'TOGGLE_REACTION',
                                          channelId: targetChannelId,
                                          messageId: msg.id,
                                          emoji: r.emoji,
                                        })
                                      }
                                      className={`px-2 py-0.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 border transition-colors cursor-pointer tabular-nums ${
                                        r.reactedByMe
                                          ? 'bg-[var(--dc-brand)]/20 border-[var(--dc-brand)] text-[var(--dc-text-primary)]'
                                          : 'bg-[var(--dc-bg-elevated)] border-transparent hover:border-[var(--dc-border-strong)] text-[var(--dc-text-secondary)]'
                                      }`}
                                    >
                                      <span><ChatEmojiText text={r.emoji} inline /></span>
                                      <span>{r.count}</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Floating Message Hover Toolbar */}
                        <div className="covo-legacy-hover-toolbar dc-floating-surface opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity absolute -top-4 right-3 flex items-center gap-0.5 p-0.5 rounded-lg border z-10">
                          {QUICK_EMOJIS.slice(0, 3).map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() =>
                                dispatch({
                                  type: 'TOGGLE_REACTION',
                                  channelId: targetChannelId,
                                  messageId: msg.id,
                                  emoji: em,
                                })
                              }
                              aria-label={`${em} でリアクション`}
                              className="w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-sm cursor-pointer"
                            >
                              <ChatEmojiText text={em} inline />
                            </button>
                          ))}

                          <div className="w-px h-4 bg-[var(--dc-border-subtle)] mx-0.5" />

                          <Tooltip label="リアクションを付ける" side="top">
                            <button
                              type="button"
                              data-reaction-picker="true"
                              onClick={() =>
                                setReactingMessageId((cur) => (cur === msg.id ? null : msg.id))
                              }
                              aria-label="リアクションを追加"
                              className="w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                            >
                              <Smile className="w-4 h-4" />
                            </button>
                          </Tooltip>

                          {canSendMessages && (
                            <Tooltip label="返信" side="top">
                              <button
                                type="button"
                                onClick={() => dispatch({ type: 'SET_REPLY_TO', messageId: msg.id })}
                                aria-label="返信"
                                className="w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                              >
                                <Reply className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          )}

                          {canManageMessages && (
                            <Tooltip label={msg.pinned ? 'ピン留めを解除' : 'ピン留め'} side="top">
                              <button
                                type="button"
                                onClick={() =>
                                  dispatch({
                                    type: 'TOGGLE_PIN_MESSAGE',
                                    channelId: targetChannelId,
                                    messageId: msg.id,
                                  })
                                }
                                aria-label={msg.pinned ? 'ピン留めを解除' : 'ピン留め'}
                                className={`w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center cursor-pointer ${
                                  msg.pinned
                                    ? 'text-[#F0B232]'
                                    : 'text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)]'
                                }`}
                              >
                                <Pin className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          )}

                          {isOwn && !isLiveChat && (
                            <Tooltip label="メッセージを編集" side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMessageId(msg.id);
                                  setEditingText(msg.content);
                                }}
                                aria-label="編集"
                                className="w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          )}

                          {canDelete && (
                            <Tooltip label="メッセージを削除" side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  if (isOwn) {
                                    dispatch({
                                      type: 'DELETE_MESSAGE',
                                      channelId: targetChannelId,
                                      messageId: msg.id,
                                    });
                                  } else {
                                    dispatch({
                                      type: 'SET_MODAL',
                                      modal: {
                                        type: 'confirm_delete_message',
                                        channelId: targetChannelId,
                                        messageId: msg.id,
                                        authorName: authorDisplay,
                                        preview: msg.content,
                                      },
                                    });
                                  }
                                }}
                                aria-label="削除"
                                className="w-7 h-7 rounded hover:bg-[#F23F42]/20 flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[#F23F42] cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          )}
                        </div>

                        {/* Inline Reaction Picker */}
                        {renderedReactingId === msg.id && (
                          <div
                            data-reaction-picker="true"
                            className={`${
                              reactingExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                            } dc-floating-surface absolute top-5 right-4 p-2 rounded-xl border grid grid-cols-4 gap-1 z-30`}
                          >
                            {QUICK_EMOJIS.map((em) => (
                              <button
                                key={em}
                                type="button"
                                onClick={() => {
                                  dispatch({
                                    type: 'TOGGLE_REACTION',
                                    channelId: targetChannelId,
                                    messageId: msg.id,
                                    emoji: em,
                                  });
                                  setReactingMessageId(null);
                                }}
                                className="w-8 h-8 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-base cursor-pointer"
                              >
                                <ChatEmojiText text={em} inline />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </React.Fragment>
                  );
                }} />
              </div>
            )}
          </div>
          </div>

          {/* Composer Area */}
          <div className="covo-chat-composer px-4 pb-5 pt-1 shrink-0 relative" ref={composerPopoverRef}>
            {state.typingSummaryByRoom[targetChannelId] && (
              <div className="px-2 pb-1 text-[11px] font-medium text-[var(--dc-text-muted)] flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--dc-green)] animate-pulse" />
                <span>{state.typingSummaryByRoom[targetChannelId]}</span>
              </div>
            )}

            {state.appMode === 'demo' && (
              <input
                ref={fileInputRef}
                type="file"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (!file || !targetChannelId) return;
                  const size = file.size >= 1024 * 1024
                    ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
                    : `${Math.max(1, Math.round(file.size / 1024))} KB`;
                  dispatch({
                    type: 'SEND_MESSAGE',
                    channelId: targetChannelId,
                    content: `添付の表示を確認しました（デモ・${size}）`,
                    attachmentName: file.name,
                  });
                }}
              />
            )}

            {replyTarget && (
              <div
                className="flex items-center justify-between px-3 py-1.5 rounded-t-lg text-xs border-x border-t"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <span className="text-[var(--dc-text-secondary)]">
                  <strong className="text-[var(--dc-text-primary)]">
                    @{replyAuthor?.displayName ?? 'ユーザー'}
                  </strong>{' '}
                  に返信中
                </span>
                <button
                  type="button"
                  onClick={() => dispatch({ type: 'SET_REPLY_TO', messageId: null })}
                  aria-label="返信をキャンセル"
                  className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            <AnimatedPresence show={plusMenuOpen} durationMs={130}>
              {(isExiting) => (
                <div
                  className={`${
                    isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                  } dc-floating-surface absolute bottom-[calc(100%+4px)] left-4 w-60 rounded-xl border p-1.5 z-40 space-y-0.5`}
                >
                  {state.appMode === 'demo' && (
                    <button
                      type="button"
                      onClick={() => {
                        fileInputRef.current?.click();
                        setPlusMenuOpen(false);
                      }}
                      className="w-full px-2.5 py-2 rounded-md text-xs font-medium flex items-center gap-2.5 text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      <span>添付の表示を試す（デモ）</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setComposerText((prev) => (prev ? `${prev} \`code\`` : '`code`'));
                      setPlusMenuOpen(false);
                    }}
                    className="w-full px-2.5 py-2 rounded-md text-xs font-medium flex items-center gap-2.5 text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                  >
                    <MessageSquareText className="w-4 h-4" />
                    <span>インラインコードを挿入</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setComposerText((prev) =>
                        prev
                          ? `${prev}\n📊 【アンケート】\n1️⃣ 選択肢A\n2️⃣ 選択肢B`
                          : '📊 【アンケート】\n1️⃣ 選択肢A\n2️⃣ 選択肢B',
                      );
                      setPlusMenuOpen(false);
                    }}
                    className="w-full px-2.5 py-2 rounded-md text-xs font-medium flex items-center gap-2.5 text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                  >
                    <Vote className="w-4 h-4" />
                    <span>アンケートテンプレートを挿入</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setComposerText((prev) => (prev ? `${prev} @` : '@'));
                      setPlusMenuOpen(false);
                    }}
                    className="w-full px-2.5 py-2 rounded-md text-xs font-medium flex items-center gap-2.5 text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white transition-colors cursor-pointer"
                  >
                    <AtSign className="w-4 h-4" />
                    <span>メンション（@）を入力</span>
                  </button>
                </div>
              )}
            </AnimatedPresence>

            <AnimatedPresence show={stampPickerOpen} durationMs={130}>
              {(isExiting) => (
                <div
                  className={`${
                    isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                  } dc-floating-surface absolute bottom-[calc(100%+4px)] right-14 w-64 rounded-xl border p-3 z-40 space-y-2`}
                >
                  <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">
                    クイックスタンプを挿入
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {STICKER_TAGS.map((st) => (
                      <button
                        key={st.label}
                        type="button"
                        onClick={() => {
                          setComposerText((prev) => (prev ? `${prev} ${st.text}` : st.text));
                          setStampPickerOpen(false);
                        }}
                        className="px-2.5 py-2 rounded-lg border text-left text-xs font-medium text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
                        style={{
                          backgroundColor: 'var(--dc-bg-elevated)',
                          borderColor: 'var(--dc-border-subtle)',
                        }}
                      >
                        <ChatEmojiText text={st.text} inline />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </AnimatedPresence>

            <AnimatedPresence show={emojiPickerOpen} durationMs={130}>
              {(isExiting) => (
                <div
                  className={`${
                    isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
                  } dc-floating-surface absolute bottom-[calc(100%+4px)] right-4 w-72 rounded-xl border p-3 z-40 space-y-3`}
                >
                  {EMOJI_GROUPS.map((grp) => (
                    <div key={grp.label}>
                      <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-1.5">
                        {grp.label}
                      </div>
                      <div className="grid grid-cols-8 gap-1">
                        {grp.items.map((em) => (
                          <button
                            key={em}
                            type="button"
                            onClick={() => {
                              if (messageInput.current && insertChatEmoji(messageInput.current, em)) setEmojiPickerOpen(false);
                            }}
                            className="w-7 h-7 rounded hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-base cursor-pointer"
                          >
                            <ChatEmojiText text={em} inline />
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </AnimatedPresence>

            {!canSendMessages ? (
              <div
                className="flex items-center gap-2.5 px-4 py-3 rounded-xl border text-xs text-[var(--dc-text-muted)]"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <Lock className="w-4 h-4 shrink-0" />
                <span>
                  {isLiveChat
                    ? MESSAGE_WRITES_PAUSED
                    : isBlockedDm
                      ? 'ブロック中のユーザーにはメッセージを送信できません。解除はフレンド画面の「ブロック中」タブから行えます。'
                      : 'このチャンネルでメッセージを送信する権限がありません。'}
                </span>
              </div>
            ) : (
              <div
                className={`flex items-center gap-2 px-3 py-2 border ${
                  replyTarget ? 'rounded-b-xl' : 'rounded-xl'
                }`}
                style={{
                  backgroundColor: 'var(--dc-bg-composer)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <Tooltip label="挿入メニュー" side="top">
                  <button
                    type="button"
                    onClick={() => {
                      setPlusMenuOpen((p) => !p);
                      setEmojiPickerOpen(false);
                      setStampPickerOpen(false);
                    }}
                    aria-label="添付やアクションを開く"
                    className="p-1 text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer shrink-0"
                  >
                    <PlusCircle className="w-5 h-5" />
                  </button>
                </Tooltip>

                <EmojiComposer
                  ref={messageInput}
                  setValue={(nextVal) => {
                    setComposerText(nextVal);
                    if (targetChannelId) onTypingActivity?.(Boolean(nextVal.trim()), targetChannelId);
                  }}
                  rows={1}
                  value={composerText}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setComposerText(nextVal);
                    if (targetChannelId) {
                      onTypingActivity?.(Boolean(nextVal.trim()), targetChannelId);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (shouldSendOnEnter(e, state.appSettings.enterToSend)) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  placeholder={
                    isDmMode
                      ? dmUser
                        ? `@${dmUser.displayName} へメッセージを送信`
                        : 'メッセージを送信'
                      : `#${activeChannel?.name ?? '雑談'} へメッセージを送信`
                  }
                  aria-label="メッセージ入力"
                  enterKeyHint={state.appSettings.enterToSend ? 'send' : 'enter'}
                  className="flex-1 bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none resize-none max-h-36 py-1"
                />

                <div className="flex items-center gap-1 shrink-0">
                  <Tooltip label="リアクションタグ" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        setStampPickerOpen((p) => !p);
                        setEmojiPickerOpen(false);
                        setPlusMenuOpen(false);
                      }}
                      aria-label="リアクションタグを挿入"
                      className="p-1.5 text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer hidden sm:flex"
                    >
                      <ImageIcon className="w-5 h-5" />
                    </button>
                  </Tooltip>
                  <Tooltip label="スタンプ" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        setStampPickerOpen((p) => !p);
                        setEmojiPickerOpen(false);
                        setPlusMenuOpen(false);
                      }}
                      aria-label="スタンプを挿入"
                      className="p-1.5 text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer hidden sm:flex"
                    >
                      <Sticker className="w-5 h-5" />
                    </button>
                  </Tooltip>
                  <Tooltip label="絵文字" side="top">
                    <button
                      type="button"
                      onClick={() => {
                        setEmojiPickerOpen((p) => !p);
                        setStampPickerOpen(false);
                        setPlusMenuOpen(false);
                      }}
                      aria-label="絵文字を選択"
                      className="p-1.5 text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                    >
                      <Smile className="w-5 h-5" />
                    </button>
                  </Tooltip>
                  {composerText.trim() && (
                    <button
                      type="button"
                      onClick={handleSend}
                      aria-label="メッセージを送信"
                      className="p-1.5 rounded-md bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
            </>
          )}
        </div>

        {/* Right Member List Sidebar (Server text channels only) */}
        {!isDmMode && (onOpenMobileMenu ? mobileMembersOpen : state.showMemberList || mobileMembersOpen) && (
          <MemberList
            state={state} compactOpen={mobileMembersOpen}
            onSelectUser={onSelectProfilePopout}
            onContextMenuUser={(userId, x, y) =>
              dispatch({
                type: 'SET_CONTEXT_MENU',
                menu: { x, y, kind: 'user', targetId: userId },
              })
            }
          />
        )}
      </div>
    </main>
  );
};
