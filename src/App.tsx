import {paint} from './components/palette';
import type {User} from './types/covo';
import type {CovoAction,CovoState} from './state/covoReducer';
import {getMessageGroupSpacing} from './data/defaultAppSettings';
import {AppNotifications} from './components/AppNotifications';
import { LoginDeviceCheck } from './components/LoginDeviceCheck';
import {hasLoginProof} from './sessionAdmission';
import { watchReports } from './security/autoDiagnostics';
import { sendDiagnostic } from './services/diagnosticsClient';
import { savedPush, updatePush } from './services/pushService';
import './internal.css';
import './workspace.css';
import { attachTouchMenus } from './utils/touchMenus';
import { attachQuietScrollbars } from './utils/quietScrollbars';
import { useRestrictionTime } from './hooks/useRestrictionTime';
import { MaintenanceSummary, ServiceAnnouncement, ServiceStatusPanel } from './components/ServiceStatus';
import { isFeatureReleased } from './types/serviceOperations';
import { restrictedFeatures, type RestrictedFeature } from './types/accountAccess';
import { canOpenServerChannel } from './utils/covoModel';
import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TitleBar } from './components/TitleBar';
import {pendingNavigation,subscribeNavigation,settleNavigation} from './utils/desktopSession';
import { ServerRail } from './components/ServerRail';
import { ChannelSidebar } from './components/ChannelSidebar';
import { UserDock } from './components/UserDock';
import { SecureGroupChat } from './components/SecureGroupChat';
import { SecureDm } from './components/SecureDm';
import { ChatArea } from './components/ChatArea';
import { FriendsView } from './components/FriendsView';
import { DiscoverView } from './components/DiscoverNitroShop';
import { UserSettingsModal } from './components/UserSettingsModal';
import { ServerSettingsModal } from './components/ServerSettingsModal';
import { AccountDeletionPanel } from './components/AccountDeletionPanel';
import { RegistrationGate } from './components/RegistrationGate';
import { AuthScreen } from './components/AuthScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  ContextMenu,
  CreateChannelModal,
  CreateServerModal,
  EditChannelModal,
  InviteModal,
  InvitePreviewModal,
  QuickSwitcherModal,
  ServerEventsModal,
  ServerNicknameModal,
  UserProfilePopout,
  UserSearchModal,
} from './components/ModalsAndPopovers';
import { useAnimatedValue } from './components/AnimatedPresence';
import { MobileWorkspace, type MobileSection } from './components/MobileWorkspace';
import { useCompactWorkspace, useMobileViewport, useWorkspaceZoom } from './hooks/useMobileViewport';
import { LegacyHistory } from './components/LegacyHistory';
import { useCovoSession } from './hooks/useCovoSession';
import { readChatLock, useChatLock } from './security/chatLock';
import { closeChatDeviceSession } from './services/deviceLifecycleClient';
import { ChatLockPanel } from './components/ChatLockPanel';
import { useChatAutoLock } from './security/chatAutoLock';
import { clearAttachmentPreviews } from './hooks/useAttachmentPreviewCache';

function ControlUnavailable() {
  return <main className="covo-section m-4 space-y-3">
    <p role="alert">運営コンソールを開けませんでした。接続を確認して再読み込みしてください。</p>
    <a className="text-[var(--dc-text-link)]" href="/">Covo に戻る</a>
  </main>;
}

const PlatformConsole = lazy(() => import('./components/PlatformConsole')
  .then(({ PlatformConsole }) => ({ default: PlatformConsole }), () => ({ default: ControlUnavailable })));

