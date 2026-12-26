import { useCallback, useLayoutEffect, useRef, useState, type Dispatch } from 'react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import { canOpenServerChannel } from '../utils/covoModel';
import { readChatLocation, saveChatLocation, type ChatLocation } from '../utils/localChatState';

export function useLastChat(namespace: string, uid: string | undefined, state: CovoState, dispatch: Dispatch<CovoAction>,
  { dm, groups, blocksReady }: { dm: boolean; groups: boolean; blocksReady: boolean },
  checkingUid?: string) {
  const [pending, setPending] = useState<{ uid: string; target: ChatLocation }>();
  const [restoredFor, setRestoredFor] = useState<string>();
  const cancelled = useRef(false);
  const previous = useRef('');

  // Snapshot only the saved destination while the device gate is visible.
  // A faster tab can change localStorage during verification. Its next room
  // must not become a transient history subscription in this tab.
  const restoreUid = uid ?? checkingUid;
  useLayoutEffect(() => {
    cancelled.current = false;
    previous.current = '';
    setRestoredFor(undefined);
    const target = restoreUid && readChatLocation(namespace, restoreUid);
    setPending(restoreUid && target ? { uid: restoreUid, target } : undefined);
  }, [namespace, restoreUid]);

  const target = uid && pending?.uid === uid ? pending.target : undefined;
  const candidate = target?.kind === 'server' ? state.servers.find(server => server.id === target.server) : undefined;
  const channel = target?.kind === 'server' ? candidate?.channels.find(room => room.id === target.channel) : undefined;
  const waitingForRoles = uid && groups && candidate?.ownerId && channel && !candidate.suspended && !candidate.deletionJob
    && !canOpenServerChannel(candidate, uid, channel) && !candidate.memberWatchFailed && !candidate.memberDetailsReady
    ? candidate.id : '';

  useLayoutEffect(() => {
    if (!uid || cancelled.current || !target || state.activeNav !== 'dm' || state.dmSubView !== 'friends') return;
    if (target.kind === 'dm') {
      if (!dm || !blocksReady) return;
      const thread = state.dmThreads.find(item => item.id === target.thread);
      if (!thread) return;
      if (state.friends.some(item => item.userId === thread.userId && item.type === 'blocked')) {
        setPending(undefined);
        return;
      }
    } else {
      if (!groups || !candidate?.ownerId || !channel) return;
      if (waitingForRoles) return;
      if (candidate.suspended || candidate.deletionJob || channel.type === 'voice'
        || !canOpenServerChannel(candidate, uid, channel)) {
        setPending(undefined);
        return;
      }
    }
    dispatch({ type: 'RESTORE_CHAT', location: target });
    setPending(undefined);
    setRestoredFor(uid);
  }, [uid, target, candidate, channel, state, dm, groups, blocksReady, waitingForRoles, dispatch]);

  const selectedThread = state.activeNav === 'dm' && typeof state.dmSubView === 'object' ? state.dmSubView.threadId : '';
  const selectedServer = state.activeNav === 'server' && !state.voiceChannelViewOpen ? state.activeServerId : '';
  const selectedChannel = selectedServer ? state.activeChannelId : '';
  useLayoutEffect(() => {
    if (!uid) return;
    const selection = JSON.stringify([state.activeNav, selectedThread, selectedServer, selectedChannel]);
    if (selection === previous.current) return;
    const prior = previous.current;
    previous.current = selection;
    if (selectedThread) saveChatLocation(namespace, uid, { kind: 'dm', thread: selectedThread });
    else if (selectedServer && selectedChannel) {
      saveChatLocation(namespace, uid, { kind: 'server', server: selectedServer, channel: selectedChannel });
    } else if (prior && (state.activeNav === 'dm' || state.activeNav === 'discover')) saveChatLocation(namespace, uid);
  }, [uid, namespace, state.activeNav, selectedThread, selectedServer, selectedChannel]);

  const cancelRestore = useCallback(() => {
    cancelled.current = true;
    setPending(undefined);
  }, []);

  return { restored: !!uid && restoredFor === uid, waitingForRoles, cancelRestore };
}
