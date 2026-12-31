import React, { useState } from 'react';
import { ArrowLeft, Compass, Link2, Loader2 } from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import { extractInviteCode } from '../utils/covoModel';
import { joinServerViaInvite } from '../services/covoService';

export const DiscoverView: React.FC<{
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onServerJoined?: (serverId: string) => void;
  onOpenMobileMenu?: () => void;
}> = ({ state, dispatch, onServerJoined, onOpenMobileMenu }) => {
  const [inviteInput, setInviteInput] = useState('');
  const [joiningInvite, setJoiningInvite] = useState(false);

  const handleJoinInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = extractInviteCode(inviteInput);
    if (!code) {
      dispatch({ type: 'SHOW_TOAST', message: '有効な招待コードまたはURLを入力してください' });
      return;
    }
    if (state.appMode !== 'firebase') {
      dispatch({ type: 'SHOW_TOAST', message: '招待リンクからの参加にはログインが必要です' });
      return;
    }
    setJoiningInvite(true);
    try {
      const serverId = await joinServerViaInvite(state.currentUserId, code);
      onServerJoined?.(serverId);
      setInviteInput('');
      dispatch({ type: 'SHOW_TOAST', message: '招待リンクからサーバーに参加しました！' });
    } catch {
      dispatch({
        type: 'SHOW_TOAST',
        message: '参加できませんでした。招待リンクとサーバーの空き（定員30人）を確認してください。',
      });
    } finally {
      setJoiningInvite(false);
    }
  };

  return (
    <main
      className="dc-theme-surface flex-1 overflow-y-auto dc-scroll p-4 md:p-6 border-t"
      style={{
        backgroundColor: 'var(--dc-bg-canvas)',
        borderColor: 'var(--dc-border-subtle)',
      }}
    >
      <div className="max-w-5xl mx-auto space-y-6">
        <div
          className="rounded-2xl p-6 md:p-8 text-[var(--dc-text-primary)] relative overflow-hidden"
          style={{
            border: '1px solid var(--dc-border-subtle)',
            background: 'var(--dc-invite, linear-gradient(135deg, color-mix(in srgb, var(--dc-text-link) 12%, var(--dc-bg-elevated)), var(--dc-bg-sidebar)))',
          }}
        >
          <div className="flex items-center justify-between gap-2 text-xs font-semibold opacity-90 mb-2">
            <span className="flex items-center gap-2 min-w-0">
              <Compass className="w-4 h-4 shrink-0" />
              <span className="truncate">サーバーに参加</span>
            </span>
            {onOpenMobileMenu && (
              <button
                type="button"
                onClick={onOpenMobileMenu}
                className="covo-mobile-back bg-[var(--dc-bg-input)] text-[var(--dc-text-primary)]" aria-label="一覧に戻る"
              >
                <ArrowLeft size={21} />
              </button>
            )}
          </div>
          <h1 className="text-2xl font-bold mb-2">招待リンクでサーバーに参加</h1>
          <p className="text-sm text-[var(--dc-text-secondary)] max-w-2xl mb-5">
            受け取った招待リンクまたはコードを入力してください。
          </p>

          <div className="max-w-lg">
            <form onSubmit={handleJoinInvite} className="flex items-center gap-2">
              <div className="min-w-0 flex-1 flex items-center gap-2 bg-[var(--dc-bg-input)] backdrop-blur px-3 py-2 rounded-lg border border-[var(--dc-border-subtle)]">
                <Link2 className="w-4 h-4 text-[var(--dc-text-secondary)] shrink-0" />
                <input
                  type="text"
                  value={inviteInput}
                  onChange={(e) => setInviteInput(e.target.value)}
                  placeholder="招待コード / URL (例: covo-ab12cd34)"
                  className="w-full bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-secondary)] outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={joiningInvite || !inviteInput.trim()}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--dc-text-primary)] text-[var(--dc-bg-canvas)] hover:opacity-90 disabled:opacity-55 transition-colors cursor-pointer shrink-0 flex items-center gap-1.5"
              >
                {joiningInvite && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>参加する</span>
              </button>
            </form>
          </div>
        </div>

      </div>
    </main>
  );
};

