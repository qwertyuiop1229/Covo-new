import { ArrowRight, Bell, ChevronDown, Search, SquarePen, UsersRound } from 'lucide-react';
import { useEffect, useState, type Dispatch } from 'react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import { getStatusLabelJa } from '../utils/covoLogic';
import { AnimatedPresence } from './AnimatedPresence';
import { AvatarWithStatus } from './AvatarWithStatus';
import { ChannelSidebar } from './ChannelSidebar';
import { FriendsView } from './FriendsView';
import { InboxPopover } from './InboxPopover';
import { ServerRail } from './ServerRail';
import { UserDock } from './UserDock';

export type MobileSection = 'talks' | 'servers' | 'friends' | 'profile';

interface Props {
  section: MobileSection;
  state: CovoState;
  dispatch: Dispatch<CovoAction>;
  canReturn: boolean;
  onSection: (section: MobileSection) => void;
  onClose: () => void;
  onProfile: (id: string, rect: DOMRect) => void;
  onLeaveServer: (server: string) => void;
}

export function MobileWorkspace({ section, state, dispatch, canReturn, onSection, onClose, onProfile, onLeaveServer }: Props) {
  const [browsingServer, setBrowsingServer] = useState<string>();
  const [inbox, setInbox] = useState(false);
  const [talkQuery, setTalkQuery] = useState('');
  useEffect(() => { setBrowsingServer(undefined); }, [state.activeServerId]);
  const viewedServer = state.servers.find((server) => server.id === browsingServer)
    ?? state.servers.find((server) => server.id === state.activeServerId)
    ?? state.servers[0];
  const me = state.users[state.currentUserId];
  const hasUnread = state.appSettings.unreadBadge && (state.dmThreads.some((thread) => thread.unreadCount > 0)
    || state.servers.some((server) => server.channels.some((channel) => channel.unread || channel.mentionCount)));
  const query = talkQuery.trim().normalize('NFKC').toLocaleLowerCase();
  const browsing: CovoState = {
    ...state,
    activeNav: section === 'servers' ? 'server' : 'dm',
    activeServerId: section === 'servers' ? viewedServer?.id ?? '' : state.activeServerId,
    activeChannelId: viewedServer?.id === state.activeServerId && state.activeNav === 'server' ? state.activeChannelId : '',
  };
  const visibleThreads = section === 'talks' && query ? state.dmThreads.filter((thread) => {
    const user = state.users[thread.userId];
    return [user?.displayName, user?.username].some((name) => name?.normalize('NFKC').toLocaleLowerCase().includes(query));
  }) : state.dmThreads;

  const selectSection = (next: MobileSection) => {
    setInbox(false);
    onSection(next);
  };

  return (
    <section className="covo-mobile-workspace flex min-h-0 flex-1 flex-col" aria-label="モバイルナビゲーション" data-section={section}>
      <div className="covo-mobile-directory flex min-h-0 flex-1">
        <ServerRail state={browsing} dispatch={dispatch} onSelectServer={(id) => { setBrowsingServer(id); selectSection('servers'); }}
          onHome={() => selectSection('talks')} onDiscover={onClose} />
        <div key={section} className="covo-mobile-page covo-directory-panel flex min-h-0 min-w-0 flex-1 flex-col">
          {(section !== 'servers' || !viewedServer) && (
            <header className="covo-mobile-header">
              <h1 className="covo-workspace-title">
                {section === 'talks' ? 'トーク' : section === 'friends' ? 'フレンド' : section === 'profile' ? 'プロフィール' : 'サーバー'}
              </h1>
              {canReturn && <button type="button" className="covo-mobile-icon" aria-label="開いていた画面に戻る" onClick={onClose}>
                <ArrowRight size={20} />
              </button>}
            </header>
          )}
          {section === 'talks' && (
            <div className="covo-directory-toolbar">
              <label className="covo-talk-filter">
                <Search size={17} aria-hidden="true" />
                <input aria-label="トークを絞り込む" placeholder="トークを検索" value={talkQuery}
                  onChange={(event) => setTalkQuery(event.target.value)} />
              </label>
              <button type="button" aria-label="フレンド" className="covo-directory-action" onClick={() => selectSection('friends')}>
                <UsersRound size={19} />
              </button>
              <button type="button" aria-label="ユーザーを検索" className="covo-directory-action covo-directory-primary"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}><SquarePen size={19} /></button>
            </div>
          )}
          {(section === 'talks' || section === 'servers') && (
            section === 'talks' || viewedServer ? (
              <ChannelSidebar key={section === 'servers' ? viewedServer?.id : undefined} state={browsing} visibleThreads={visibleThreads} dispatch={dispatch} onSelectProfilePopout={onProfile}
                onLeaveServer={onLeaveServer} onOpenConversation={onClose} compact
                onReturn={canReturn ? onClose : undefined}
                emptyDmLabel={query ? '一致するトークがありません' : undefined} />
            ) : <div className="grid flex-1 place-content-center p-5 text-center">
              <p className="font-semibold">参加しているサーバーはありません</p>
              <button type="button" className="covo-secondary mt-4"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'create_server' } })}>サーバーを追加</button>
            </div>
          )}
          {section === 'friends' && <FriendsView state={state} dispatch={(action) => {
            dispatch(action);
            if (action.type === 'OPEN_DM_WITH_USER' || action.type === 'SELECT_HOME') onClose();
          }} />}
          {section === 'profile' && me && (
            <div className="covo-mobile-profile dc-scroll min-h-0 flex-1 overflow-y-auto p-5">
              <div className="rounded-2xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-elevated)] p-4">
                <div className="h-20 -mx-4 -mt-4 mb-[-32px] rounded-t-2xl covo-profile-banner" style={{backgroundColor:me.bannerColor}}>
                  {me.bannerUrl&&<img src={me.bannerUrl} alt="" />}
                </div>
                <AvatarWithStatus user={me} size={68} />
                <h2 className="mt-2 text-xl font-bold break-words">{me.displayName}</h2>
                <p className="break-all text-sm text-[var(--dc-text-secondary)]">@{me.username}</p>
                {me.bio && <p className="mt-4 text-sm whitespace-pre-wrap break-words">{me.bio}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button type="button" className="covo-secondary"
                    onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'profile' } })}>プロフィールを編集</button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      {(section === 'profile' || state.connectedVoiceChannelId) && <UserDock state={state} dispatch={dispatch} mobile />}
      <footer className="covo-account-dock" aria-label="アカウントと通知">
        <button type="button" className="covo-account-control" aria-label="自分"
          aria-pressed={section === 'profile'} onClick={() => selectSection(section === 'profile' ? 'talks' : 'profile')}>
          {me && <AvatarWithStatus user={me} size={34} statusSize="sm" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{me?.displayName ?? 'プロフィール'}</span>
            {me && <span className="block truncate text-[11px] text-[var(--dc-text-secondary)]">{me.customStatus || getStatusLabelJa(me.status)}</span>}
          </span>
          <ChevronDown size={17} aria-hidden="true" />
        </button>
        <button type="button" className="covo-account-bell relative" aria-label="通知" aria-description={hasUnread ? '未読あり' : undefined} aria-expanded={inbox}
          onClick={() => setInbox((open) => !open)}>
          <Bell size={21} />
          {hasUnread && <span className="absolute right-2 top-2 size-1.5 rounded-full bg-[var(--dc-red)]" />}
        </button>
        <AnimatedPresence show={inbox} durationMs={125}>
          {(isExiting) => <InboxPopover state={state} dispatch={(action) => {
            dispatch(action);
            if (action.type === 'SELECT_HOME' || action.type === 'SELECT_CHANNEL') { setInbox(false); onClose(); }
          }} onClose={() => setInbox(false)} isExiting={isExiting} />}
        </AnimatedPresence>
      </footer>
    </section>
  );
}
