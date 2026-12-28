import React, { useContext,useState } from 'react';
import { LastOnline } from './LastOnline';
import {
  ArrowLeft,
  Users,
  Search,
  MessageSquare,
  MoreVertical,
  Check,
  X,
  UserPlus,
  PhoneCall,
  AtSign,
} from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { FriendsTab } from '../types/covo';
import { filterFriends, getStatusLabelJa } from '../utils/covoLogic';
import { AvatarWithStatus } from './AvatarWithStatus';
import { FriendsLoadingContext,LoadingRows,SkeletonBlock } from './LoadingSkeleton';
import { Tooltip } from './Tooltip';

interface FriendsViewProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onOpenMobileMenu?: () => void;
}

const TABS: Array<{ id: FriendsTab; label: string }> = [
  { id: 'online', label: 'オンライン' },
  { id: 'all', label: 'すべて' },
  { id: 'pending', label: '保留中' },
  { id: 'blocked', label: 'ブロック中' },
];

export const FriendsView: React.FC<FriendsViewProps> = ({ state, dispatch, onOpenMobileMenu }) => {
  const loading=useContext(FriendsLoadingContext);
  const [searchQuery, setSearchQuery] = useState('');
  const [addInput, setAddInput] = useState('');

  const filtered = filterFriends(state.friends, state.users, state.friendsTab, searchQuery);
  const pendingCount = state.friends.filter((f) => f.type === 'pending_in').length;
  const activeFriends = state.friends
    .filter((f) => f.type === 'friend')
    .map((f) => state.users[f.userId])
    .filter((u) => u && u.activity);

  return (
    <div
      className="covo-friends-view dc-theme-surface relative flex-1 flex flex-col min-w-0 border-t"
      style={{
        backgroundColor: 'var(--dc-bg-canvas)',
        borderColor: 'var(--dc-border-subtle)',
      }}
    >
      {/* Top Toolbar */}
      <div
        className="covo-friends-header min-h-12 py-1 px-2 md:px-4 flex items-center gap-2 border-b shrink-0"
        style={{ borderColor: 'var(--dc-border-subtle)' }}
      >
        {onOpenMobileMenu && <button type="button" aria-label="一覧に戻る" className="covo-mobile-back" onClick={onOpenMobileMenu}><ArrowLeft size={21} /></button>}
        <div className="covo-friends-controls flex min-w-0 flex-wrap items-center gap-2.5 md:gap-3">
          <div className="covo-friends-title hidden shrink-0 items-center gap-2 text-sm font-bold md:flex text-[var(--dc-text-primary)] whitespace-nowrap">
            <Users className="w-5 h-5 text-[var(--dc-text-muted)]" />
            <span>フレンド</span>
          </div>

          <div className="hidden h-5 w-px shrink-0 bg-[var(--dc-border-strong)] md:block" />

          <div className="flex shrink-0 items-center gap-1.5">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => dispatch({ type: 'SET_FRIENDS_TAB', tab: tab.id })}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1.5 ${
                  state.friendsTab === tab.id
                    ? 'bg-[var(--dc-bg-modifier-selected)] text-[var(--dc-text-primary)]'
                    : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.id === 'pending' && pendingCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[#F23F42] text-white tabular-nums">
                    {pendingCount}
                  </span>
                )}
              </button>
            ))}

            <button
              type="button"
              onClick={() => dispatch({ type: 'SET_FRIENDS_TAB', tab: 'add' })}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                state.friendsTab === 'add'
                  ? 'bg-[#233653] text-white'
                  : 'bg-[#293e60] hover:bg-[#344e78] text-white'
              }`}
            >
              フレンドを追加
            </button>
          </div>
        </div>
      </div>

      {/* Main split: Friends List + Active Now */}
      <div className="flex-1 flex min-h-0">
        <div key={state.friendsTab} className="pane-enter flex-1 flex flex-col min-w-0 px-3 py-4 md:px-6">
          {state.friendsTab === 'add' ? (
            <div className="max-w-xl space-y-4">
              <div>
                <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
                  フレンドを追加
                </h2>
                <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                  CovoのユーザーIDを使ってフレンド申請を送信できます。
                </p>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!addInput.trim()) return;
                  dispatch({ type: 'ADD_FRIEND_REQUEST', username: addInput });
                  setAddInput('');
                }}
                className="flex items-center gap-2 p-2 rounded-lg border focus-within:border-[var(--dc-brand)] transition-colors"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  borderColor: 'var(--dc-border-strong)',
                }}
              >
                <input
                  type="text"
                  value={addInput}
                  onChange={(e) => setAddInput(e.target.value)}
                  placeholder="ユーザーIDを入力してください（例: yuki_ux）"
                  className="flex-1 bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none px-2"
                />
                <button
                  type="submit"
                  disabled={!addInput.trim()}
                  className="px-4 py-2 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] disabled:opacity-45 text-white transition-colors cursor-pointer shrink-0"
                >
                  フレンド申請を送信
                </button>
              </form>
            </div>
          ) : (
            <>
              {/* Search Box */}
              <div
                className="flex items-center gap-2 px-3 h-9 rounded-md mb-4 border"
                style={{
                  backgroundColor: 'var(--dc-bg-input)',
                  borderColor: 'var(--dc-border-subtle)',
                }}
              >
                {loading?<div className="covo-chat-loading-rows flex-1"><SkeletonBlock width={72}/></div>:<input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="検索"
                  aria-label="フレンドを検索"
                  className="flex-1 bg-transparent text-sm text-[var(--dc-text-primary)] placeholder:text-[var(--dc-text-muted)] outline-none"
                />}
                <Search className="w-4 h-4 text-[var(--dc-text-muted)]" />
              </div>

              <div
                className="text-[11px] font-bold text-[var(--dc-text-muted)] pb-2 border-b tabular-nums"
                style={{ borderColor: 'var(--dc-border-subtle)' }}
              >
                {loading?<SkeletonBlock width={72} height={11}/>:<>{TABS.find((t) => t.id === state.friendsTab)?.label} — {filtered.length}</>}
              </div>

              <div className="covo-friends-list flex-1 min-w-0 overflow-y-auto overflow-x-hidden dc-scroll">
                {loading?<LoadingRows label="フレンドを読み込んでいます" avatar/>:filtered.length === 0 ? (
                  <div className="py-12 text-center space-y-3">
                    <UserPlus className="w-10 h-10 mx-auto text-[var(--dc-text-muted)] opacity-50" />
                    <div className="text-sm font-medium text-[var(--dc-text-muted)]">
                      該当するフレンドが見つかりません
                    </div>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
                    >
                      <AtSign className="w-3.5 h-3.5" />
                      <span>ユーザーを検索してDMを始める</span>
                    </button>
                  </div>
                ) : (
                  filtered.map(({ relation, user }) => (
                    <div
                      key={user.id}
                      className="covo-friend-row group min-w-0 py-2.5 px-2 rounded-xl flex items-center justify-between gap-2 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <AvatarWithStatus
                          user={user}
                          size={36}
                          statusSize="sm"
                          ringColor="var(--dc-bg-canvas)"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-semibold text-[var(--dc-text-primary)] truncate">
                              {user.displayName}
                            </span>
                            <span className="min-w-0 truncate text-xs text-[var(--dc-text-muted)] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
                              @{user.username}
                            </span>
                          </div>
                          <div className="text-xs text-[var(--dc-text-muted)] truncate">
                            {relation.type === 'pending_in'
                              ? '受信したフレンド申請'
                              : relation.type === 'pending_out'
                                ? '送信済みのフレンド申請'
                                : user.activity
                                  ? `${user.activity.name} — ${user.activity.detail}`
                                  : user.customStatus || getStatusLabelJa(user.status)}
                          </div>
                          {relation.type==='friend'&&user.status==='offline'&&user.lastOnlineAt&&<LastOnline seconds={user.lastOnlineAt}/>}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {relation.type === 'pending_in' ? (
                          <>
                            <Tooltip label="承認" side="top">
                              <button
                                type="button"
                                onClick={() => dispatch({ type: 'ACCEPT_FRIEND', userId: user.id })}
                                aria-label={`${user.displayName} を承認`}
                                className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] hover:text-[var(--dc-green)] flex items-center justify-center text-[var(--dc-text-secondary)] transition-colors cursor-pointer"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                            </Tooltip>
                            <Tooltip label="拒否" side="top">
                              <button
                                type="button"
                                onClick={() =>
                                  dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })
                                }
                                aria-label={`${user.displayName} を拒否`}
                                className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] hover:text-[#F23F42] flex items-center justify-center text-[var(--dc-text-secondary)] transition-colors cursor-pointer"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          </>
                        ) : relation.type === 'pending_out' ? (
                          <Tooltip label="キャンセル" side="top">
                            <button
                              type="button"
                              onClick={() =>
                                dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })
                              }
                              aria-label="申請を取り消す"
                              className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] hover:text-[#F23F42] flex items-center justify-center text-[var(--dc-text-secondary)] transition-colors cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </Tooltip>
                        ) : relation.type === 'blocked' ? (
                          <button
                            type="button"
                            onClick={() => dispatch({ type: 'REMOVE_FRIEND_RELATION', userId: user.id })}
                            className="px-3 py-1.5 rounded-md text-xs font-semibold border border-[var(--dc-border-strong)] bg-[var(--dc-bg-elevated)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                          >
                            ブロックを解除
                          </button>
                        ) : (
                          <>
                            <Tooltip label="メッセージ" side="top">
                              <button
                                type="button"
                                onClick={() => dispatch({ type: 'OPEN_DM_WITH_USER', userId: user.id })}
                                aria-label={`${user.displayName} にメッセージ`}
                                className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                              >
                                <MessageSquare className="w-4 h-4" />
                              </button>
                            </Tooltip>
                            <Tooltip label="通話を開始" side="top">
                              <button
                                type="button"
                                onClick={() => {
                                  dispatch({ type: 'OPEN_DM_WITH_USER', userId: user.id });
                                  dispatch({
                                    type: 'SHOW_TOAST',
                                    message: `${user.displayName} とのDMを開きました（音声通話準備中）`,
                                  });
                                }}
                                aria-label={`${user.displayName} と通話`}
                                className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                              >
                                <PhoneCall className="w-4 h-4" />
                              </button>
                            </Tooltip>
                            <Tooltip label="その他" side="top">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  dispatch({
                                    type: 'SET_CONTEXT_MENU',
                                    menu: {
                                      x: e.clientX,
                                      y: e.clientY,
                                      kind: 'user',
                                      targetId: user.id,
                                    },
                                  });
                                }}
                                aria-label="その他"
                                className="w-9 h-9 rounded-full bg-[var(--dc-bg-elevated)] flex items-center justify-center text-[var(--dc-text-secondary)] hover:text-[var(--dc-text-primary)] transition-colors cursor-pointer"
                              >
                                <MoreVertical className="w-4 h-4" />
                              </button>
                            </Tooltip>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>

        {/* Active Now Panel */}
        <aside
          className="covo-active-friends w-[340px] shrink-0 p-4 hidden xl:block overflow-y-auto overflow-x-hidden dc-scroll"
          style={{ borderColor: 'var(--dc-border-subtle)' }}
        >
          <h3 className="text-base font-bold text-[var(--dc-text-primary)] mb-4">
            アクティブなフレンド
          </h3>
          {loading?<LoadingRows label="アクティブなフレンドを読み込んでいます" count={2}/>:activeFriends.length === 0 ? (
            <div
              className="p-4 rounded-xl text-center border"
              style={{ borderColor: 'var(--dc-border-subtle)' }}
            >
              <div className="text-sm font-semibold text-[var(--dc-text-primary)]">
                今は静かなようです…
              </div>
              <p className="text-xs text-[var(--dc-text-muted)] mt-1">
                フレンドがゲームや通話に参加するとここに表示されます。
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {activeFriends.map((friend) => (
                <button
                  key={friend.id}
                  type="button"
                  onClick={() => dispatch({ type: 'OPEN_DM_WITH_USER', userId: friend.id })}
                  className="w-full p-3.5 rounded-xl border text-left hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer"
                  style={{
                    backgroundColor: 'var(--dc-bg-elevated)',
                    borderColor: 'var(--dc-border-subtle)',
                  }}
                >
                  <div className="flex items-center gap-3">
                    <AvatarWithStatus
                      user={friend}
                      size={36}
                      statusSize="sm"
                      ringColor="var(--dc-bg-elevated)"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[var(--dc-text-primary)] truncate">
                        {friend.displayName}
                      </div>
                      <div className="text-xs text-[var(--dc-text-secondary)] truncate">
                        {friend.activity?.name}
                      </div>
                    </div>
                  </div>
                  {friend.activity?.detail && (
                    <div
                      className="mt-2.5 pt-2.5 border-t text-xs text-[var(--dc-text-muted)]"
                      style={{ borderColor: 'var(--dc-border-subtle)' }}
                    >
                      {friend.activity.detail}
                    </div>
                  )}
                </button>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
};
