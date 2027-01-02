import React, { useState, useRef, useEffect } from 'react';
import {
  Inbox,
  HelpCircle,
  Hash,
  Users,
  Compass,
  AtSign,
  Volume2,
  Keyboard,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import { InboxPopover } from './InboxPopover';
import { Tooltip } from './Tooltip';
import { AnimatedPresence } from './AnimatedPresence';

import {WindowsDownload,BetaUpdates} from './WindowsDownload';
import {CaptionControls,DesktopBar,desktopHost} from './DesktopBar';

interface TitleBarProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
}

export const TitleBar: React.FC<TitleBarProps> = ({ state, dispatch }) => {
  const desktop=!!desktopHost();
  const [inboxOpen, setInboxOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setInboxOpen(false);
        setHelpOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  React.useLayoutEffect(()=>{
    if(!desktop)return;
    const open=(event:Event)=>{
      if((event as CustomEvent).detail?.uid!==state.currentUserId)return;
      setInboxOpen(true);
      setHelpOpen(false);
    };
    window.addEventListener('covo-open-inbox',open);
    return ()=>window.removeEventListener('covo-open-inbox',open);
  },[desktop,state.currentUserId]);

  const activeServer = state.servers.find((s) => s.id === state.activeServerId);
  const activeChannel = activeServer?.channels.find((c) => c.id === state.activeChannelId);

  let titleText = 'フレンド';
  let titleIcon: React.ReactNode = <Users className="w-3.5 h-3.5 text-[var(--dc-text-muted)]" />;

  if (state.activeNav === 'discover') {
    titleText = '発見';
    titleIcon = <Compass className="w-3.5 h-3.5 text-[var(--dc-text-muted)]" />;
  } else if (state.activeNav === 'dm') {
    if (state.dmSubView === 'friends') {
      titleText = 'フレンド';
      titleIcon = <Users className="w-3.5 h-3.5 text-[var(--dc-text-muted)]" />;
    } else {
      const thread = state.dmThreads.find(
        (t) => t.id === (state.dmSubView as { threadId: string }).threadId,
      );
      const user = thread ? state.users[thread.userId] : undefined;
      titleText = user?.displayName || 'ダイレクトメッセージ';
      titleIcon = titleText.startsWith('@') ? null : <AtSign aria-hidden="true" className="w-3.5 h-3.5 text-[var(--dc-text-muted)]" />;
    }
  } else if (state.activeNav === 'server' && activeServer) {
    if (state.voiceChannelViewOpen && state.connectedVoiceChannelId) {
      const vc = state.servers
        .flatMap((s) => s.channels)
        .find((c) => c.id === state.connectedVoiceChannelId);
      titleText = `${activeServer.name} · ${vc?.name ?? 'ボイス'}`;
      titleIcon = <Volume2 className="w-3.5 h-3.5 text-[var(--dc-green)]" />;
    } else {
      titleText = activeChannel ? `${activeServer.name} · #${activeChannel.name}` : activeServer.name;
      titleIcon = <Hash className="w-3.5 h-3.5 text-[var(--dc-text-muted)]" />;
    }
  }

  const unreadChannelsCount = state.servers.reduce(
    (sum, s) =>
      sum + s.channels.filter((c) => c.unread || (c.mentionCount && c.mentionCount > 0)).length,
    0,
  );
  const pendingInCount = state.friends.filter((f) => f.type === 'pending_in').length;
  const hasInboxDot = !!state.serverInvites?.length || pendingInCount > 0 || (state.appSettings.unreadBadge &&
    (unreadChannelsCount > 0 || state.dmThreads.some((thread) => thread.unreadCount > 0)));

  return (
    <header
      className={desktop?"dc-theme-surface covo-desktop-bar shrink-0 flex items-center select-none relative z-30":"dc-theme-surface h-10 md:h-8 shrink-0 flex items-center justify-between px-2.5 md:px-3 select-none relative z-30"}
      style={{ backgroundColor: 'var(--dc-bg-titlebar)' }}
    >
      {desktop ? <DesktopBar key={state.currentUserId} state={state} dispatch={dispatch} title={titleText} icon={titleIcon}/> : <>
      {/* Left: Covo Brand mark */}
      <div className="flex items-center gap-2 min-w-0 md:w-44 pl-0.5 shrink-0">
        <span className="text-[12px] font-bold tracking-tight text-[var(--dc-text-secondary)] truncate">
          Covo
        </span>
      </div>

      {/* Center: Active Server / Channel Indicator */}
      <div className="flex items-center justify-center gap-1.5 min-w-0 max-w-md px-2">
        {titleIcon}
        <span className="text-xs font-semibold text-[var(--dc-text-secondary)] truncate">
          {titleText}
        </span>
      </div>

      </>}
      {/* Right: PWA Install + Inbox & Help */}
      <div className={desktop?"flex items-center gap-1 shrink-0":"flex items-center justify-end gap-1 md:w-44 shrink-0"} ref={popoverRef}>
        {!desktop && state.currentUserId && state.users[state.currentUserId] && <WindowsDownload uid={state.currentUserId} key={state.currentUserId} onOpen={()=>{setInboxOpen(false);setHelpOpen(false)}}/>}
        <Tooltip label="受信ボックス" side="bottom">
          <button
            type="button"
            onClick={() => {
              setInboxOpen((prev) => !prev);
              setHelpOpen(false);
            }}
            aria-label="受信ボックス"
            aria-expanded={inboxOpen}
            className={`relative p-1.5 rounded-md transition-colors cursor-pointer active:scale-95 ${
              inboxOpen
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            <Inbox className="w-4 h-4" />
            {hasInboxDot && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[#F23F42]" />
            )}
          </button>
        </Tooltip>

        <Tooltip label="ヘルプ" side="bottom">
          <button
            type="button"
            onClick={() => {
              setHelpOpen((prev) => !prev);
              setInboxOpen(false);
            }}
            aria-label="ヘルプとショートカット"
            aria-expanded={helpOpen}
            className={`p-1.5 rounded-md transition-colors cursor-pointer active:scale-95 ${
              helpOpen
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            <HelpCircle className="w-4 h-4" />
          </button>
        </Tooltip>

        <AnimatedPresence show={inboxOpen} durationMs={125}>
          {(isExiting) => (
            <InboxPopover
              state={state}
              dispatch={dispatch}
              isExiting={isExiting}
              onClose={() => setInboxOpen(false)}
            />
          )}
        </AnimatedPresence>

        <AnimatedPresence show={helpOpen} durationMs={125}>
          {(isExiting) => (
            <div
              className={`${
                isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
              } dc-floating-surface absolute top-9 right-3 w-72 rounded-xl p-3.5 z-50 border`}
            >
              <div
                className="flex items-center gap-2 pb-2 mb-2.5 border-b"
                style={{ borderColor: 'var(--dc-border-subtle)' }}
              >
                <Keyboard className="w-4 h-4 text-[var(--dc-brand)]" />
                <span className="text-xs font-bold text-[var(--dc-text-primary)]">
                  キーボードショートカット
                </span>
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--dc-text-secondary)]">クイックスイッチャー</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-[var(--dc-bg-elevated)] border border-[var(--dc-border-strong)] font-mono-tabular text-[11px]">
                    Ctrl + K
                  </kbd>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--dc-text-secondary)]">ユーザー設定を開く</span>
                  <button
                    type="button"
                    onClick={() => {
                      dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'appearance' } });
                      setHelpOpen(false);
                    }}
                    className="text-[var(--dc-text-link)] hover:underline cursor-pointer"
                  >
                    設定を開く
                  </button>
                </div>
                <div className="pt-1 text-[11px] text-[var(--dc-text-muted)] leading-relaxed">
                  チャンネルリストの右端をドラッグするとサイドバー幅を変更でき、ダブルクリックで初期値に戻せます。
                </div>
              </div>
            </div>
          )}
        </AnimatedPresence>
      </div>
      {desktop && <CaptionControls/>}
      {desktop && state.currentUserId &&
        <BetaUpdates key={state.currentUserId} uid={state.currentUserId} host={desktopHost()!}/>}
    </header>
  );
};
