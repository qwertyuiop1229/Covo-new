import {recentDmUsers} from '../utils/recentDm';
import { AvatarEditor } from './AvatarEditor';
import { ChatEmojiText } from './ChatEmojiPicker';
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import {
  X,
  Hash,
  Volume2,
  Megaphone,
  MessageSquare,
  Copy,
  Check,
  Search,
  Pin,
  Bell,
  BellOff,
  User as UserIcon,
  Sparkles,
  Palette,
  Code2,
  ShieldCheck,
  Pencil,
  Reply,
  Trash2,
  UserPlus,
  UserMinus,
  Ban,
  Info,
  MessageCircle,
  CheckCheck,
  Link2,
  AtSign,
  ArrowRight,
  Loader2,
  Settings,
  Shield,
  Calendar,
  MapPin,
  Clock,
  Tag,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { Channel, ChannelType, Server, User } from '../types/covo';
import {
  clampFloatingBox,
  getStatusLabelJa,
  searchQuickSwitcher,
} from '../utils/covoLogic';
import {
  canDeleteMessage,
  canModerateServerMember,
  extractInviteCode,
  isValidHandle,
  getMemberServerRoles,
  hasServerPermission,
} from '../utils/covoModel';
import {
  createInviteInFirestore,
  fetchInvitePreview,
  joinServerViaInvite,
  searchUsersByQuery,
  type InvitePreview,
} from '../services/covoService';
import { ProfileBannerPhoto, ProfilePhoto } from './ProfilePhoto';
import { AvatarWithStatus } from './AvatarWithStatus';
import { LastOnline } from './LastOnline';
import { SafeTextLinks } from './SafeTextLinks';
import { Tooltip } from './Tooltip';
import { useAnimatedValue } from './AnimatedPresence';

export const QuickSwitcherModal: React.FC<{
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ state, dispatch, isExiting = false }) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const results = searchQuickSwitcher(query, state.servers, state.dmThreads, state.users);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const selectResult = (index: number) => {
    const item = results[index];
    if (!item) return;
    if (item.kind === 'dm' && item.threadId) {
      dispatch({ type: 'SELECT_HOME', subView: { threadId: item.threadId } });
    } else if (item.kind === 'channel' && item.serverId && item.channelId) {
      dispatch({
        type: 'SELECT_CHANNEL',
        serverId: item.serverId,
        channelId: item.channelId,
      });
    }
    dispatch({ type: 'SET_MODAL', modal: null });
  };

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-start justify-center pt-24 px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="クイックスイッチャー"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-xl rounded-xl border overflow-hidden p-4 space-y-3`}
      >
        <div
          className="flex items-center gap-2 px-3 py-2.5 rounded-lg border focus-within:border-[var(--dc-brand)]"
          style={{
            backgroundColor: 'var(--dc-bg-input)',
            borderColor: 'var(--dc-border-subtle)',
          }}
        >
          <Search className="w-5 h-5 text-[var(--dc-text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') dispatch({ type: 'SET_MODAL', modal: null });
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(results.length - 1, i + 1));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                selectResult(selectedIndex);
              }
            }}
            autoFocus
            placeholder="どこに移動しますか？（チャンネル・サーバー・DM）"
            className="flex-1 bg-transparent text-base text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
          />
        </div>

        <div className="max-h-72 overflow-y-auto dc-scroll space-y-0.5">
          {results.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--dc-text-muted)]">
              一致するチャンネルやDMが見つかりませんでした
            </div>
          ) : (
            results.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => selectResult(idx)}
                className={`w-full px-3 py-2 rounded-lg flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                  idx === selectedIndex
                    ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                    : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)]'
                }`}
              >
                <span className="text-sm font-medium truncate">{item.label}</span>
                <span className="text-xs text-[var(--dc-text-muted)] truncate shrink-0">
                  {item.sublabel}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export const CreateServerModal: React.FC<{
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onServerJoined?: (serverId: string) => void;
  allowIcon?: boolean;
  isExiting?: boolean;
}> = ({ state, dispatch, onServerJoined, allowIcon = false, isExiting = false }) => {
  const [tab, setTab] = useState<'create' | 'join'>('create');
  const [name, setName] = useState('マイサーバー');
  const [color, setColor] = useState('#354961');
  const [icon, setIcon] = useState('');
  const [inviteInput, setInviteInput] = useState('');
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const COLORS = ['#354961', '#43A25A', '#EB459E', '#F0B232', '#00A8FC', '#E67E22'];

  const handleJoinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setJoinError(null);
    const code = extractInviteCode(inviteInput);
    if (!code) {
      setJoinError('有効な招待コードまたは招待URLを入力してください。');
      return;
    }

    if (state.appMode !== 'firebase') {
      dispatch({ type: 'ADD_SERVER', name: `招待サーバー (${code.slice(0, 6)})`, accentColor: '#43A25A' });
      return;
    }

    setJoining(true);
    let serverId: string;
    try {
      serverId = await joinServerViaInvite(state.currentUserId, code);
    } catch (err) {
      setJoinError(err instanceof Error && err.message === 'INVITE_NOT_FOUND'
        ? '招待リンクが見つからないか無効です。コードをご確認ください。'
        : '参加を確認できませんでした。接続や招待リンクを確認して、もう一度お試しください。');
      return;
    } finally {
      setJoining(false);
    }
    dispatch({ type: 'SET_MODAL', modal: null });
    dispatch({ type: 'SHOW_TOAST', message: 'サーバーに参加しました。' });
    onServerJoined?.(serverId);
  };

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="サーバーを追加・参加"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface max-h-[calc(100dvh-2rem)] overflow-y-auto w-full max-w-md rounded-xl border p-6 space-y-5`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-xl font-bold text-[var(--dc-text-primary)]">
              {tab === 'create' ? 'サーバーをカスタマイズ' : '招待リンクで参加'}
            </h2>
            <p className="text-xs text-[var(--dc-text-muted)] mt-1">
              {tab === 'create'
                ? 'サーバー名とテーマカラーを設定しましょう。後からいつでも変更できます。'
                : '共有された招待コードやURLを入力して既存のサーバーに参加します。'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div
          className="grid grid-cols-2 gap-1 p-1 rounded-lg border"
          style={{
            backgroundColor: 'var(--dc-bg-input)',
            borderColor: 'var(--dc-border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => setTab('create')}
            className={`py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'create'
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            新しく作成
          </button>
          <button
            type="button"
            onClick={() => setTab('join')}
            className={`py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'join'
                ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                : 'text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)]'
            }`}
          >
            招待リンクで参加
          </button>
        </div>

        {tab === 'create' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const submittedName = String(new FormData(e.currentTarget).get('serverName') ?? '').trim();
              if (creating || !submittedName) return;
              if (state.appMode === 'firebase') setCreating(true);
              setCreateError('');
              dispatch({ type: 'ADD_SERVER', name: submittedName, accentColor: color, iconUrl: allowIcon ? icon : undefined, onError: (message) => {
                setCreating(false);
                setCreateError(message);
              } });
            }}
            className="space-y-5"
          >
            {allowIcon && <AvatarEditor kind="server" value={icon} change={setIcon} />}
            <div>
              <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                サーバー名
              </label>
              <input
                type="text"
                name="serverName"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  color: 'var(--dc-text-primary)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-2">
                アイコンカラー
              </label>
              <div className="flex items-center gap-2.5">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setColor(c)}
                    aria-label={`カラー ${c}`}
                    className={`w-8 h-8 rounded-full transition-transform cursor-pointer ${
                      color === c ? 'ring-2 ring-white scale-110' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>

            <p className="text-xs text-[var(--dc-text-secondary)]">1アカウントにつき3件まで作成できます。</p>
            {createError && <p role="alert" className="text-sm text-[var(--dc-red)]">{createError}</p>}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="px-4 py-2 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={creating || !name.trim()}
                className="px-5 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-55 text-white transition-colors cursor-pointer flex items-center gap-1.5"
              >
                {creating && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>新規作成</span>
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleJoinSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
                招待リンクまたは招待コード
              </label>
              <div
                className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              >
                <Link2 className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
                <input
                  type="text"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="例: covo-ab12cd34 または招待URL"
                  className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                />
              </div>
            </div>

            {joinError && (
              <div
                role="alert"
                className="p-2.5 rounded-lg bg-[#F23F42]/15 border border-[#F23F42]/40 text-xs text-[var(--covo-danger-text,#F23F42)]"
              >
                {joinError}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="px-4 py-2 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={joining}
                className="px-5 py-2 rounded-md text-xs font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] disabled:opacity-60 text-white transition-colors cursor-pointer flex items-center gap-1.5"
              >
                {joining && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>サーバーに参加</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export const CreateChannelModal: React.FC<{
  serverId: string;
  categoryId: string | null;
  appMode?: 'demo' | 'firebase';
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ serverId, categoryId, appMode = 'demo', dispatch, isExiting = false }) => {
  const nameFieldId = React.useId();
  const [name, setName] = useState('');
  const [channelType, setChannelType] = useState<ChannelType>('text');
  const [submitting, setSubmitting] = useState(false);

  const ALL_TYPES: Array<{ type: ChannelType; label: string; desc: string; icon: React.ReactNode }> = [
    { type: 'text', label: 'テキスト', desc: 'メッセージや画像、ファイルを送信', icon: <Hash className="w-5 h-5" /> },
    { type: 'voice', label: 'ボイス', desc: '音声・ビデオ・画面共有で会話', icon: <Volume2 className="w-5 h-5" /> },
    { type: 'announcement', label: 'アナウンス', desc: '重要なお知らせをまとめるチャンネル', icon: <Megaphone className="w-5 h-5" /> },
    { type: 'forum', label: 'フォーラム', desc: 'トピックごとのスレッドを作成', icon: <MessageSquare className="w-5 h-5" /> },
  ];
  const TYPES =
    appMode === 'firebase'
      ? ALL_TYPES.filter((t) => t.type === 'text' || t.type === 'announcement')
      : ALL_TYPES;

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="チャンネルを作成"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (submitting || !name.trim()) return;
          if (appMode === 'firebase') setSubmitting(true);
          dispatch({
            type: 'ADD_CHANNEL',
            serverId,
            categoryId,
            name,
            channelType,
          });
        }}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface covo-create-channel w-full max-w-md rounded-xl border p-6 space-y-4`}
      >
        <div className="flex items-start justify-between">
          <h2 className="text-lg font-bold text-[var(--dc-text-primary)]">チャンネルを作成</h2>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <fieldset className="covo-channel-kinds">
          <legend className="block text-xs font-bold text-[var(--dc-text-secondary)]">チャンネルの種類</legend>
          <div className="covo-channel-kind-grid">
            {TYPES.map((t) => (
              <button
                key={t.type}
                type="button"
                onClick={() => setChannelType(t.type)}
                aria-pressed={channelType === t.type}
                className={`w-full p-3 rounded-lg border flex items-center justify-between text-left transition-colors cursor-pointer ${
                  channelType === t.type
                    ? 'border-[var(--dc-brand)] bg-[var(--dc-brand)]/10'
                    : 'border-[var(--dc-border-subtle)] hover:bg-[var(--dc-bg-modifier-hover)]'
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="text-[var(--dc-text-secondary)]">{t.icon}</span>
                  <div>
                    <div className="text-sm font-semibold text-[var(--dc-text-primary)]">
                      {t.label}
                    </div>
                    <div className="text-xs text-[var(--dc-text-muted)]">{t.desc}</div>
                  </div>
                </div>
                <span
                  className={`w-4 h-4 rounded-full border-2 ${
                    channelType === t.type
                      ? 'border-[var(--dc-brand)] bg-[var(--dc-brand)]'
                      : 'border-[var(--dc-text-muted)]'
                  }`}
                />
              </button>
            ))}
          </div>
        </fieldset>

        <div className="covo-channel-form-field">
          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5" htmlFor={nameFieldId}>
            チャンネル名
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            id={nameFieldId}
            placeholder="新しいチャンネル"
            className="covo-field w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
            style={{
              backgroundColor: 'var(--dc-bg-input)',
              color: 'var(--dc-text-primary)',
              borderColor: 'var(--dc-border-strong)',
            }}
          />
        </div>

        <div className="covo-channel-form-actions flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            className="px-4 py-2 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
          >
            キャンセル
          </button>
          <button
            type="submit"
            disabled={!name.trim()}
            className="px-5 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-45 text-white transition-colors cursor-pointer"
          >
            チャンネルを作成
          </button>
        </div>
      </form>
    </div>
  );
};

export const InviteModal: React.FC<{
  state: CovoState;
  server?: Server;
  channelName?: string;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ state, server, channelName, dispatch, isExiting = false }) => {
  const [copied, setCopied] = useState(false);
  const [inviteCode, setInviteCode] = useState(state.appMode === 'firebase' ? '' : 'covo-tokyo26');
  const [loading, setLoading] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const serverName = server?.name ?? 'サーバー';

  async function generateInvite() {
    if (!server || loading) return;
    setLoading(true);
    setInviteError(null);
    try {
      setInviteCode(await createInviteInFirestore(state.currentUserId, server));
    } catch {
      setInviteError('招待リンクを作成できませんでした。権限と接続を確認してください。');
    } finally {
      setLoading(false);
    }
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://covo-talk.pages.dev';
  const inviteUrl = `${origin}/?invite=${inviteCode}`;

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="友達を招待"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-md rounded-xl border p-6 space-y-4`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
              {serverName} へ友達を招待
            </h2>
            {channelName && (
              <div className="text-xs text-[var(--dc-text-muted)] mt-0.5">
                参加チャンネル: #{channelName}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-bold text-[var(--dc-text-secondary)]">
            サーバー招待リンク
          </div>
          <p className="text-xs text-[var(--dc-text-secondary)]">サーバーは作成者を含め30人までです。招待リンクは7日間有効で、1本につき29回まで使えます。</p>
          {!inviteCode && <button type="button" className="covo-primary w-full" disabled={loading || !server}
            onClick={() => void generateInvite()}>{loading ? '作成中…' : '招待リンクを作成'}</button>}
          {inviteError ? (
            <div className="p-3 rounded-lg border border-[#F23F42]/40 bg-[#F23F42]/10 text-xs text-[var(--covo-danger-text,#F23F42)]">
              {inviteError}
            </div>
          ) : inviteCode ? (
            <>
              <div
                className="flex items-center gap-2 p-1.5 rounded-lg border"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              >
                <input
                  type="text"
                  readOnly
                  value={loading ? '招待リンクを作成中...' : inviteUrl}
                  className="flex-1 bg-transparent text-xs font-mono-tabular text-[var(--dc-text-primary)] px-2 outline-none"
                />
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => {
                    navigator.clipboard?.writeText(inviteUrl);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className={`px-3 py-1.5 rounded text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50 ${
                    copied
                      ? 'bg-[var(--dc-green-btn)] text-white'
                      : 'bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white'
                  }`}
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'コピー済み' : 'コピー'}</span>
                </button>
              </div>
              <div className="text-[11px] text-[var(--dc-text-muted)] font-mono-tabular">
                招待コード: <span className="text-[var(--dc-text-primary)]">{inviteCode}</span>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export const UserSearchModal: React.FC<{
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ state, dispatch, isExiting = false }) => {
  const [queryText, setQueryText] = useState('');
  const [remote, setRemote] = useState<{ uid: string; handle: string; users: User[]; failed: boolean }>();
  const uid = state.currentUserId;
  const text = queryText.trim().replace(/^@+/, '').toLowerCase();
  const handle = text;
  const [retry, setRetry] = useState(0);
  const secure = state.dmReadOnViewOnly;
  const online = !secure && state.appMode === 'firebase';
  const lookup = online && !isExiting && isValidHandle(handle);
  const current = lookup && remote?.uid === uid && remote.handle === handle ? remote : undefined;
  const loading = lookup && !current;
  // The public directory is not listable. Only search profiles already in this
  // session for suggestions. Never resolve a new contact from a partial ID.
  const local = !text ? [] : Object.values(state.users).filter((u) => u.id !== uid && (!text
    || u.username.toLowerCase().includes(text) || u.displayName.toLowerCase().includes(text)));
  const suggestions = queryText.trimStart().startsWith('@') ? [] : lookup ? local.filter(user => user.username.toLowerCase() !== handle) : local;
  const relations = new Map(state.friends.map(f=>[f.userId,f.type]));
  const contacts = local.filter(user=>relations.get(user.id)==='friend');
  const exact = secure && text ? Object.values(state.users).find(u=>u.username.toLowerCase()===text) : undefined;
  const exactIndex = exact ? contacts.indexOf(exact) : -1;
  if (exactIndex > 0) contacts.unshift(...contacts.splice(exactIndex,1));
  const recent = !text ? recentDmUsers(uid,state.dmThreads) : [];
  const initial = recent.flatMap(id=>{
    const user=state.users[id];
    return user && id!==uid && (!secure || relations.get(id)==='friend') ? [user] : [];
  });
  const results = !text ? initial : secure ? contacts : current?.failed ? []
    : current?.users.length ? current.users : online ? suggestions.slice(0, 15) : local;
  const relation = exact && relations.get(exact.id);
  const canRequest = secure && isValidHandle(text) && !relation && exact?.id!==uid && (!contacts.length || queryText.trimStart().startsWith('@'));

  useEffect(() => {
    setRemote(undefined);
    if (!lookup) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void searchUsersByQuery(handle, uid).then((users) => {
        if (active) setRemote({ uid, handle, users, failed: false });
      }).catch(() => {
        if (active) setRemote({ uid, handle, users: [], failed: true });
      });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [lookup, handle, uid, retry]);

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-start justify-center pt-20 px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="ユーザーを検索してDMを開始"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-md rounded-xl border p-5 space-y-4`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
              新しいダイレクトメッセージ
            </h2>
            <p className="text-xs text-[var(--dc-text-muted)] mt-0.5">
              {secure ? 'フレンドの表示名・ユーザーIDで検索できます。新しい相手にはIDを入力してフレンド申請できます。' : '候補にいない相手は、ユーザーID（@handle）を最後まで入力してください。'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div
          className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
          style={{
            backgroundColor: 'var(--dc-bg-input)',
            borderColor: 'var(--dc-border-strong)',
          }}
        >
          <AtSign className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
          <input
            type="text"
            autoFocus
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="ユーザーIDを入力（例: yuki_ux）"
            className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
          />
        </div>

        <div className="max-h-72 overflow-y-auto dc-scroll space-y-1">
          {!text && results.length>0 && <p className="px-3 pb-1 text-xs text-[var(--dc-text-muted)]">最近のダイレクトメッセージ</p>}
          {canRequest && <button type="button" className="covo-secondary w-full" onClick={()=>{
            dispatch({type:'ADD_FRIEND_REQUEST',username:text});
            dispatch({type:'SET_MODAL',modal:null});
          }}>@{text} にフレンド申請</button>}
          {current?.failed && <p role="alert" className="py-2 text-xs">ユーザーIDを確認できませんでした。<button type="button" className="covo-secondary min-h-11" onClick={() => setRetry((n) => n + 1)}>再試行</button></p>}
          {loading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--dc-text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>ユーザーを検索中...</span>
            </div>
          ) : results.length === 0 ? current?.failed || canRequest ? null : (
            <div className="py-8 text-center text-xs text-[var(--dc-text-muted)]">
              {!text ? '最近のDMはありません' : relation==='pending_out' ? 'フレンド申請済みです' : relation==='pending_in' ? 'フレンド欄で申請を確認してください' : (online || secure) && !lookup ? '相手のユーザーIDを最後まで入力してください' : '該当するユーザーが見つかりません'}
            </div>
          ) : (
            results.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => {
                  if (!secure) dispatch({ type: 'UPSERT_USERS', users: { [u.id]: u } });
                  dispatch({ type: 'OPEN_DM_WITH_USER', userId: u.id });
                  dispatch({ type: 'SET_MODAL', modal: null });
                }}
                className="w-full px-3 py-2 rounded-lg flex items-center justify-between gap-3 text-left hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <AvatarWithStatus user={u} size={34} statusSize="sm" ringColor="var(--dc-bg-floating)" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--dc-text-primary)] truncate">
                      {u.displayName}
                    </div>
                    <div className="text-xs text-[var(--dc-text-muted)] truncate">
                      @{u.username}
                    </div>
                  </div>
                </div>
                <ArrowRight className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

export const InvitePreviewModal: React.FC<{
  code: string;
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onServerJoined?: (serverId: string) => void;
  isExiting?: boolean;
}> = ({ code, state, dispatch, onServerJoined, isExiting = false }) => {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetchInvitePreview(code)
      .then((res) => {
        if (!active) return;
        setPreview(res);
        if (!res) setErrorMsg('招待リンクが無効または期限切れです。');
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setErrorMsg('招待情報の取得に失敗しました。');
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [code]);

  const handleAccept = async () => {
    setJoining(true);
    let serverId: string;
    try {
      serverId = await joinServerViaInvite(state.currentUserId, code);
    } catch {
      setErrorMsg('参加を確認できませんでした。接続や招待リンクを確認して、もう一度お試しください。');
      return;
    } finally {
      setJoining(false);
    }
    dispatch({ type: 'SET_MODAL', modal: null });
    dispatch({ type: 'SHOW_TOAST', message: 'サーバーに参加しました。' });
    onServerJoined?.(serverId);
  };

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="サーバー招待"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-sm rounded-2xl border p-6 space-y-5 text-center`}
      >
        {loading ? (
          <div className="py-8 flex flex-col items-center gap-2 text-xs text-[var(--dc-text-muted)]">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--dc-brand)]" />
            <span>招待を読み込んでいます...</span>
          </div>
        ) : preview ? (
          <>
            <div
              className="w-16 h-16 rounded-2xl mx-auto flex items-center justify-center text-xl font-bold text-white"
              style={{ backgroundColor: preview.serverAccentColor }}
            >
              {preview.serverShortName}
            </div>
            <div>
              <div className="text-[11px] font-bold text-[var(--dc-text-muted)]">
                サーバーへの招待が届いています
              </div>
              <h2 className="text-xl font-bold text-[var(--dc-text-primary)] mt-1">
                {preview.serverName}
              </h2>
            </div>
            {errorMsg && (
              <div className="text-xs text-[var(--covo-danger-text,#F23F42)]">{errorMsg}</div>
            )}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={joining}
                onClick={handleAccept}
                className="w-full py-2.5 rounded-lg text-sm font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] text-white transition-colors cursor-pointer"
              >
                {joining ? '参加中...' : '招待を受ける'}
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="w-full py-2 text-xs font-medium text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
              >
                今はしない
              </button>
            </div>
          </>
        ) : (
          <div className="space-y-4">
            <p className="text-xs text-[var(--covo-danger-text,#F23F42)]">{errorMsg ?? '招待が見つかりません'}</p>
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
              className="w-full py-2 rounded-lg text-xs font-semibold bg-[var(--dc-bg-elevated)] text-[var(--dc-text-primary)] cursor-pointer"
            >
              閉じる
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const EditChannelModal: React.FC<{
  server: Server;
  channel: Channel;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ server, channel, dispatch, isExiting = false }) => {
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const canDeleteChannel = Boolean(channel && server && (channel.parentId || server.channels.some((item) => item.id !== channel.id && !item.parentId)));

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="チャンネルを編集"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          dispatch({
            type: 'UPDATE_CHANNEL',
            serverId: server.id,
            channelId: channel.id,
            name: name.trim(),
            topic: topic.trim(),
          });
        }}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-md rounded-xl border p-6 space-y-5`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-lg font-bold text-[var(--dc-text-primary)]">チャンネルを編集</h2>
            <p className="text-xs text-[var(--dc-text-muted)] mt-0.5">#{channel.name}</p>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div>
          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
            チャンネル名
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={50}
            required
            className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
            style={{
              backgroundColor: 'var(--dc-bg-input)',
              color: 'var(--dc-text-primary)',
              borderColor: 'var(--dc-border-strong)',
            }}
          />
        </div>

        {channel.type !== 'voice' && (
          <div>
            <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
              チャンネルトピック
            </label>
            <textarea
              rows={3}
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              maxLength={200}
              placeholder="このチャンネルの目的やルールを入力..."
              className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)] resize-none"
              style={{
                backgroundColor: 'var(--dc-bg-input)',
                color: 'var(--dc-text-primary)',
                borderColor: 'var(--dc-border-strong)',
              }}
            />
          </div>
        )}

        <div
          className="pt-3 border-t space-y-2"
          style={{ borderColor: 'var(--dc-border-subtle)' }}
        >
          {!confirmDelete ? (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={!canDeleteChannel}
                onClick={() => setConfirmDelete(true)}
                className="px-3 py-1.5 rounded-md text-xs font-semibold text-[var(--covo-danger-text,#F23F42)] hover:bg-[#F23F42]/15 disabled:opacity-45 transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>チャンネルを削除</span>
              </button>
              {!canDeleteChannel && (
                <span className="text-[11px] text-[var(--dc-text-muted)]">
                  最低1つのチャンネルが必要です
                </span>
              )}
            </div>
          ) : (
            <div className="p-3 rounded-lg border border-[#F23F42]/40 bg-[#F23F42]/10 flex items-center justify-between gap-2">
              <span className="text-xs text-[var(--covo-danger-text,#F23F42)] font-semibold">
                {server.channels.some((item) => item.parentId === channel.id) ? 'このチャンネルと配下のスレッドを削除しますか？' : '本当に削除しますか？'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2.5 py-1 rounded text-xs text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
                >
                  戻る
                </button>
                <button
                  type="button"
                  onClick={() =>
                    dispatch({
                      type: 'DELETE_CHANNEL',
                      serverId: server.id,
                      channelId: channel.id,
                    })
                  }
                  className="px-3 py-1 rounded bg-[#F23F42] hover:bg-[#D93639] text-white text-xs font-semibold cursor-pointer"
                >
                  削除確定
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            className="px-4 py-2 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
          >
            キャンセル
          </button>
          <button
            type="submit"
            disabled={!name.trim()}
            className="px-5 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-45 text-white transition-colors cursor-pointer"
          >
            変更を保存
          </button>
        </div>
      </form>
    </div>
  );
};

export const ServerNicknameModal: React.FC<{
  server: Server;
  currentNickname: string;
  fallbackDisplayName: string;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ server, currentNickname, fallbackDisplayName, dispatch, isExiting = false }) => {
  const [nickname, setNickname] = useState(currentNickname);

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="サーバーニックネームを変更"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          dispatch({
            type: 'SET_SERVER_NICKNAME',
            serverId: server.id,
            nickname,
          });
        }}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-sm rounded-xl border p-6 space-y-4`}
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
              サーバーニックネームを変更
            </h2>
            <p className="text-xs text-[var(--dc-text-muted)] mt-0.5">{server.name}</p>
          </div>
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
            aria-label="閉じる"
            className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div>
          <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1.5">
            ニックネーム（空欄で元の表示名に戻ります）
          </label>
          <div
            className="flex items-center gap-2 px-3 py-2 rounded-lg border focus-within:border-[var(--dc-brand)]"
            style={{
              backgroundColor: 'var(--dc-bg-input)',
              borderColor: 'var(--dc-border-strong)',
            }}
          >
            <Tag className="w-4 h-4 text-[var(--dc-text-muted)] shrink-0" />
            <input
              type="text"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              maxLength={32}
              autoFocus
              placeholder={fallbackDisplayName}
              className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() =>
              dispatch({ type: 'SET_SERVER_NICKNAME', serverId: server.id, nickname: '' })
            }
            className="text-xs font-medium text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
          >
            リセット
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
              className="px-3 py-1.5 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
            >
              キャンセル
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white cursor-pointer"
            >
              保存
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

export const ServerEventsModal: React.FC<{
  server: Server;
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  isExiting?: boolean;
}> = ({ server, state, dispatch, isExiting = false }) => {
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState(
    server.channels[0]?.name ? `#${server.channels[0].name}` : '雑談',
  );
  const [description, setDescription] = useState('');
  const [startAt, setStartAt] = useState(() => {
    const d = new Date(Date.now() + 3600 * 1000);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  });

  const canCreateEvents =
    hasServerPermission(server, state.currentUserId, 'manageServer') ||
    hasServerPermission(server, state.currentUserId, 'manageChannels');
  const canManageServer = hasServerPermission(server, state.currentUserId, 'manageServer');
  const events = server.events ?? [];
  const loadingEvents = state.appMode === 'firebase' && server.events === undefined;
  const eventsUnavailable = server.events === null;

  return (
    <div
      className={`${
        isExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
      } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
      onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="サーバーイベント"
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
        } dc-floating-surface w-full max-w-lg rounded-xl border p-6 space-y-4 max-h-[85vh] flex flex-col`}
      >
        <div className="flex items-start justify-between shrink-0">
          <div>
            <h2 className="text-lg font-bold text-[var(--dc-text-primary)] flex items-center gap-2">
              <Calendar className="w-5 h-5 text-[var(--dc-brand)]" />
              <span>{server.name} のイベント</span>
            </h2>
            <p className="min-h-4 text-xs text-[var(--dc-text-muted)] mt-0.5 tabular-nums">
              {!loadingEvents && !eventsUnavailable && `${events.length} 件の予定`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {canCreateEvents && (
              <button
                type="button"
                onClick={() => setCreating((v) => !v)}
                className="px-3 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white cursor-pointer"
              >
                {creating ? '一覧に戻る' : 'イベントを作成'}
              </button>
            )}
            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
              aria-label="閉じる"
              className="text-[var(--dc-text-muted)] hover:text-[var(--dc-text-primary)] cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {creating ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!title.trim()) return;
              const isoStart = startAt ? new Date(startAt).toISOString() : new Date().toISOString();
              dispatch({
                type: 'ADD_SERVER_EVENT',
                serverId: server.id,
                title: title.trim(),
                description: description.trim(),
                location: location.trim(),
                startAt: isoStart,
              });
              setTitle('');
              setDescription('');
              setCreating(false);
            }}
            className="space-y-3 overflow-y-auto dc-scroll pr-1"
          >
            <div>
              <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1">
                イベント名
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={80}
                placeholder="例: 週末デザインレビュー会"
                className="w-full px-3 py-2 rounded-lg text-sm border outline-none focus:border-[var(--dc-brand)]"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  color: 'var(--dc-text-primary)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1">
                  開始日時
                </label>
                <input
                  type="datetime-local"
                  value={startAt}
                  onChange={(e) => setStartAt(e.target.value)}
                  required
                  className="w-full px-3 py-2 rounded-lg text-xs border outline-none focus:border-[var(--dc-brand)]"
                  style={{
                    backgroundColor: 'var(--dc-bg-input)',
                    color: 'var(--dc-text-primary)',
                    borderColor: 'var(--dc-border-strong)',
                  }}
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1">
                  開催場所・チャンネル
                </label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  maxLength={80}
                  placeholder="#雑談 / ボイス"
                  className="w-full px-3 py-2 rounded-lg text-xs border outline-none focus:border-[var(--dc-brand)]"
                  style={{
                    backgroundColor: 'var(--dc-bg-input)',
                    color: 'var(--dc-text-primary)',
                    borderColor: 'var(--dc-border-strong)',
                  }}
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-[var(--dc-text-secondary)] mb-1">
                詳細説明
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={400}
                placeholder="イベントの概要や持ち物などを記載..."
                className="w-full px-3 py-2 rounded-lg text-xs border outline-none focus:border-[var(--dc-brand)] resize-none"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  color: 'var(--dc-text-primary)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="px-3 py-1.5 text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="submit"
                disabled={!title.trim()}
                className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] disabled:opacity-45 text-white cursor-pointer"
              >
                イベントを公開
              </button>
            </div>
          </form>
        ) : (
          <div className="flex-1 overflow-y-auto dc-scroll space-y-2.5 pr-1">
            {loadingEvents || eventsUnavailable ? (
              <p role="status" className="py-10 text-center text-sm text-[var(--dc-text-muted)]">
                {loadingEvents ? '予定を読み込み中…' : '予定を読み込めませんでした。'}
              </p>
            ) : events.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <Calendar className="w-10 h-10 mx-auto text-[var(--dc-text-muted)] opacity-50" />
                <div className="text-sm font-semibold text-[var(--dc-text-primary)]">
                  予定されているイベントはありません
                </div>
                <p className="text-xs text-[var(--dc-text-muted)]">
                  {canCreateEvents
                    ? '右上の「イベントを作成」から新しい予定を追加できます。'
                    : '管理者がイベントを作成するとここに表示されます。'}
                </p>
              </div>
            ) : (
              events.map((ev) => {
                const joined = ev.rsvpIds.includes(state.currentUserId);
                const canDeleteEv = ev.createdBy === state.currentUserId || canManageServer;
                const formattedDate = (() => {
                  const d = new Date(ev.startAt);
                  if (Number.isNaN(d.getTime())) return ev.startAt;
                  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                })();
                return (
                  <div
                    key={ev.id}
                    className="p-3.5 rounded-xl border space-y-2"
                    style={{
                      backgroundColor: 'var(--dc-bg-elevated)',
                      borderColor: 'var(--dc-border-subtle)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-[11px] font-semibold text-[var(--dc-brand)]">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{formattedDate}</span>
                        </div>
                        <div className="text-sm font-bold text-[var(--dc-text-primary)] mt-0.5 break-words">
                          {ev.title}
                        </div>
                      </div>
                      {canDeleteEv && (
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: 'DELETE_SERVER_EVENT',
                              serverId: server.id,
                              eventId: ev.id,
                            })
                          }
                          aria-label="イベントを削除"
                          className="p-1.5 rounded text-[var(--dc-text-muted)] hover:text-[var(--covo-danger-text,#F23F42)] cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {ev.description && (
                      <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed break-words">
                        {ev.description}
                      </p>
                    )}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-[11px] text-[var(--dc-text-muted)] flex items-center gap-1 truncate">
                        <MapPin className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{ev.location || 'オンライン'}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: 'TOGGLE_EVENT_RSVP',
                            serverId: server.id,
                            eventId: ev.id,
                          })
                        }
                        className={`px-3 py-1 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 tabular-nums ${
                          joined
                            ? 'bg-[#43A25A]/20 text-[var(--dc-green)] border border-[#43A25A]/40'
                            : 'bg-[var(--dc-bg-sidebar)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)]'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{joined ? '参加予定' : '興味あり'} ({ev.rsvpIds.length})</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export const BadgePill: React.FC<{
  badge: 'early' | 'creator' | 'dev' | 'contributor';
}> = ({ badge }) => {
  const cfg =
    badge === 'early'
      ? { label: '初期メンバー', icon: <Sparkles className="w-3.5 h-3.5 text-[var(--covo-warning-text,#F0B232)]" /> }
      : badge === 'creator'
        ? { label: 'クリエイター', icon: <Palette className="w-3.5 h-3.5 text-[#EB459E]" /> }
        : badge === 'dev'
          ? { label: '開発者', icon: <Code2 className="w-3.5 h-3.5 text-[#43A25A]" /> }
          : { label: 'コントリビューター', icon: <ShieldCheck className="w-3.5 h-3.5 text-[#00A8FC]" /> };

  return (
    <Tooltip label={cfg.label} side="top">
      <span
        className="w-6 h-6 rounded-md flex items-center justify-center border cursor-default"
        style={{
          backgroundColor: 'var(--dc-bg-elevated)',
          borderColor: 'var(--dc-border-subtle)',
        }}
      >
        {cfg.icon}
      </span>
    </Tooltip>
  );
};

export const UserProfilePopout: React.FC<{
  userId: string;
  rect: DOMRect;
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onClose: () => void;
  isExiting?: boolean;
  ProfileMenu?: React.ComponentType<{user: User; state: CovoState; dispatch: React.Dispatch<CovoAction>; onClose?: () => void}>;
}> = ({ userId, rect, state, dispatch, onClose, isExiting = false, ProfileMenu }) => {
  const user = state.users[userId];
  const lastOnlineAt = user?.status === 'offline' ? user.lastOnlineAt : undefined;
  const [quickDm, setQuickDm] = useState('');
  const popoutRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => {
    const preferredX =
      rect.left > 348 ? rect.left - 328 : rect.right + 12;
    return clampFloatingBox(
      preferredX,
      rect.top,
      316,
      430,
      typeof window !== 'undefined' ? window.innerWidth : 1280,
      typeof window !== 'undefined' ? window.innerHeight : 800,
      12,
    );
  });

  useLayoutEffect(() => {
    const el = popoutRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const preferredX =
      rect.left > box.width + 24 ? rect.left - box.width - 12 : rect.right + 12;
    const clamped = clampFloatingBox(
      preferredX,
      rect.top,
      box.width,
      box.height,
      window.innerWidth,
      window.innerHeight,
      12,
    );
    setPos(clamped);
  }, [rect, userId]);

  if (!user) return null;

  const themeColors = user.profileThemeColors;
  const activeServer =
    state.activeNav === 'server'
      ? state.servers.find((s) => s.id === state.activeServerId)
      : undefined;
  const displayName =
    activeServer ? user.serverNicknames?.[activeServer.id] || user.displayName : user.displayName;
  const serverRoles = getMemberServerRoles(activeServer, user.id);
  const roleColor = serverRoles[0]?.color;
  const dmButton = user.id !== state.currentUserId && state.friends.some(friend => friend.userId === user.id && friend.type === 'friend') && (
        <button type="button" aria-label="ダイレクトメッセージを開く" title="ダイレクトメッセージを開く"
          className={ProfileMenu ? "covo-icon" : "absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center cursor-pointer"}
          onClick={() => { onClose(); dispatch({type:'OPEN_DM_WITH_USER',userId:user.id}); }}>
          <MessageCircle size={ProfileMenu ? 18 : 16} />
        </button>
      );

  return (
    <div className="fixed inset-0 z-40" onPointerDown={onClose}>
      <div
        ref={popoutRef}
        role="dialog"
        aria-label={displayName + 'のプロフィール'}
        onPointerDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
        } covo-profile-popout fixed w-[316px] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-24px)] rounded-2xl overflow-auto`}
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          background: themeColors
            ? `linear-gradient(160deg, color-mix(in srgb, ${themeColors[0]} var(--covo-profile-tint,100%), var(--dc-bg-floating)), color-mix(in srgb, ${themeColors[1]} var(--covo-profile-tint,100%), var(--dc-bg-floating)))`
            : 'var(--dc-border-strong)',
          boxShadow: 'var(--dc-shadow-floating)',
        }}
      >
        {ProfileMenu && <div className="covo-popout-profile-tools">
          {dmButton}
          <ProfileMenu user={user} state={state} dispatch={dispatch} onClose={onClose} />
        </div>}
        <div
          className="rounded-[13px] overflow-hidden"
          style={{ backgroundColor: 'var(--dc-bg-floating)' }}
        >
          {/* Banner */}
          <div className="h-[84px] relative covo-profile-banner" style={{ backgroundColor: user.bannerColor }}>
            <ProfileBannerPhoto source={user.bannerUrl} name={displayName} />
            {!ProfileMenu && dmButton}
            {user.id === state.currentUserId && (
              <Tooltip label="プロフィールを編集" side="left">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'profile' } });
                  }}
                  aria-label="プロフィールを編集"
                  style={ProfileMenu ? {right:48} : undefined}
                  className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/45 hover:bg-black/65 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            )}
          </div>

          <div className="px-4 pb-4">
            <div className="flex items-end justify-between -mt-9 mb-2.5">
              <ProfilePhoto source={user.avatarUrl} label={displayName + 'のアイコン'}>
                <AvatarWithStatus user={user} size={72} statusSize="lg" ringColor="var(--dc-bg-floating)" />
              </ProfilePhoto>

              {user.badges && user.badges.length > 0 && (
                <div className="flex items-center gap-1 pt-2">
                  {user.badges.map((b) => (
                    <BadgePill key={b} badge={b} />
                  ))}
                </div>
              )}
            </div>

            {user.customStatus && (
              <div
                className="mb-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs text-[var(--dc-text-secondary)] max-w-full"
                style={{
                  backgroundColor: 'var(--dc-bg-elevated)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                <span className="w-2 h-2 rounded-full bg-[var(--dc-brand)] shrink-0" />
                <span className="truncate">{user.customStatus}</span>
              </div>
            )}

            <div className="mb-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-base font-bold text-[var(--dc-text-primary)]" style={{ color: roleColor && state.theme === 'light'
                  ? `color-mix(in srgb, ${roleColor} var(--covo-role-ink), var(--dc-text-primary))` : roleColor }}>
                  {displayName}
                </span>
                {user.pronouns && (
                  <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--dc-bg-elevated)] text-[var(--dc-text-muted)]">
                    {user.pronouns}
                  </span>
                )}
              </div>
              <div className="flex items-baseline gap-1.5 text-xs text-[var(--dc-text-muted)]">
                <span className="min-w-0 truncate" title={`@${user.username}`}>@{user.username}</span>
                <span aria-hidden="true">·</span>
                {lastOnlineAt ? (
                  <LastOnline seconds={lastOnlineAt} inline />
                ) : (
                  <span className="shrink-0">{getStatusLabelJa(user.status)}</span>
                )}
              </div>
            </div>

            <div
              className="p-3 rounded-xl space-y-2.5 border text-xs"
              style={{
                backgroundColor: 'var(--dc-bg-elevated)',
                borderColor: 'var(--dc-border-subtle)',
              }}
            >
              <div>
                <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-0.5">
                  自己紹介
                </div>
                <p className="text-[var(--dc-text-secondary)] leading-relaxed"><SafeTextLinks text={user.bio ?? ''}/></p>
              </div>
              {user.activity && (
                <div>
                  <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-0.5">
                    アクティビティ
                  </div>
                  <div className="font-semibold text-[var(--dc-text-primary)]">
                    {user.activity.name}
                  </div>
                  {user.activity.detail && (
                    <div className="text-[11px] text-[var(--dc-text-secondary)]">
                      {user.activity.detail}
                    </div>
                  )}
                </div>
              )}
              <div>
                <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-0.5">
                  Covo参加日
                </div>
                <div className="text-[var(--dc-text-secondary)]">{user.joinedAt}</div>
              </div>
              {(() => {
                if (serverRoles.length > 0) {
                  return (
                    <div>
                      <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-1">
                        ロール
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {serverRoles.map((r) => (
                          <span
                            key={r.id}
                            className="covo-role-chip"
                          >
                            <span
                              className="covo-role-dot"
                              style={{ backgroundColor: r.color }}
                            />
                            <span>{r.name}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                }
                if (!activeServer && user.roles && user.roles.length > 0) {
                  return (
                    <div>
                      <div className="text-[11px] font-bold text-[var(--dc-text-muted)] mb-1">
                        ロール
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {user.roles.map((r) => (
                          <span
                            key={r}
                            className="px-2 py-0.5 rounded text-[11px] font-medium border flex items-center gap-1"
                            style={{
                              backgroundColor: 'var(--dc-bg-sidebar)',
                              borderColor: 'var(--dc-border-subtle)',
                              color: 'var(--dc-text-secondary)',
                            }}
                          >
                            <span className="w-2 h-2 rounded-full bg-[var(--dc-brand)]" />
                            <span>{r}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                }
                return null;
              })()}
            </div>

            {user.id !== state.currentUserId && (() => {
              const rel = state.friends.find((f) => f.userId === user.id);
              const isBlockedUser = rel?.type === 'blocked';
              return (
                <div className="mt-3 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!rel && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({ type: 'ADD_FRIEND_REQUEST', username: user.username })
                        }
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[#293e60] hover:bg-[#344e78] text-white flex items-center gap-1 cursor-pointer"
                      >
                        <UserPlus className="w-3 h-3" />
                        <span>フレンド申請</span>
                      </button>
                    )}
                    {rel?.type === 'pending_in' && (
                      <button
                        type="button"
                        onClick={() => dispatch({ type: 'ACCEPT_FRIEND', userId: user.id })}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--dc-green-btn)] hover:bg-[var(--dc-green-btn-hover)] text-white flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3" />
                        <span>申請を承認</span>
                      </button>
                    )}
                    {rel?.type === 'pending_out' && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })
                        }
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--dc-bg-elevated)] hover:text-[var(--covo-danger-text,#F23F42)] text-[var(--dc-text-secondary)] cursor-pointer"
                      >
                        申請中（取消）
                      </button>
                    )}
                    {rel?.type === 'friend' && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })
                        }
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--dc-bg-elevated)] hover:text-[var(--covo-danger-text,#F23F42)] text-[var(--dc-text-secondary)] flex items-center gap-1 cursor-pointer"
                      >
                        <UserMinus className="w-3 h-3" />
                        <span>フレンド解除</span>
                      </button>
                    )}
                    {isBlockedUser ? (
                      <button
                        type="button"
                        onClick={() => dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold border border-[var(--dc-border-strong)] text-[var(--dc-text-primary)] hover:bg-[var(--dc-bg-modifier-hover)] cursor-pointer"
                      >
                        ブロック解除
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => dispatch({ type: 'BLOCK_USER', userId: user.id })}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold text-[var(--covo-danger-text,#F23F42)] hover:bg-[#F23F42]/15 flex items-center gap-1 cursor-pointer"
                      >
                        <Ban className="w-3 h-3" />
                        <span>ブロック</span>
                      </button>
                    )}
                  </div>

                  {!isBlockedUser && state.appMode === 'demo' && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const text = quickDm.trim();
                        if (!text) return;
                        dispatch({ type: 'OPEN_DM_WITH_USER', userId: user.id });
                        dispatch({
                          type: 'SEND_MESSAGE',
                          channelId: `dm_${user.id}`,
                          content: text,
                        });
                        setQuickDm('');
                        onClose();
                      }}
                    >
                      <input
                        type="text"
                        value={quickDm}
                        onChange={(e) => setQuickDm(e.target.value)}
                        placeholder={`@${user.displayName} へメッセージ`}
                        className="w-full px-3 py-2 rounded-lg text-xs border outline-none focus:border-[var(--dc-brand)]"
                        style={{
                          backgroundColor: 'var(--dc-bg-input)',
                          color: 'var(--dc-text-primary)',
                          borderColor: 'var(--dc-border-strong)',
                        }}
                      />
                    </form>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
};

