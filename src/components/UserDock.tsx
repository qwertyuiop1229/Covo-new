import React, { useState, useRef, useEffect } from 'react';
import {
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Settings,
  PhoneOff,
  Video,
  VideoOff,
  Monitor,
  Sparkles,
  Signal,
  Check,
  Smile,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { UserStatus } from '../types/covo';
import { AvatarWithStatus } from './AvatarWithStatus';
import { Tooltip } from './Tooltip';
import { AnimatedPresence } from './AnimatedPresence';
import { getStatusLabelJa } from '../utils/covoLogic';

interface UserDockProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  className?: string;
  mobile?: boolean;
}

const STATUS_OPTIONS: Array<{ value: UserStatus; label: string; desc?: string; color: string }> = [
  { value: 'online', label: 'オンライン', color: 'var(--dc-green)' },
  { value: 'idle', label: '退席中', color: 'var(--dc-yellow)' },
  {
    value: 'dnd',
    label: '取り込み中',
    desc: 'デスクトップ通知を受信しません',
    color: 'var(--dc-red)',
  },
  {
    value: 'offline',
    label: 'オンライン状態を隠す',
    desc: 'オフラインとして表示されます',
    color: 'var(--dc-offline)',
  },
];

export const UserDock: React.FC<UserDockProps> = ({ state, dispatch, className = '', mobile = false }) => {
  const me = state.users[state.currentUserId];
  const [statusPopoverOpen, setStatusPopoverOpen] = useState(false);
  const [customStatusDraft, setCustomStatusDraft] = useState(me?.customStatus ?? '');
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomStatusDraft(me?.customStatus ?? '');
  }, [me?.customStatus]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setStatusPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  if (!me) return null;

  const connectedChannel = state.connectedVoiceChannelId
    ? state.servers
        .flatMap((s) => s.channels.map((c) => ({ server: s, channel: c })))
        .find((x) => x.channel.id === state.connectedVoiceChannelId)
    : undefined;

  const dockWidth = 72 + state.sidebarWidth - 16;

  return (
    <div
      ref={popoverRef}
      className={`dc-theme-surface ${mobile ? 'covo-mobile-userdock relative mx-3 my-2 shrink-0' : 'covo-desktop-userdock absolute bottom-2 left-2'} z-30 rounded-xl border ${className}`}
      style={{
        width: mobile ? undefined : `min(calc(100vw - 16px), ${dockWidth}px)`,
        backgroundColor: 'color-mix(in srgb, var(--dc-bg-dock) 94%, transparent)',
        borderColor: 'var(--dc-border-strong)',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.04)',
      }}
    >
      {/* Status Popover */}
      <AnimatedPresence show={statusPopoverOpen} durationMs={125}>
        {(isExiting) => (
          <div
            className={`${
              isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
            } dc-floating-surface absolute bottom-[calc(100%+8px)] left-0 w-72 max-w-full rounded-xl border p-3 z-50`}
          >
            <div
              className="flex items-center justify-between gap-3 pb-3 mb-2 border-b"
              style={{ borderColor: 'var(--dc-border-subtle)' }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <AvatarWithStatus user={me} size={42} statusSize="md" ringColor="var(--dc-bg-floating)" />
                <div className="min-w-0">
                  <div className="text-sm font-bold text-[var(--dc-text-primary)] truncate">
                    {me.displayName}
                  </div>
                  <div className="text-xs text-[var(--dc-text-muted)] truncate">
                    @{me.username} · {getStatusLabelJa(me.status)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStatusPopoverOpen(false);
                  dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'profile' } });
                }}
                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--dc-bg-elevated)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors shrink-0 cursor-pointer"
              >
                編集
              </button>
            </div>

            {/* Status Options */}
            <div className="space-y-0.5 mb-2.5">
              {STATUS_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    dispatch({ type: 'SET_USER_STATUS', status: opt.value });
                    setStatusPopoverOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg hover:bg-[var(--dc-bg-modifier-hover)] text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: opt.color }}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--dc-text-primary)]">
                        {opt.label}
                      </div>
                      {opt.desc && (
                        <div className="text-[10px] text-[var(--dc-text-muted)] truncate">
                          {opt.desc}
                        </div>
                      )}
                    </div>
                  </div>
                  {me.status === opt.value && (
                    <Check className="w-3.5 h-3.5 text-[var(--dc-brand)] shrink-0" />
                  )}
                </button>
              ))}
            </div>

            {/* Custom Status Quick Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                dispatch({ type: 'SET_CUSTOM_STATUS', text: customStatusDraft.trim() });
                setStatusPopoverOpen(false);
              }}
              className="pt-2 border-t flex items-center gap-1.5"
              style={{ borderColor: 'var(--dc-border-subtle)' }}
            >
              <Smile className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
              <input
                type="text"
                value={customStatusDraft}
                onChange={(e) => setCustomStatusDraft(e.target.value)}
                placeholder="カスタムステータスを設定..."
                className="flex-1 min-w-0 bg-[var(--dc-bg-input)] text-xs text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] px-2 py-1.5 rounded border border-transparent focus:border-[var(--dc-brand)] outline-none"
              />
              <button
                type="submit"
                className="px-2.5 py-1.5 rounded text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white shrink-0 cursor-pointer"
              >
                保存
              </button>
            </form>
          </div>
        )}
      </AnimatedPresence>

      {/* Voice Connected RTC Bar */}
      {connectedChannel && (
        <div
          className="px-2.5 py-2 border-b space-y-2"
          style={{ borderColor: 'var(--dc-border-subtle)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                dispatch({ type: 'SET_VOICE_VIEW_OPEN', open: !state.voiceChannelViewOpen })
              }
              className="min-w-0 text-left group cursor-pointer"
            >
              <div className="flex items-center gap-1.5">
                <Signal className="w-3.5 h-3.5 text-[var(--dc-green)] shrink-0" />
                <span className="text-xs font-bold text-[var(--dc-green)]">音声接続完了</span>
              </div>
              <div className="text-[11px] text-[var(--dc-text-muted)] group-hover:underline truncate">
                {connectedChannel.channel.name} / {connectedChannel.server.name}
              </div>
            </button>

            <Tooltip label="通話を切断" side="top">
              <button
                type="button"
                onClick={() => dispatch({ type: 'DISCONNECT_VOICE' })}
                aria-label="切断"
                className="p-1.5 rounded-md text-[var(--dc-text-secondary)] hover:text-[#F23F42] hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer shrink-0"
              >
                <PhoneOff className="w-4 h-4" />
              </button>
            </Tooltip>
          </div>

          <div className="grid grid-cols-3 gap-1">
            <button
              type="button"
              onClick={() => dispatch({ type: 'TOGGLE_CAMERA' })}
              aria-label="ビデオ"
              className={`h-7 rounded-md flex items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer ${
                state.cameraOn
                  ? 'bg-[#43A25A]/20 text-[var(--dc-green)]'
                  : 'bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)]'
              }`}
            >
              {state.cameraOn ? <Video className="w-3.5 h-3.5" /> : <VideoOff className="w-3.5 h-3.5" />}
              <span>ビデオ</span>
            </button>

            <button
              type="button"
              onClick={() => dispatch({ type: 'TOGGLE_SCREENSHARE' })}
              aria-label="画面共有"
              className={`h-7 rounded-md flex items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer ${
                state.screenShareOn
                  ? 'bg-[#43A25A]/20 text-[var(--dc-green)]'
                  : 'bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)]'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              <span>画面共有</span>
            </button>

            <button
              type="button"
              onClick={() =>
                dispatch({ type: 'SHOW_TOAST', message: 'サウンドボードはUIプレビュー中です' })
              }
              aria-label="サウンドボード"
              className="h-7 rounded-md flex items-center justify-center gap-1 text-[11px] font-medium bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>効果音</span>
            </button>
          </div>
        </div>
      )}

      {/* User Controls Row — symmetrically padded and vertically centered */}
      <div className="h-[52px] px-1.5 flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => setStatusPopoverOpen((prev) => !prev)}
          aria-label="プロフィールとステータスを変更"
          className="flex items-center gap-2.5 min-w-0 flex-1 px-1.5 py-1 rounded-lg hover:bg-[var(--dc-bg-modifier-hover)] transition-colors text-left cursor-pointer"
        >
          <AvatarWithStatus
            user={me}
            size={34}
            statusSize="sm"
            ringColor="var(--dc-bg-dock)"
            speaking={Boolean(connectedChannel && !state.muted)}
          />
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-semibold text-[var(--dc-text-primary)] leading-snug truncate">
              {me.displayName}
            </div>
            <div className="text-[11px] text-[var(--dc-text-muted)] leading-snug truncate">
              {me.customStatus || getStatusLabelJa(me.status)}
            </div>
          </div>
        </button>

        <div className="flex items-center gap-0.5 pr-0.5 shrink-0">
          <Tooltip label={state.muted ? 'ミュート解除' : 'ミュート'} side="top">
            <button
              type="button"
              onClick={() => dispatch({ type: 'TOGGLE_MUTE' })}
              aria-label={state.muted ? 'ミュート解除' : 'ミュート'}
              className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                state.muted
                  ? 'bg-[#F23F42]/15 text-[#F23F42] hover:bg-[#F23F42]/25'
                  : 'text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)]'
              }`}
            >
              {state.muted ? <MicOff className="w-[18px] h-[18px]" /> : <Mic className="w-[18px] h-[18px]" />}
            </button>
          </Tooltip>

          <Tooltip label={state.deafened ? 'スピーカーミュート解除' : 'スピーカーミュート'} side="top">
            <button
              type="button"
              onClick={() => dispatch({ type: 'TOGGLE_DEAFEN' })}
              aria-label={state.deafened ? 'スピーカーミュート解除' : 'スピーカーミュート'}
              className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                state.deafened
                  ? 'bg-[#F23F42]/15 text-[#F23F42] hover:bg-[#F23F42]/25'
                  : 'text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)]'
              }`}
            >
              {state.deafened ? (
                <HeadphoneOff className="w-[18px] h-[18px]" />
              ) : (
                <Headphones className="w-[18px] h-[18px]" />
              )}
            </button>
          </Tooltip>

          <Tooltip label="ユーザー設定" side="top">
            <button
              type="button"
              onClick={() =>
                dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'account' } })
              }
              aria-label="ユーザー設定"
              className="group w-8 h-8 rounded-md flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
            >
              <Settings className="w-[18px] h-[18px] transition-transform duration-300 group-hover:rotate-45" />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
};
