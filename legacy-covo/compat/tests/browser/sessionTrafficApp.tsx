import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { db } from '../../../../src/firebase';
import { useCovoSession } from '../../../../src/hooks/useCovoSession';
import { QuickSwitcherModal, ServerEventsModal, UserSearchModal } from '../../../../src/components/ModalsAndPopovers';
import { LegacyHistory } from '../../../../src/components/LegacyHistory';
import { ServerRail } from '../../../../src/components/ServerRail';
import { canOpenServerChannel } from '../../../../src/utils/covoModel';

function SessionTrafficApp() {
  const { state, rawDispatch, selectServerWhenReady, devicePending, setCheckedUser } = useCovoSession();
  const [activeChannelsOnly, setActiveChannelsOnly] = useState(false);
  const [sampleUnread, setSampleUnread] = useState(false);
  if(devicePending) return <button onClick={()=>setCheckedUser(devicePending)}>端末確認を完了</button>;
  const joinTarget = new URLSearchParams(location.search).get('join');
  // Project the state available to a client that has never subscribed to inactive channels.
  const navigationState = {
    ...state,
    servers: state.servers.map((server) => ({
      ...server,
      channels: activeChannelsOnly && (state.activeNav !== 'server' || server.id !== state.activeServerId) ? []
        : server.channels.map((channel) => sampleUnread && channel.id === 'background-general'
          ? { ...channel, unread: true, mentionCount: 2 } : channel),
    })),
  };
  const modal = state.activeModal;
  const modalServer = modal?.type === 'server_events' && state.servers.find((server) => server.id === modal.serverId);
  const stopped = state.activeNav === 'server' && state.servers.some((server) => server.id === state.activeServerId && server.suspended);
  return (
    <>
      <button onClick={() => rawDispatch({ type: 'SELECT_HOME', subView: 'friends' })}>DM一覧</button>
      <button onClick={() => void disableNetwork(db)}>切断</button>
      <button onClick={() => void enableNetwork(db)}>再接続</button>
      <button onClick={() => rawDispatch({ type: 'SET_MODAL', modal: { type: 'quick_switcher' } })}>移動先を検索</button>
      <button onClick={() => setActiveChannelsOnly((current) => !current)}>未表示チャンネルを省く試作</button>
      <button onClick={() => setSampleUnread(true)}>未読の試験データを表示</button>
      {joinTarget && <button onClick={() => selectServerWhenReady(joinTarget)}>参加後の移動を待つ</button>}
      <div data-testid="traffic-server-rail"><ServerRail state={navigationState} dispatch={rawDispatch} /></div>
      {state.dmThreads.map((thread) => (
        <button key={thread.id} onClick={() => rawDispatch({ type: 'SELECT_HOME', subView: { threadId: thread.id } })}>
          {thread.lastMessagePreview}
        </button>
      ))}
      {state.servers.map((server) => (
        <section key={server.id}>
          {state.activeNav === 'server' && state.activeServerId === server.id && (
            <>
              <button onClick={() => rawDispatch({ type: 'SET_MODAL', modal: { type: 'server_events', serverId: server.id } })}>
                イベントを開く
              </button>
              {server.channels.filter((channel) => canOpenServerChannel(server, state.currentUserId, channel))
                .map((channel) => <button key={channel.id} onClick={() => rawDispatch({ type: 'SELECT_CHANNEL', serverId: server.id, channelId: channel.id })}>{channel.name}</button>)}
              <span>メンバー {server.memberIds.length}人</span>
              <span>自分のロール {server.memberRoles?.[state.currentUserId]?.join(', ')}</span>
            </>
          )}
        </section>
      ))}
      {stopped ? <p role="status">サーバーの利用停止中</p> : (state.messages[state.activeNav === 'dm' && typeof state.dmSubView === 'object'
        ? state.dmSubView.threadId : state.activeChannelId] ?? []).map((message) => <p key={message.id}>{message.content}</p>)}
      <button onClick={() => rawDispatch({ type: 'SET_MODAL', modal: { type: 'user_search' } })}>DM相手を検索</button>
      {Object.values(state.users).some((user) => user.displayName === '新しい参加者') && <span hidden>新しい参加者</span>}
      {state.activeNav === 'server' && state.messages[state.activeChannelId]?.length > 0 && <LegacyHistory key={state.activeChannelId} path={'servers/' + state.activeServerId + '/channels/' + state.activeChannelId + '/messages'} />}
      {modal?.type === 'user_search' && <UserSearchModal state={state} dispatch={rawDispatch} />}
      {modal?.type === 'quick_switcher' && <QuickSwitcherModal state={navigationState} dispatch={rawDispatch} />}
      {modalServer && <ServerEventsModal server={modalServer} state={state} dispatch={rawDispatch} />}
    </>
  );
}

createRoot(document.querySelector('#root')!).render(<SessionTrafficApp />);