const QUICK_REACTION_STRIP = ['👍', '❤️', '😂', '🔥', '👀'];

export const ContextMenu: React.FC<{
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
}> = ({ state, dispatch }) => {
  const { rendered: menu, isExiting } = useAnimatedValue(state.contextMenu, 125);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = menuRef.current?.getBoundingClientRect();
    const w = rect?.width ?? 232;
    const h = rect?.height ?? 220;
    setPos(clampFloatingBox(menu.x, menu.y, w, h, vw, vh, 10));
  }, [menu]);

  useEffect(() => {
    if (!state.contextMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.contextMenu, dispatch]);

  if (!menu) return null;

  const targetServer =
    menu.kind === 'server'
      ? state.servers.find((s) => s.id === menu.targetId)
      : undefined;
  const targetChannel =
    menu.kind === 'channel'
      ? state.servers.flatMap((s) => s.channels).find((c) => c.id === menu.targetId)
      : undefined;
  const targetMessage =
    menu.kind === 'message' && menu.extraId
      ? (state.messages[menu.extraId] ?? []).find((m) => m.id === menu.targetId)
      : undefined;
  const targetDmThread =
    menu.kind === 'dm'
      ? state.dmThreads.find((t) => t.id === menu.targetId)
      : undefined;
  const targetUser =
    menu.kind === 'user'
      ? state.users[menu.targetId]
      : targetDmThread
        ? state.users[targetDmThread.userId]
        : undefined;

  const activeServer =
    state.activeNav === 'server'
      ? state.servers.find((s) => s.id === state.activeServerId)
      : undefined;
  const channelServer = targetChannel
    ? state.servers.find((s) => s.id === targetChannel.serverId)
    : undefined;
  const isDmMode = state.activeNav === 'dm';

  const isServerMuted = targetServer ? state.mutedServerIds.includes(targetServer.id) : false;
  const isChannelMuted = targetChannel ? state.mutedChannelIds.includes(targetChannel.id) : false;
  const userRelation = targetUser
    ? state.friends.find((f) => f.userId === targetUser.id)
    : undefined;
  const isFriend = userRelation?.type === 'friend';
  const isBlocked = userRelation?.type === 'blocked';
  const isSelf = targetUser?.id === state.currentUserId;
  const canInviteTargetServer = hasServerPermission(targetServer, state.currentUserId, 'createInvites');
  const canInviteChannelServer = hasServerPermission(channelServer, state.currentUserId, 'createInvites');
  const canManageTargetChannel = hasServerPermission(channelServer, state.currentUserId, 'manageChannels');
  const canPinMessage = isDmMode || hasServerPermission(activeServer, state.currentUserId, 'manageMessages');
  const canDeleteTargetMessage = targetMessage
    ? canDeleteMessage(activeServer, state.currentUserId, targetMessage.authorId, isDmMode)
    : false;
  const canKickTargetUser = targetUser && canModerateServerMember(activeServer, state.currentUserId, targetUser.id);

  const itemClass =
    'w-full px-2.5 py-1.5 rounded-[7px] text-left text-[var(--dc-text-secondary)] hover:bg-[var(--dc-brand)] hover:text-white flex items-center justify-between gap-3 transition-colors cursor-pointer';
  const dangerClass =
    'w-full px-2.5 py-1.5 rounded-[7px] text-left text-[var(--covo-danger-text,#F23F42)] hover:bg-[#F23F42] hover:text-white flex items-center justify-between gap-3 transition-colors cursor-pointer';
  const divider = <div className="h-px bg-[var(--dc-border-subtle)] my-1 mx-1" />;

  return (
    <div
      className="fixed inset-0 z-50"
      onMouseDown={() => dispatch({ type: 'SET_CONTEXT_MENU', menu: null })}
      onContextMenu={(e) => {
        e.preventDefault();
        dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
      }}
    >
      <div
        ref={menuRef}
        role="menu"
        data-bubble-menu={menu.kind === 'message' && state.appSettings.bubbleMessageMode || undefined}
        onMouseDown={(e) => e.stopPropagation()}
        className={`${
          isExiting ? 'animate-dc-pop-out' : 'animate-dc-pop'
        } dc-floating-surface fixed w-[232px] rounded-xl border p-1.5 space-y-0.5 text-[13px] font-medium`}
        style={{
          left: `${pos.left}px`,
          top: `${pos.top}px`,
        }}
      >
        {/* SERVER MENU */}
        {menu.kind === 'server' && (
          <>
            {targetServer && (
              <div className="px-2.5 py-1 text-[11px] font-bold text-[var(--dc-text-muted)] truncate">
                {targetServer.name}
              </div>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                dispatch({ type: 'MARK_SERVER_READ', serverId: menu.targetId, done: ok => {
                  if (ok) dispatch({ type: 'SHOW_TOAST', message: 'サーバーを既読にしました' });
                } });
              }}
              className={itemClass}
            >
              <span>すべて既読にする</span>
              <CheckCheck className="w-3.5 h-3.5 opacity-80" />
            </button>
            {canInviteTargetServer && (
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  dispatch({
                    type: 'SET_MODAL',
                    modal: { type: 'invite', serverId: menu.targetId },
                  })
                }
                className={itemClass}
              >
                <span>友達を招待</span>
                <UserPlus className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatch({
                  type: 'SET_MODAL',
                  modal: { type: 'server_settings', serverId: menu.targetId, tab: 'overview' },
                })
              }
              className={itemClass}
            >
              <span>サーバー設定</span>
              <Settings className="w-3.5 h-3.5 opacity-80" />
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                dispatch({
                  type: 'SET_MODAL',
                  modal: { type: 'server_settings', serverId: menu.targetId, tab: 'roles' },
                })
              }
              className={itemClass}
            >
              <span>ロール・権限管理</span>
              <Shield className="w-3.5 h-3.5 opacity-80" />
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                dispatch({ type: 'TOGGLE_MUTE_SERVER', serverId: menu.targetId });
                dispatch({
                  type: 'SHOW_TOAST',
                  message: isServerMuted
                    ? 'サーバーのミュートを解除しました'
                    : 'サーバーをミュートしました',
                });
              }}
              className={itemClass}
            >
              <span>{isServerMuted ? 'ミュートを解除' : 'サーバーをミュート'}</span>
              {isServerMuted ? (
                <Bell className="w-3.5 h-3.5 opacity-80" />
              ) : (
                <BellOff className="w-3.5 h-3.5 opacity-80" />
              )}
            </button>
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(menu.targetId);
                dispatch({ type: 'SHOW_TOAST', message: `サーバーIDをコピー: ${menu.targetId}` });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>サーバーIDをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
          </>
        )}

        {/* CHANNEL MENU */}
        {menu.kind === 'channel' && (
          <>
            {targetChannel && (
              <div className="px-2.5 py-1 text-[11px] font-bold text-[var(--dc-text-muted)] truncate">
                {targetChannel.type === 'voice' ? '🔊 ' : '# '}
                {targetChannel.name}
              </div>
            )}
            {targetChannel && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dispatch({
                    type: 'MARK_CHANNEL_READ',
                    serverId: targetChannel.serverId,
                    channelId: targetChannel.id,
                  });
                  dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                }}
                className={itemClass}
              >
                <span>既読にする</span>
                <Check className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                dispatch({ type: 'TOGGLE_MUTE_CHANNEL', channelId: menu.targetId });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                dispatch({
                  type: 'SHOW_TOAST',
                  message: isChannelMuted
                    ? 'チャンネル通知をオンにしました'
                    : 'チャンネルをミュートしました',
                });
              }}
              className={itemClass}
            >
              <span>{isChannelMuted ? '通知をオンにする' : 'チャンネルをミュート'}</span>
              {isChannelMuted ? (
                <Bell className="w-3.5 h-3.5 opacity-80" />
              ) : (
                <BellOff className="w-3.5 h-3.5 opacity-80" />
              )}
            </button>
            {targetChannel && canInviteChannelServer && (
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  dispatch({
                    type: 'SET_MODAL',
                    modal: {
                      type: 'invite',
                      serverId: targetChannel.serverId,
                      channelName: targetChannel.name,
                    },
                  })
                }
                className={itemClass}
              >
                <span>友達を招待</span>
                <UserPlus className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            {targetChannel && canManageTargetChannel && (
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  dispatch({
                    type: 'SET_MODAL',
                    modal: {
                      type: 'edit_channel',
                      serverId: targetChannel.serverId,
                      channelId: targetChannel.id,
                    },
                  })
                }
                className={itemClass}
              >
                <span>チャンネルを編集</span>
                <Settings className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(menu.targetId);
                dispatch({
                  type: 'SHOW_TOAST',
                  message: `チャンネルIDをコピー: ${menu.targetId}`,
                });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>チャンネルIDをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
          </>
        )}

        {/* MESSAGE MENU */}
        {menu.kind === 'message' && menu.extraId && (
          <>
            <div className="covo-quick-reactions flex items-center justify-between gap-1 px-1 py-1">
              {QUICK_REACTION_STRIP.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    dispatch({
                      type: 'TOGGLE_REACTION',
                      channelId: menu.extraId!,
                      messageId: menu.targetId,
                      emoji: em,
                    });
                    dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                  }}
                  aria-label={`${em} でリアクション`}
                  className="w-9 h-8 rounded-lg hover:bg-[var(--dc-bg-modifier-hover)] flex items-center justify-center text-base transition-transform active:scale-90 cursor-pointer"
                >
                  <ChatEmojiText text={em} inline />
                </button>
              ))}
            </div>
            {divider}
            {state.appMode === 'demo' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dispatch({ type: 'SET_REPLY_TO', messageId: menu.targetId });
                  dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                }}
                className={itemClass}
              >
                <span>返信</span>
                <Reply className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (targetMessage) {
                  navigator.clipboard?.writeText(targetMessage.content);
                }
                dispatch({ type: 'SHOW_TOAST', message: 'テキストをコピーしました' });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>テキストをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
            {canPinMessage && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dispatch({
                    type: 'TOGGLE_PIN_MESSAGE',
                    channelId: menu.extraId!,
                    messageId: menu.targetId,
                  });
                  dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                }}
                className={itemClass}
              >
                <span>{targetMessage?.pinned ? 'ピン留めを解除' : 'メッセージをピン留め'}</span>
                <Pin className="w-3.5 h-3.5 opacity-80" />
              </button>
            )}
            {canDeleteTargetMessage && targetMessage && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (targetMessage.authorId === state.currentUserId) {
                    dispatch({
                      type: 'DELETE_MESSAGE',
                      channelId: menu.extraId!,
                      messageId: menu.targetId,
                    });
                    dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                    dispatch({ type: 'SHOW_TOAST', message: 'メッセージを削除しました' });
                  } else {
                    const authorName =
                      state.users[targetMessage.authorId]?.displayName ?? 'メンバー';
                    dispatch({
                      type: 'SET_MODAL',
                      modal: {
                        type: 'confirm_delete_message',
                        channelId: menu.extraId!,
                        messageId: menu.targetId,
                        authorName,
                        preview: targetMessage.content,
                      },
                    });
                  }
                }}
                className={dangerClass}
              >
                <span>メッセージを削除</span>
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(menu.targetId);
                dispatch({
                  type: 'SHOW_TOAST',
                  message: `メッセージIDをコピー: ${menu.targetId}`,
                });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>メッセージIDをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
          </>
        )}

        {/* USER MENU */}
        {menu.kind === 'user' && targetUser && (
          <>
            <div className="px-2.5 py-1.5 flex items-center gap-2">
              <AvatarWithStatus user={targetUser} size={22} showStatus={false} />
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--dc-text-primary)] truncate">
                  {targetUser.displayName}
                </div>
                <div className="text-[10px] text-[var(--dc-text-muted)] truncate">
                  @{targetUser.username}
                </div>
              </div>
            </div>
            {divider}
            {isSelf ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'profile' } });
                }}
                className={itemClass}
              >
                <span>プロフィールを編集</span>
                <Pencil className="w-3.5 h-3.5 opacity-80" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    dispatch({ type: 'OPEN_DM_WITH_USER', userId: targetUser.id });
                  }}
                  className={itemClass}
                >
                  <span>メッセージを送る</span>
                  <MessageCircle className="w-3.5 h-3.5 opacity-80" />
                </button>
                {canKickTargetUser && activeServer && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({
                        type: 'SET_MODAL',
                        modal: {
                          type: 'confirm_kick_member',
                          serverId: activeServer.id,
                          userId: targetUser.id,
                          displayName: targetUser.displayName,
                        },
                      });
                    }}
                    className={dangerClass}
                  >
                    <span>サーバーからキック</span>
                    <UserMinus className="w-3.5 h-3.5" />
                  </button>
                )}
                {divider}
                {!userRelation && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'ADD_FRIEND_REQUEST', username: targetUser.username });
                      dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                    }}
                    className={itemClass}
                  >
                    <span>フレンド申請を送る</span>
                    <UserPlus className="w-3.5 h-3.5 opacity-80" />
                  </button>
                )}
                {userRelation?.type === 'pending_in' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'ACCEPT_FRIEND', userId: targetUser.id });
                      dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                    }}
                    className={itemClass}
                  >
                    <span>フレンド申請を承認</span>
                    <Check className="w-3.5 h-3.5 opacity-80" />
                  </button>
                )}
                {userRelation?.type === 'pending_out' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: targetUser.id });
                      dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                    }}
                    className={itemClass}
                  >
                    <span>フレンド申請を取消</span>
                    <X className="w-3.5 h-3.5 opacity-80" />
                  </button>
                )}
                {isFriend && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: targetUser.id });
                      dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                      dispatch({ type: 'SHOW_TOAST', message: 'フレンドリストから削除しました' });
                    }}
                    className={dangerClass}
                  >
                    <span>フレンドを削除</span>
                    <UserMinus className="w-3.5 h-3.5" />
                  </button>
                )}
                {isBlocked ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: targetUser.id });
                      dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                    }}
                    className={itemClass}
                  >
                    <span>ブロックを解除</span>
                    <Check className="w-3.5 h-3.5 opacity-80" />
                  </button>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      dispatch({ type: 'BLOCK_USER', userId: targetUser.id });
                    }}
                    className={dangerClass}
                  >
                    <span>ブロックする</span>
                    <Ban className="w-3.5 h-3.5" />
                  </button>
                )}
              </>
            )}
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(targetUser.id);
                dispatch({
                  type: 'SHOW_TOAST',
                  message: `ユーザーIDをコピー: ${targetUser.id}`,
                });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>ユーザーIDをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
          </>
        )}

        {/* DM THREAD MENU */}
        {menu.kind === 'dm' && targetDmThread && targetUser && (
          <>
            <div className="px-2.5 py-1.5 flex items-center gap-2">
              <AvatarWithStatus user={targetUser} size={22} showStatus={false} />
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--dc-text-primary)] truncate">
                  {targetUser.displayName}
                </div>
                <div className="text-[10px] text-[var(--dc-text-muted)] truncate">
                  @{targetUser.username}
                </div>
              </div>
            </div>
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (state.dmReadOnViewOnly) {
                  dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
                  dispatch({ type: 'OPEN_DM_WITH_USER', userId: targetDmThread.userId });
                  return;
                }
                dispatch({ type: 'MARK_DM_READ', threadId: targetDmThread.id });
                dispatch({ type: 'SHOW_TOAST', message: 'DMを既読にしました' });
              }}
              className={itemClass}
            >
              <span>{state.dmReadOnViewOnly ? 'DMを開いて確認' : '既読にする'}</span>
              <Check className="w-3.5 h-3.5 opacity-80" />
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                dispatch({ type: 'CLOSE_DM_THREAD', threadId: targetDmThread.id });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>DMを閉じる</span>
              <X className="w-3.5 h-3.5 opacity-80" />
            </button>
            {divider}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                dispatch({ type: 'BLOCK_USER', userId: targetUser.id });
              }}
              className={dangerClass}
            >
              <span>ブロックする</span>
              <Ban className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                navigator.clipboard?.writeText(targetUser.id);
                dispatch({
                  type: 'SHOW_TOAST',
                  message: `ユーザーIDをコピー: ${targetUser.id}`,
                });
                dispatch({ type: 'SET_CONTEXT_MENU', menu: null });
              }}
              className={itemClass}
            >
              <span>ユーザーIDをコピー</span>
              <Copy className="w-3.5 h-3.5 opacity-80" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};