type ProfileControls = { user: User; state: CovoState; dispatch: React.Dispatch<CovoAction>; onClose?: () => void };
export default function App({ preview, serverDirectory, pushOffer, FullProfile, ProfileMenu }: {
  preview?: boolean; serverDirectory?: boolean; pushOffer?: React.ReactNode;
  FullProfile?: React.ComponentType<ProfileControls & { section?: 'servers' | 'friends'; isExiting?: boolean }>;
  ProfileMenu?: React.ComponentType<ProfileControls>;
} = {}) {
  useEffect(attachTouchMenus, []);
  const {
    state,
    dispatch,
    authReady, devicePending, setCheckedUser,
    restoredChat,
    firebaseUser,
    pendingVerificationUser,
    accountGate,
    accountRestrictions,
    observedAccountRestrictions,
    serviceStatus,
    updateRegistration,
    demoMode,
    prepareSignupHandle,
    confirmVerification,
    selectServerWhenReady,
    leaveServer,
    logout,
    retryConnection,
    notifyTyping,
    ensureUsersCached,
  } = useCovoSession(preview);
  const pending=React.useSyncExternalStore(subscribeNavigation,pendingNavigation,()=>undefined);
  const nav=pending?.uid===state.currentUserId?pending:undefined;
  const currentKey=state.activeNav==='server'?'c:'+state.activeChannelId:
    state.activeNav==='discover'?'discover':state.dmSubView==='friends'?'home':'dm:'+state.dmSubView.threadId;
  const matched=nav&&(nav.key===currentKey||nav.key==='s:'+state.activeServerId);
  useLayoutEffect(()=>{if(nav&&matched)settleNavigation(nav)},[nav,matched]);
  const sidebar:CovoState=!nav||matched?state:nav.server?
    {...state,activeNav:'server',activeServerId:nav.server,activeChannelId:nav.key.startsWith('c:')?nav.key.slice(2):nav.server}:
    {...state,activeNav:nav.key==='discover'?'discover':'dm',activeServerId:'',activeChannelId:'',
      dmSubView:nav.key.startsWith('dm:')?{threadId:nav.key.slice(3)}:'friends'};
  const pushQuiet=state.users[state.currentUserId]?.status==='dnd';
  useEffect(()=>{
    if(!firebaseUser || demoMode || state.currentUserId!==firebaseUser.uid || !state.users[state.currentUserId]) return;
    const saved=savedPush(firebaseUser);
    if(!saved) return;
    const muted=[...state.mutedServerIds,...state.mutedChannelIds].sort();
    if(saved.quiet===pushQuiet && JSON.stringify(saved.muted)===JSON.stringify(muted)) return;
    const timer=setTimeout(()=>{
      const current=savedPush(firebaseUser);
      if(current) void updatePush(firebaseUser,{...current,quiet:pushQuiet,muted}).catch(()=>undefined);
    },800);
    return ()=>clearTimeout(timer);
  },[firebaseUser,demoMode,state.currentUserId,pushQuiet,state.mutedServerIds,state.mutedChannelIds]);
  const accessTime = useRestrictionTime(accountRestrictions);
  const activeLimits = Object.entries(accountRestrictions?.limits ?? {}).filter(([, until]) => until > accessTime);
  useEffect(()=>{
    if (demoMode || !hasLoginProof(firebaseUser) || state.currentUserId!==firebaseUser.uid) return;
    return watchReports(firebaseUser.uid,(value,signal)=>sendDiagnostic(firebaseUser,value,signal));
  },[demoMode,firebaseUser,state.currentUserId]);
  const chatLock = useChatLock((devicePending ?? firebaseUser)?.uid);
  const lockStorageFailed = useChatAutoLock(demoMode ? undefined : (devicePending ?? firebaseUser)?.uid, chatLock);
  useLayoutEffect(() => {
    if (firebaseUser && (lockStorageFailed || chatLock && readChatLock(firebaseUser.uid))) {
      clearAttachmentPreviews(firebaseUser);
      closeChatDeviceSession(firebaseUser);
    }
  }, [firebaseUser, chatLock, lockStorageFailed]);
  useLayoutEffect(() => {
    if (!firebaseUser) return;
    const clear = () => clearAttachmentPreviews(firebaseUser);
    const hidden = () => { if (document.hidden) clear(); };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', clear);
    return () => {
      clear();
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', clear);
    };
  }, [firebaseUser]);

  const compact = useCompactWorkspace();
  useMobileViewport();
  const [deviceControlsFor,setDeviceControlsFor]=useState<string>();
  const waitingForDevice=!!devicePending && deviceControlsFor!==devicePending?.uid && !chatLock && !lockStorageFailed && !serviceStatus?.maintenance.all;
  useLayoutEffect(() => {
    if ((!authReady || waitingForDevice) && !demoMode) return;
    const launch = document.getElementById('covo-launch');
    if (!launch) return;
    if (state.appSettings.reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      launch.remove();
      return;
    }
    launch.setAttribute('aria-hidden', 'true');
    launch.dataset.dismissed = '';
    const remove = () => launch.remove();
    launch.addEventListener('animationend', remove, { once: true });
    const timeout = window.setTimeout(remove, 350);
    return () => {
      window.clearTimeout(timeout);
      launch.removeEventListener('animationend', remove);
      remove();
    };
  }, [authReady, waitingForDevice, demoMode, state.appSettings.reduceMotion]);

  const [mobileSection, setMobileSection] = useState<MobileSection | null>('talks');
  useLayoutEffect(() => {
    if (restoredChat || serverDirectory) setMobileSection(null);
  }, [restoredChat, serverDirectory]);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const openMobile = () => setMobileSection(state.activeNav === 'server' ? 'servers' : 'talks');
  const closeMobile = () => setMobileSection(null);
  const showJoinedServer = (server: string) => {
    selectServerWhenReady?.(server);
    closeMobile();
  };
  const orderLocked = Boolean(state.serverOrderEdit);
  const showMobileWorkspace = compact && (orderLocked || mobileSection !== null && !serverDirectory);
  const workspace = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = workspace.current?.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot) return attachQuietScrollbars(root);
  }, [authReady, waitingForDevice, demoMode]);
  useLayoutEffect(() => {
    const root = workspace.current;
    if (!orderLocked || !root) return;
    const rail = root.querySelector<HTMLElement>(compact
      ? '.covo-mobile-layer [data-server-rail]' : '.covo-wide-navigation [data-server-rail]');
    const disabled: Array<{ element: HTMLElement; inert: boolean }> = [];
    for (let child = rail; child && child !== root && child.parentElement; child = child.parentElement) {
      for (const sibling of child.parentElement.children) {
        if (sibling === child || !(sibling instanceof HTMLElement)) continue;
        disabled.push({ element: sibling, inert: sibling.inert });
        sibling.inert = true;
        sibling.dataset.serverOrderMuted = '';
      }
    }
    return () => {
      for (const { element, inert } of disabled) {
        element.inert = inert;
        delete element.dataset.serverOrderMuted;
      }
    };
  }, [orderLocked, compact]);
  const dispatchFromOverlay: typeof dispatch = (action) => {
    dispatch(action);
    if (action.type === 'OPEN_DM_WITH_USER' || action.type === 'SELECT_CHANNEL' ||
        action.type === 'SELECT_SERVER' || action.type === 'SELECT_DISCOVER' ||
        action.type === 'SELECT_HOME' ||
        (action.type === 'SET_MODAL' && (action.modal?.type === 'server_settings' || action.modal?.type === 'invite'))) closeMobile();
  };
  const [profilePopout, setProfilePopout] = useState<{
    userId: string;
    rect: DOMRect;
  } | null>(null);

  const modal = state.activeModal;
  const modalSuspended = !!(modal && 'serverId' in modal
    && state.servers.some((server) => server.id === modal.serverId && (server.suspended || server.deletionJob)));
  const { rendered: animatedModal, isExiting: modalExiting } = useAnimatedValue(
    modalSuspended ? null : modal,
    145,
  );
  const renderedModal = animatedModal && 'serverId' in animatedModal
    && state.servers.some((server) => server.id === animatedModal.serverId && (server.suspended || server.deletionJob)) ? null : animatedModal;
  useEffect(() => {
    if (modalSuspended) dispatch({ type: 'SET_MODAL', modal: null });
  }, [dispatch, modalSuspended]);
  const { rendered: renderedPopout, isExiting: popoutExiting } = useAnimatedValue(
    profilePopout,
    130,
  );

  useWorkspaceZoom(state.appSettings.zoomLevel);

  // Sync theme, UI density and reduced motion on the root element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.theme);
    document.documentElement.setAttribute('data-density', state.density);
    document.documentElement.setAttribute(
      'data-reduce-motion',
      state.appSettings.reduceMotion ? 'true' : 'false',
    );
    document.documentElement.style.setProperty('--covo-message-font', state.fontSize + 'px');
    document.documentElement.style.setProperty('--covo-bottom-adjust', (state.appSettings.bottomSpacing ?? 0) + 'px');
    document.documentElement.style.setProperty('--covo-message-gap', getMessageGroupSpacing(state.appSettings) + 'px');
  }, [
    state.theme,
    state.density,
    state.appSettings.reduceMotion,
    state.appSettings.messageGroupSpacing,
    state.appSettings.bottomSpacing,
    state.fontSize,
  ]);

  // Ctrl+K / Cmd+K Quick Switcher & Escape modal close shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        dispatch({
          type: 'SET_MODAL',
          modal: state.activeModal?.type === 'quick_switcher' ? null : { type: 'quick_switcher' },
        });
        return;
      }
      if (e.key === 'Escape') {
        if (profilePopout) {
          e.preventDefault();
          setProfilePopout(null);
          return;
        }
        if (
          state.activeModal &&
          state.activeModal.type !== 'settings' &&
          state.activeModal.type !== 'server_settings'
        ) {
          e.preventDefault();
          dispatch({ type: 'SET_MODAL', modal: null });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.activeModal, profilePopout, dispatch]);


  const handleOpenProfilePopout = (userId: string, rect: DOMRect) => {
    setProfilePopout({ userId, rect });
    if (firebaseUser && !demoMode && userId !== firebaseUser.uid) void ensureUsersCached([userId], true);
  };

  if (!authReady && !demoMode) return null;
  if ((devicePending || firebaseUser) && lockStorageFailed) return <main className="covo-section m-4 space-y-3">
    <p role="alert">自動ロックの状態を保存できませんでした。この画面を閉じるか、ブラウザーの保存設定を確認して再読み込みしてください。</p>
    <button className="covo-secondary" onClick={() => window.location.reload()}>再読み込み</button>
  </main>;

  if (!accountGate?.status?.restrictions.deleting && !demoMode && serviceStatus?.maintenance.all && !/^\/control\/?$/.test(window.location.pathname)) {
    return <ServiceStatusPanel title="ただいまメンテナンス中です" status={serviceStatus} full />;
  }

  if(devicePending && !demoMode) {
    if(chatLock) return renderChatLock(devicePending,chatLock);
    return <LoginDeviceCheck key={devicePending.uid} user={devicePending} onReady={setCheckedUser} onInteractionRequired={()=>setDeviceControlsFor(devicePending.uid)} />;
  }
  if (accountGate?.status?.restrictions.deleting && !firebaseUser && !demoMode) return <main className="grid min-h-[100dvh] place-items-center p-4">
    <div className="covo-section w-full max-w-md"><AccountDeletionPanel user={accountGate.user} resume /></div>
  </main>;

  if (accountGate && !firebaseUser && !demoMode) return <RegistrationGate key={accountGate.user.uid}
    user={accountGate.user} status={accountGate.status} update={updateRegistration} />;

  if (!firebaseUser && !demoMode) {
    return (
      <>
        <AuthScreen
          pendingVerificationUser={pendingVerificationUser}
          onPrepareSignupHandle={prepareSignupHandle}
          onVerificationConfirmed={confirmVerification}
        />
        <OfflineIndicator />
      </>
    );
  }
  if (firebaseUser && !demoMode && /^\/control\/?$/.test(window.location.pathname)) {
    return <Suspense fallback={<p role="status">運営コンソールを読み込み中…</p>}>
      <PlatformConsole key={firebaseUser.uid} user={firebaseUser} />
    </Suspense>;
  }

  const openDeviceSecurity = () => dispatch({ type: 'SET_MODAL', modal: { type: 'settings', tab: 'security' } });
  const [viewRevision,refreshView]=React.useReducer((n:number)=>n+1,0);
  useEffect(()=>{
    const refresh=(e:Event)=>{
      const {key,uid}=(e as CustomEvent).detail??{};
      if(uid===state.currentUserId&&(key==='home'||key==='discover'))refreshView();
    };
    window.addEventListener('covo-tab-refresh',refresh);
    return ()=>window.removeEventListener('covo-tab-refresh',refresh);
  },[state.currentUserId]);
  const renderMainViewport = () => {
    if (nav?.preview && !matched && !compact) {
      return <ChatArea state={sidebar} dispatch={dispatch} onSelectProfilePopout={handleOpenProfilePopout}
        onRetryConnection={retryConnection} onTypingActivity={(active, roomId) => notifyTyping(roomId, active)} />;
    }
    if (serverDirectory) return <slot name="thread" />;

    if (state.activeNav === 'discover') {
      return (
        <DiscoverView key={viewRevision}
          state={state}
          dispatch={dispatch}
          onServerJoined={showJoinedServer}
          onOpenMobileMenu={compact ? openMobile : undefined}
        />
      );
    }
    if (state.activeNav === 'dm') {
      if (state.dmSubView === 'friends') {
        return <FriendsView key={viewRevision} state={state} dispatch={dispatch} onOpenMobileMenu={compact ? openMobile : undefined} />;
      }
      if (!demoMode && !isFeatureReleased(serviceStatus, 'dm')) {
        return <ServiceStatusPanel title="ダイレクトメッセージは現在利用できません" onBack={openMobile} />;
      }
      const threadId = state.dmSubView.threadId;
      const dm = state.dmThreads.find((item) => item.id === threadId);
      if (firebaseUser && !demoMode && dm) {
        if (chatLock) return renderChatLock(firebaseUser, chatLock);
        return <SecureDm enterToSend={state.appSettings.enterToSend} key={firebaseUser.uid + ':' + threadId} user={firebaseUser} peerId={dm.userId}
          thread={threadId} name={state.users[dm.userId]?.displayName ?? 'ダイレクトメッセージ'} profiles={state.users}
          legacy={state.messages[threadId]?.length ? <LegacyHistory path={'dmThreads/' + threadId + '/messages'} /> : null}
          sendRestricted={serviceStatus?.maintenance.send || serviceStatus?.maintenance.dmSend || activeLimits.some(([feature]) => feature === 'send')}
          reportingAllowed={!serviceStatus?.maintenance.reports && isFeatureReleased(serviceStatus, 'reports')}
          attachmentRestricted={serviceStatus?.maintenance.attachment || !isFeatureReleased(serviceStatus, 'attachments') || activeLimits.some(([feature]) => feature === 'attachment')}
          blocked={state.friends.some((item) => item.userId === dm.userId && item.type === 'blocked')} menu={openMobile}
          onOpenSecurity={openDeviceSecurity} />;
      }
      return (
        <ChatArea
          state={state}
          dispatch={dispatch}
          onSelectProfilePopout={handleOpenProfilePopout}
          onOpenMobileMenu={compact ? openMobile : undefined}
          onRetryConnection={retryConnection}
          onTypingActivity={(active, roomId) => notifyTyping(roomId, active)}
        />
      );
    }
    const server = state.servers.find((item) => item.id === state.activeServerId);
    const channel = server?.channels.find((item) => item.id === state.activeChannelId);
    if (firebaseUser && !demoMode && (server?.suspended || server?.deletionJob)) {
      return <main className="covo-surface flex min-w-0 flex-1 flex-col items-start gap-3 p-5">
        <button type="button" className="covo-secondary md:hidden" onClick={openMobile}>一覧に戻る</button>
        <h1 className="break-words font-semibold">{server.name}</h1>
        <p role="status">{server.deletionJob ? 'このサーバーは運営により削除処理中です。' : 'このサーバーは運営により利用停止中です。'}</p>
      </main>;
    }
    if (firebaseUser && !demoMode && server && channel && !canOpenServerChannel(server, state.currentUserId, channel)) {
      return <main className="covo-surface flex min-w-0 flex-1 flex-col items-start gap-3 p-5">
        <button type="button" className="covo-secondary md:hidden" onClick={openMobile}>一覧に戻る</button>
        <p role="status">このチャンネルの閲覧には指定のロールが必要です。</p>
      </main>;
    }
    if (firebaseUser && !demoMode && server && channel && (channel.type === 'text' || channel.type === 'announcement')) {
      if (!isFeatureReleased(serviceStatus, 'groups')) return <ServiceStatusPanel title="サーバーのチャットは現在利用できません" onBack={openMobile} />;
      if (chatLock) return renderChatLock(firebaseUser, chatLock);
      return <SecureGroupChat sessionRestrictions={{ current: observedAccountRestrictions }} enterToSend={state.appSettings.enterToSend} key={state.currentUserId + ':' + server.id + ':' + channel.id}
        sendingPaused={serviceStatus?.maintenance.send || serviceStatus?.maintenance.channelSend || activeLimits.some(([feature]) => feature === 'send')} reportingAllowed={!serviceStatus?.maintenance.reports && isFeatureReleased(serviceStatus, 'reports')}
        attachmentRestricted={serviceStatus?.maintenance.attachment || !isFeatureReleased(serviceStatus, 'attachments') || activeLimits.some(([feature]) => feature === 'attachment')}
        server={server.id} channel={channel.id} serverName={server.name} name={channel.name}
        user={firebaseUser} profiles={state.users} serverState={server}
        legacy={state.messages[channel.id]?.length ? <LegacyHistory path={'servers/' + server.id + '/channels/' + channel.id + '/messages'} /> : null}
        menu={openMobile} loadProfiles={ensureUsersCached} onOpenSecurity={openDeviceSecurity}
        onSelectThread={(id) => dispatch({ type: 'SELECT_CHANNEL', serverId: server.id, channelId: id })} />;
    }
    return (
      <ChatArea
        state={state}
        dispatch={dispatch}
        onSelectProfilePopout={handleOpenProfilePopout}
        onOpenMobileMenu={compact ? openMobile : undefined}
        onRetryConnection={retryConnection}
        onTypingActivity={(active, roomId) => notifyTyping(roomId, active)}
      />
    );
  };

  function renderChatLock(user: NonNullable<typeof firebaseUser>, marker: string) {
    return <main className="covo-surface min-w-0 flex-1 overflow-y-auto p-4">
      <button type="button" className="covo-mobile-back mb-3" onClick={openMobile}>一覧に戻る</button>
      <ChatLockPanel key={user.uid + ':' + marker} user={user} marker={marker} />
    </main>;
  }

  const modalServer =
    renderedModal && 'serverId' in renderedModal
      ? state.servers.find((s) => s.id === (renderedModal as { serverId: string }).serverId)
      : undefined;

  return (
    <div
      ref={workspace}
      data-reduce-motion={String(state.appSettings.reduceMotion)}
      data-theme={state.theme}
      style={paint(state.tint) as React.CSSProperties}
      className="covo-app-shell flex flex-col overflow-hidden"
      data-bubbles={state.appSettings.bubbleMessageMode || undefined}
      data-compact-messages={state.appSettings.compactMessageMode || undefined}
      data-directory={showMobileWorkspace || undefined}
      data-toast-above-composer={!renderedModal && !showMobileWorkspace && (state.activeNav === 'server' && !!state.activeChannelId || state.activeNav === 'dm' && typeof state.dmSubView === 'object') || undefined}
    >
      {!compact && <TitleBar state={state} dispatch={dispatch} />}
      {pushOffer}
      {serviceStatus&&<MaintenanceSummary uid={state.currentUserId} features={[
       'inbox','serverCreate','joining','reports','folders','mute','typing','visibility','invitePreview','inviteDecline','friendRemove',
       ...(state.activeNav==='server'?['channels','events','overview','audit','roles','nickname','readServer','invitations','memberAdmin','destroy','leave'] as const:
         ['friendRequests','friendAccept','decline','invitations'] as const)
      ]}/>}
      {!demoMode && serviceStatus?.notice && <ServiceAnnouncement key={firebaseUser?.uid + ':' + serviceStatus.revision} status={serviceStatus} />}
      {!demoMode && serviceStatus?.maintenance.send && <p role="status" className="px-4 py-2 text-sm">メンテナンスのため送信を停止しています。</p>}
      {!demoMode && (accountRestrictions?.warning || activeLimits.length > 0) && <div role="status"
        className="max-h-24 shrink-0 space-y-1 overflow-y-auto whitespace-pre-wrap break-words border-b border-[var(--dc-border-subtle)] bg-[var(--dc-bg-secondary)] px-4 py-2 text-sm">
        {accountRestrictions?.warning && <p>運営からのお知らせ　{accountRestrictions.warning}</p>}
        {activeLimits.length > 0 && <p>利用制限中　{activeLimits.map(([feature]) => restrictedFeatures[feature as RestrictedFeature]).join('、')}</p>}
      </div>}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!compact && (
          <div className="covo-wide-navigation relative flex min-h-0 shrink-0">
            <ServerRail state={sidebar} dispatch={dispatch} />
            <ChannelSidebar state={sidebar} dispatch={dispatch} onSelectProfilePopout={handleOpenProfilePopout}
              onLeaveServer={serverId=>dispatch({type:'SET_MODAL',modal:{type:'confirm_leave',serverId}})} />
            <UserDock state={state} dispatch={dispatch} />
          </div>
        )}
        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className="covo-conversation flex min-h-0 min-w-0 flex-1"
            inert={showMobileWorkspace || undefined}
            onTouchStart={(event) => {
              const touch = event.touches[0];
              touchStart.current = compact && event.touches.length === 1 && touch.clientX > 20 && touch.clientX <= 48
                ? { x: touch.clientX, y: touch.clientY } : null;
            }}
            onTouchCancel={() => { touchStart.current = null; }}
            onTouchEnd={(event) => {
              const start = touchStart.current;
              touchStart.current = null;
              if (!start || event.touches.length) return;
              const touch = event.changedTouches[0];
              if (touch.clientX - start.x > 82 && Math.abs(touch.clientY - start.y) < 36) openMobile();
            }}>
            {renderMainViewport()}
          </div>
          {compact && (
            <div className="covo-mobile-layer" data-open={showMobileWorkspace}
              inert={!showMobileWorkspace || undefined}>
              <MobileWorkspace section={mobileSection ?? (state.activeNav === 'server' ? 'servers' : 'talks')}
                state={state} dispatch={dispatchFromOverlay} onSection={setMobileSection}
                canReturn={state.activeNav !== 'dm' || state.dmSubView !== 'friends'}
                onClose={closeMobile} onProfile={handleOpenProfilePopout} onLeaveServer={serverId=>dispatch({type:'SET_MODAL',modal:{type:'confirm_leave',serverId}})} />
            </div>
          )}
        </div>
      </div>

      {/* Modals & Overlays */}
      {renderedModal?.type === 'settings' && (
        <UserSettingsModal
          state={state}
          dispatch={dispatch}
          initialTab={renderedModal.tab}
          firebaseUser={firebaseUser}
          onLogout={logout}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'quick_switcher' && (
        <QuickSwitcherModal state={state} dispatch={dispatchFromOverlay} isExiting={modalExiting} />
      )}

      {renderedModal?.type === 'create_server' && (serviceStatus?.maintenance.serverCreate
        ? <div role="dialog" aria-modal="true" aria-label="サーバーの新規作成" className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4">
          <div className="covo-section w-full max-w-md space-y-4">
            <p role="status">サーバーの新規作成はメンテナンス中です。</p>
            <button type="button" autoFocus className="covo-secondary min-h-11"
              onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}>閉じる</button>
          </div>
        </div>
        : <CreateServerModal
          allowIcon={preview}
          state={state}
          dispatch={dispatch}
          onServerJoined={showJoinedServer}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'create_channel' && (
        <CreateChannelModal
          serverId={renderedModal.serverId}
          categoryId={renderedModal.categoryId}
          appMode={state.appMode}
          dispatch={dispatch}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'invite' && (
        <InviteModal
          state={state}
          server={modalServer}
          channelName={renderedModal.channelName}
          dispatch={dispatch}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'user_search' && (
        <UserSearchModal state={state} dispatch={dispatchFromOverlay} isExiting={modalExiting} />
      )}

      {renderedModal?.type === 'invite_preview' && (
        <InvitePreviewModal
          code={renderedModal.code}
          state={state}
          dispatch={dispatch}
          onServerJoined={showJoinedServer}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'server_settings' && modalServer && (
        <ServerSettingsModal
          state={state}
          server={modalServer}
          initialTab={renderedModal.tab}
          dispatch={dispatch}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'edit_channel' &&
        modalServer &&
        (() => {
          const targetCh = modalServer.channels.find((c) => c.id === renderedModal.channelId);
          return targetCh ? (
            <EditChannelModal
              server={modalServer}
              channel={targetCh}
              dispatch={dispatch}
              isExiting={modalExiting}
            />
          ) : null;
        })()}

      {renderedModal?.type === 'server_events' && modalServer && (
        <ServerEventsModal
          server={modalServer}
          state={state}
          dispatch={dispatch}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'server_nickname' && modalServer && (
        <ServerNicknameModal
          server={modalServer}
          currentNickname={state.users[state.currentUserId]?.serverNicknames?.[modalServer.id] ?? ''}
          fallbackDisplayName={state.users[state.currentUserId]?.displayName ?? 'ユーザー'}
          dispatch={dispatch}
          isExiting={modalExiting}
        />
      )}

      {renderedModal?.type === 'confirm_delete_message' && (
        <div
          className={`${
            modalExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
          } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
          onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="メッセージの削除確認"
            onMouseDown={(e) => e.stopPropagation()}
            className={`${
              modalExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
            } dc-floating-surface w-full max-w-md rounded-xl border p-6 space-y-4`}
          >
            <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
              メッセージを削除しますか？
            </h2>
            <p className="text-xs text-[var(--dc-text-muted)] leading-relaxed">
              {renderedModal.authorName} さんのメッセージを削除します。この操作は元に戻せません。
            </p>
            <div
              className="p-3 rounded-lg border text-xs text-[var(--dc-text-secondary)] max-h-28 overflow-y-auto dc-scroll break-words"
              style={{
                backgroundColor: 'var(--dc-bg-elevated)',
                borderColor: 'var(--dc-border-subtle)',
              }}
            >
              {renderedModal.preview || '（メッセージ内容）'}
            </div>
            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch({
                    type: 'DELETE_MESSAGE',
                    channelId: renderedModal.channelId,
                    messageId: renderedModal.messageId,
                  });
                  dispatch({ type: 'SET_MODAL', modal: null });
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white transition-colors cursor-pointer"
              >
                削除する
              </button>
            </div>
          </div>
        </div>
      )}

      {renderedModal?.type==='confirm_leave'&&<div className={`${modalExiting?'animate-dc-backdrop-out':'animate-dc-backdrop'} covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
        onMouseDown={()=>dispatch({type:'SET_MODAL',modal:null})}>
        <div role="alertdialog" aria-modal="true" aria-label="サーバーから脱退" onMouseDown={e=>e.stopPropagation()}
          className={`${modalExiting?'animate-dc-modal-out':'animate-dc-modal'} dc-floating-surface w-full max-w-sm rounded-xl border p-6 space-y-4`}>
          <h2 className="font-bold break-words">「{state.servers.find(s=>s.id===renderedModal.serverId)?.name}」から脱退しますか？</h2>
          <p className="text-sm text-[var(--dc-text-secondary)]">再参加には新しい招待が必要です。再参加しても、以前のメッセージは読めません。</p>
          <div className="flex justify-end gap-3">
            <button autoFocus className="covo-secondary" onClick={()=>dispatch({type:'SET_MODAL',modal:null})}>キャンセル</button>
            <button disabled={modalExiting} className="rounded-lg bg-[#bc3344] px-4 py-2 text-white font-bold" onClick={()=>{dispatch({type:'SET_MODAL',modal:null});leaveServer?.(renderedModal.serverId)}}>脱退する</button>
          </div>
        </div>
      </div>}
      {renderedModal?.type === 'confirm_kick_member' && (
        <div
          className={`${
            modalExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
          } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
          onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="メンバーのキック確認"
            onMouseDown={(e) => e.stopPropagation()}
            className={`${
              modalExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
            } dc-floating-surface w-full max-w-sm rounded-xl border p-6 space-y-4`}
          >
            <h2 className="text-base font-bold text-[var(--dc-text-primary)]">
              {renderedModal.displayName} をキックしますか？
            </h2>
            <p className="text-xs text-[var(--dc-text-muted)] leading-relaxed">
              対象メンバーをこのサーバーから退出させます。招待リンクから再参加することは可能です。
            </p>
            <div className="flex justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-[var(--dc-text-secondary)] hover:underline cursor-pointer"
              >
                キャンセル
              </button>
              <button
                type="button"
                onClick={() => {
                  dispatch({
                    type: 'KICK_MEMBER',
                    serverId: renderedModal.serverId,
                    userId: renderedModal.userId,
                  });
                  dispatch({ type: 'SET_MODAL', modal: null });
                }}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#F23F42] hover:bg-[#D93639] text-white transition-colors cursor-pointer"
              >
                キックする
              </button>
            </div>
          </div>
        </div>
      )}

      {renderedModal?.type === 'server_info' && modalServer && (
        <div
          className={`${
            modalExiting ? 'animate-dc-backdrop-out' : 'animate-dc-backdrop'
          } covo-dialog-backdrop fixed inset-0 z-50 bg-black/65 flex items-center justify-center px-4`}
          onMouseDown={() => dispatch({ type: 'SET_MODAL', modal: null })}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="サーバー概要"
            onMouseDown={(e) => e.stopPropagation()}
            className={`${
              modalExiting ? 'animate-dc-modal-out' : 'animate-dc-modal'
            } dc-floating-surface w-full max-w-md rounded-xl border p-6 space-y-3`}
          >
            <h2 className="text-lg font-bold text-[var(--dc-text-primary)]">
              {modalServer.name}
            </h2>
            <p className="text-xs text-[var(--dc-text-secondary)] leading-relaxed">
              {modalServer.description || 'Covo サーバー'}
            </p>
            <div className="text-xs text-[var(--dc-text-muted)] tabular-nums">
              メンバー数: {modalServer.memberIds.length}人 · チャンネル数: {modalServer.channels.length}
            </div>
            <div className="pt-2 flex justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  dispatch({
                    type: 'SET_MODAL',
                    modal: { type: 'server_settings', serverId: modalServer.id, tab: 'overview' },
                  })
                }
                className="px-4 py-1.5 rounded-md text-xs font-semibold border border-[var(--dc-border-strong)] hover:bg-[var(--dc-bg-modifier-hover)] text-[var(--dc-text-primary)] transition-colors cursor-pointer"
              >
                サーバー設定を開く
              </button>
              <button
                type="button"
                onClick={() => dispatch({ type: 'SET_MODAL', modal: null })}
                className="px-4 py-1.5 rounded-md text-xs font-semibold bg-[var(--dc-brand)] hover:bg-[var(--dc-brand-hover)] text-white transition-colors cursor-pointer"
              >
                閉じる
              </button>
            </div>
          </div>
        </div>
      )}

      {FullProfile && renderedModal?.type === 'full_profile' && state.users[renderedModal.userId] && (
        <FullProfile key={renderedModal.userId} user={state.users[renderedModal.userId]} state={state}
          section={renderedModal.section} dispatch={dispatchFromOverlay} isExiting={modalExiting}
          onClose={() => dispatch({ type: 'SET_MODAL', modal: null })} />
      )}

      {renderedPopout && (
        <UserProfilePopout
          userId={renderedPopout.userId}
          rect={renderedPopout.rect}
          state={state}
          dispatch={dispatchFromOverlay}
          onClose={() => setProfilePopout(null)}
          isExiting={popoutExiting}
          ProfileMenu={ProfileMenu}
        />
      )}

      <ContextMenu state={state} dispatch={dispatchFromOverlay} />
      <OfflineIndicator />

      <AppNotifications key={state.currentUserId} state={state} dispatch={dispatchFromOverlay} />
    </div>
  );
}
