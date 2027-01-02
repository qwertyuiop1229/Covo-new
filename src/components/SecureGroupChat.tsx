import { LegacyChannelExport } from './LegacyChannelExport';
import { exportLegacyChannel } from '../crypto/legacyChannelExport';
import type { AccountRestrictions } from '../types/accountAccess';
import { watchGroupSignal } from '../services/groupSignal';
import { ServerExpressionText } from './ServerExpressions';
import { acknowledgeVisible } from '../services/pushService';
import { useReadReceipts } from '../hooks/useReadReceipts';
import { ReadReceipt } from './ReadReceipt';
import {HistoryTransfer} from './HistoryTransfer';
import {historyTransfer} from '../services/historyTransfer';
import type { BackupKey } from '../crypto/historyBackup';
import type {DeviceLifecycle} from '../crypto/deviceLifecycle';
import { SecureMessageControls, SecurePins, SecureReactions, SecureReplyDraft, SecureReplyLink } from './SecureMessageControls';
import { decodeSecureMessageAction, encodeSecureMessageAction, readSecureMessageActions, replyTextLimit } from '../utils/secureMessageActions';
import { canModerateServerMember, canOpenServerChannel } from '../utils/covoModel';
import { updateServerAdministration } from '../services/serverAdminClient';
import { ChatEmojiPicker, ChatEmojiText, EmojiComposer, focusChatComposer, insertChatEmoji } from './ChatEmojiPicker';
import { submitOnComposerEnter } from '../utils/chatComposer';
import { ChatTimeline, type TimelineHandle } from './ChatTimeline';
import { SecureMessageSearch } from './SecureMessageSearch';
import { AvatarWithStatus } from './AvatarWithStatus';
import type { User as CovoProfile, Server } from '../types/covo';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { collection, documentId, query, where, limit, doc, getDocFromServer, onSnapshot, type DocumentData, type Firestore } from 'firebase/firestore';
import { SendHorizontal, Hash, LockKeyhole, ArrowLeft, ShieldOff, UsersRound, MessageSquareMore } from 'lucide-react';
import { auth, firebaseConfig } from '../firebase';
import { openDeviceVaultStore } from '../crypto/deviceStore';
import { MLS_SEND_QUEUE_LIMIT, openMlsRoom, type LiveSignal } from '../crypto/mlsRoomClient';
import { MLS_LIMIT, removed, canAddMlsDevice, type MlsLine, type MlsView } from '../crypto/mlsGroup';
import { clearSessionDeviceKeys, forgetGroupConnection, lifecycleConfigured, openActiveDmConnection, openSessionDeviceKeys } from '../services/deviceLifecycleClient';
import { groupSyncRetryDelay, nextGroupSyncDelay } from '../utils/groupSync';
import { createMlsTransport, MlsTransportError } from '../services/mlsTransport';
import { ChatDeviceGate, deviceAccessMessage } from './ChatDeviceGate';
import { rememberedDeviceStore } from '../crypto/rememberedDevice';
import { readChatLock } from '../security/chatLock';
import { useLocalChatDraft } from '../hooks/useLocalChatDraft';
import { AttachmentBatchDraft, AttachmentBatchPicker } from './DmAttachmentDraft';
import { DmAttachmentCard } from './DmAttachmentCard';
import { clearChatAttachmentPreviews, useAttachmentPreviewCache } from '../hooks/useAttachmentPreviewCache';
import { parseAttachments, type DmAttachment } from '../crypto/dmAttachment';
import { useAttachmentComposer } from '../hooks/useAttachmentComposer';
import { attachmentUploadEnabled, AttachmentUnavailable, groupAttachmentClient } from '../services/dmAttachmentClient';

type Client = Awaited<ReturnType<typeof openMlsRoom>>;
type Snapshot = NonNullable<Awaited<ReturnType<Client['sync']>>>;
const namespace = `${firebaseConfig.projectId}-${firebaseConfig.firestoreDatabaseId ?? '(default)'}`;
const emptyOutgoing = { waiting: [], uncertain: undefined };

interface Props {
  server: string;
  channel: string;
  serverName: string;
  name: string;
  user: User;
  profiles: Record<string, CovoProfile>;
  serverState: Server;
  legacy: React.ReactNode;
  menu: () => void;
  enterToSend?: boolean;
  sendingPaused?: boolean;
  sessionRestrictions?: { current: AccountRestrictions | null | undefined };
  attachmentRestricted?: boolean;
  reportingAllowed?: boolean;
  onSelectThread?: (id: string) => void;
  onOpenSecurity?: () => void;
  loadProfiles: (uids: string[]) => Promise<void>;
}

export function SecureGroupChat({ server, channel, serverName, name, user, profiles, serverState, legacy, menu, loadProfiles, enterToSend = true, sendingPaused = false, attachmentRestricted = false, reportingAllowed = true, sessionRestrictions, onSelectThread, onOpenSecurity }: Props) {
  const messagePrefix = useId();
  const active = useRef<Client | null>(null);
  const mounted = useRef(true);
  const manualOperation = useRef(false);
  const backgroundSync = useRef<Promise<Snapshot | undefined> | undefined>(undefined);
  const latest = useRef<HTMLDivElement>(null);
  const timeline = useRef<TimelineHandle>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const messageInput = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const draining = useRef(false);
  // Only an offline event suspends the queue. A successful sync also proves connectivity.
  const offlineForSend = useRef(false);
  const postingPaused = useRef(sendingPaused);
  const interrupted = useRef(false);
  useLayoutEffect(() => {
    postingPaused.current = sendingPaused;
    if (sendingPaused) interrupted.current = false;
  }, [sendingPaused]);
  const paused = useRef(false);
  const queueFailure = useRef<{ id: string; message: string }>(undefined);
  const resumeAfterRotation = useRef(false);
  const queuedVersion = useRef(0);
  const resumeQueue = useRef<() => void>(undefined);
  const [savingText, setSavingText] = useState(false);
  const [queueSending, setQueueSending] = useState(false);
  const [outgoing, setOutgoing] = useState<Awaited<ReturnType<Client['outgoing']>>>(emptyOutgoing);
  const [deviceSession, setDeviceSession] = useState<{ database: Firestore; id: string; agreement:CryptoKey; deviceUser: User; backupKey: BackupKey } | null>(null);
  const attachments = useMemo(() => groupAttachmentClient(user, deviceSession?.deviceUser, server, channel),
    [user, deviceSession?.deviceUser, server, channel]);
  // One pending wake-up is enough while a send or another sync holds the session.
  const deferredSync = useRef<(() => void) | undefined>(undefined);
  function flushDeferredSync() {
    if (manualOperation.current || backgroundSync.current || !deferredSync.current) return false;
    const wake = deferredSync.current;
    deferredSync.current = undefined;
    wake();
    return true;
  }
  const wakeSync = useRef<(() => void) | null>(null);
  const rotationRank = useRef(0);
  const accountObservation = useRef<(value: AccountRestrictions | null | undefined) => void>(undefined);
  const latestAccountObservation = useRef(sessionRestrictions?.current);
  const sharedAccountWatch = sessionRestrictions !== undefined;
  useEffect(() => {
    latestAccountObservation.current = sessionRestrictions?.current;
    accountObservation.current?.(sessionRestrictions?.current);
  }, [sessionRestrictions?.current]);
  const lastRoom = useRef<{ seq: number; revision: number } | undefined>(undefined);
  const roomExists = useRef(false);
  const [view, setView] = useState<MlsView | null>(null);
  const [ready, setReady] = useState(false);
  const [connectionLost, setConnectionLost] = useState(false);
  const [lines, setLines] = useState<MlsLine[]>([]);
  const [moderated, setModerated] = useState<string[]>([]);
  const [replyId, setReplyId] = useState<string>();
  const [removing, setRemoving] = useState<string>();
  const [optimisticReaction, setOptimisticReaction] = useState<MlsLine>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pausedByService, setPausedByService] = useState(false);
  const [members, setMembers] = useState(false);
  const [threadList, setThreadList] = useState(false);
  const [confirmation, setConfirmation] = useState<{ label: string; execute: () => Promise<void> } | null>(null);
  const unlocked = deviceSession !== null;
  const room = view?.room;
  const membership = !room?.closed && room?.roster.find((entry) => entry.uid === user?.uid && entry.device===deviceSession?.id && !removed(room,entry));
  const full = Boolean(room && !room.closed && deviceSession && !canAddMlsDevice(room,user.uid,deviceSession.id));
  const queued = !room?.closed && room?.joins.some((entry) => entry.uid === user?.uid && entry.device===deviceSession?.id);
  const participants=[...new Map((room?.roster??[]).filter(p=>!removed(room!,p)).map(p=>[p.uid,p])).values()];
  const waitingUsers=[...new Map((room?.joins??[]).filter(p=>!participants.some(m=>m.uid===p.uid)).map(p=>[p.uid,p])).values()];
  const rotating = Boolean(room && !room.closed && (room.removals.length || room.joins.length));
  const receipts = useReadReceipts(lifecycleConfigured && ready && !!membership && !connectionLost && !rotating
    ? deviceSession?.database : undefined, 'servers/' + server + '/channels/' + channel + '/mls/state/readReceipts', user.uid, participants.map(person => person.uid));
  const interactions = useMemo(() => readSecureMessageActions(ready ? lines : [], (line) => line.author,
    removing ? [...moderated, removing] : moderated, optimisticReaction), [ready, lines, moderated, removing, optimisticReaction]);
  const visibleLines = useMemo(() => interactions.messages.map(line => {
    const files = parseAttachments(line.text);
    return { ...line, files, text: files.length ? files.map(file => file.name).join('、') : line.text };
  }), [interactions]);
  const maySend = Boolean(!sendingPaused && ready && view?.canSend && membership && !rotating && !room?.closed && !connectionLost);
  const mayModerate = ready && !connectionLost && view?.canModerate === true;
  const previewCache = useAttachmentPreviewCache(user, 'server/' + server + '/' + channel, ready && !!membership && !connectionLost);
  useEffect(() => {
    if (!previewCache || !interactions.removed.size) return;
    for (const line of lines) if (interactions.removed.has(line.id)) {
      for (const file of parseAttachments(line.text)) previewCache.evict(file);
    }
  }, [previewCache, interactions.removed, lines]);
  const [draft, setDraft, draftStorageFailed] = useLocalChatDraft(namespace, user.uid, 'server/' + server + '/' + channel,
    Boolean(membership && deviceSession));
  const mayAttach = attachmentUploadEnabled && !attachmentRestricted && maySend;
  const fileDraft = useAttachmentComposer(mayAttach, setError);

  const rosterUids = room ? [...new Set([...room.roster, ...room.joins].map(entry=>entry.uid))].join(',') : '';
  const hasOtherDevices = !room?.closed && [...(room?.roster ?? []), ...(room?.joins ?? [])].some((entry) => entry.uid !== user.uid);
  const hasPendingJoin = Boolean(!room?.closed && room?.joins.length);
  const visitor = Boolean(room && !room.closed && !membership && !queued && !full && !room.removals.includes(user.uid) && !participants.some(p=>p.uid===user.uid));
  const needsReconciliation = Boolean((membership && hasOtherDevices) || queued || (hasPendingJoin && full));
  // Pending joins can expire without a write. Other device switches always
  // publish a replacement Olm bundle in the lifecycle transaction.
  const peerKey = membership && hasOtherDevices && !hasPendingJoin
    ? JSON.stringify(participants.filter((p) => p.uid !== user.uid).map((p) => p.uid).sort()) : '';
  // The server list only monitors the first 50 members. Fill gaps for
  // participants in this room without subscribing to the entire server.
  const missingKey = peerKey ? JSON.stringify(participants.map((p) => p.uid)
    .filter((uid) => serverState.memberWatchFailed || !serverState.memberIds.includes(uid)).sort()) : '';
  const lastServerState = useRef(serverState);
  useEffect(() => {
    const previous = lastServerState.current;
    lastServerState.current = serverState;
    if (!deviceSession || previous === serverState) return;
    const relevantMembers = [user.uid, ...rosterUids.split(',').filter(Boolean)];
    const membershipChanged = relevantMembers.some((uid) => previous.memberIds.includes(uid) !== serverState.memberIds.includes(uid)
      || previous.memberJoinedAt?.[uid] !== serverState.memberJoinedAt?.[uid]);
    const permissionsChanged = JSON.stringify(previous.memberPermissions?.[user.uid]) !== JSON.stringify(serverState.memberPermissions?.[user.uid]);
    const oldChannel = previous.channels.find((item) => item.id === channel);
    const nextChannel = serverState.channels.find((item) => item.id === channel);
    const accessChanged = Boolean(oldChannel) !== Boolean(nextChannel) || (oldChannel && nextChannel && relevantMembers.some((uid) =>
      canOpenServerChannel(previous, uid, oldChannel) !== canOpenServerChannel(serverState, uid, nextChannel)));
    if (previous.ownerId !== serverState.ownerId || membershipChanged || permissionsChanged || accessChanged
      || previous.memberTimeouts?.[user.uid] !== serverState.memberTimeouts?.[user.uid]) wakeSync.current?.();
  }, [channel, deviceSession, rosterUids, serverState, user.uid]);

  const timeoutUntil = serverState.memberTimeouts?.[user.uid] ?? 0;
  useEffect(() => {
    const remaining = timeoutUntil - Date.now();
    if (!deviceSession || remaining <= 0) return;
    const timer = window.setTimeout(() => { if (!document.hidden) wakeSync.current?.(); }, remaining + 30);
    return () => window.clearTimeout(timer);
  }, [timeoutUntil, deviceSession]);

  useEffect(() => {
    if (rosterUids) void loadProfiles(rosterUids.split(','));
  }, [loadProfiles, rosterUids]);

  const lastQueued = outgoing.waiting.at(-1)?.id;
  useLayoutEffect(() => {
    if (lastQueued) {
      if (timeline.current) timeline.current.latest();
      else latest.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [lastQueued]);

  function show(result?: Snapshot) {
    if (!mounted.current || !active.current || readChatLock(user.uid)) return;
    if (!result || result.view.room?.closed) {
      setMembers(false);
      setConfirmation(null);
      setReplyId(undefined);
    }
    if (!result) { setReady(false); setView(null); setOutgoing(emptyOutgoing); return; }
    const room = result.view.room;
    roomExists.current = Boolean(room);
    rotationRank.current = room?.roster.findIndex(m=>m.uid===user.uid && m.device===deviceSession?.id) ?? -1;
    const moderationCurrent = (result.local.moderationCursor ?? 0) === (room?.moderationSeq ?? 0);
    const caughtUp = !room?.closed && Boolean(result.local.state) && result.local.cursor === room?.seq && moderationCurrent;
    lastRoom.current = room && (!result.local.state || (result.local.cursor === room.seq && moderationCurrent))
      ? { seq: room.seq, revision: room.revision } : undefined;
    setView(result.view);
    setLines(result.local.lines);
    setModerated(result.local.removedIds ?? []);
    setOutgoing({ waiting: result.local.waiting ?? [], uncertain: result.local.pending?.line?.id });
    setReady(caughtUp);
    const failure = queueFailure.current;
    if (failure && result.local.lines.some((line) => line.id === failure.id && line.author === user.uid)) {
      queueFailure.current = undefined;
      paused.current = false;
      setError((current) => current === failure.message ? '' : current);
      if (caughtUp && result.local.waiting?.length && result.view.canSend && room && !room.closed && !room.joins.length && !room.removals.length) {
        resumeQueue.current?.();
      }
    }
    if (result.conflict) setError('投稿を確定できませんでした。チャンネルの状態を更新しました。');
    setConnectionLost(false);
  }

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; active.current?.close(); };
  }, []);

  useEffect(() => {
    if (!deviceSession) return;
    const { database, id } = deviceSession;
    const signalRef = doc(database, 'servers', server, 'channels', channel, 'mls', 'signal');
    let live = true;
    let signalAvailable = false;
    let signalDenied = false;
    let accessDenied = false;
    let queuedSignal: LiveSignal | undefined;
    let deviceAvailable = false;
    let offline = offlineForSend.current || !navigator.onLine;
    let failures = 0;
    let retryAt = 0;
    let deviceState: string | undefined;
    let pending = false;
    let timer: number | undefined;
    let stopSignal: (() => void) | undefined;
    let stopDevice: (() => void) | undefined;
    let deviceWatchTimer: number | undefined;
    let reconnect = false;
    const peerIds: string[] = peerKey ? JSON.parse(peerKey) : [];
    const outsideList: string[] = missingKey ? JSON.parse(missingKey) : [];
    const observed = new Map<string, string | undefined>();
    const stops: Array<() => void> = [];
    let limitTimer: number | undefined;
    const covered = () => peerIds.length > 0 && observed.size === peerIds.length + outsideList.length + 2;
    function stopObservers() {
      window.clearTimeout(limitTimer);
      for (const stop of stops.splice(0)) stop();
      observed.clear();
    }

    function signalPending() {
      const last = lastRoom.current;
      return queuedSignal !== undefined && (!last || queuedSignal.seq > last.seq || queuedSignal.revision > last.revision);
    }

    function schedule(delay: number, signalOnly = false) {
      window.clearTimeout(timer);
      if (live && !document.hidden && !offline) timer = window.setTimeout(() => void sync(signalOnly), delay);
    }

    function scheduleFallback() {
      if (!pending && failures) { schedule(Math.max(0, retryAt - Date.now())); return; }
      // A device outside the roster cannot receive the encrypted head. A join
      // starts a new subscription. Do not poll the denied document while idle.
      if (signalDenied && !membership && !queued && !pending) {
        window.clearTimeout(timer);
        return;
      }
      const fromSignal = !pending && signalPending();
      const delay = nextGroupSyncDelay({ pending: pending || fromSignal, signalAvailable, deviceAvailable,
        needsReconciliation: needsReconciliation && !covered() });
      if (delay === undefined) window.clearTimeout(timer);
      else {
        // On foreground return the routine check and listener startup otherwise
        // race at 15s. Allow the first snapshots to trigger the single catch-up.
        // Never delay signals, reconnects, retry deadlines or queued work.
        const starting = delay === 15_000 && deviceWatchTimer !== undefined && peerIds.length > 0;
        schedule(starting ? delay + 1000 : delay, fromSignal);
      }
    }

    function denyAccess(servicePaused = false) {
      accessDenied = true;
      live = false;
      forgetGroupConnection(user);
      clearSessionDeviceKeys(user);
      active.current?.close();
      active.current = null;
      setReady(false);
      setConnectionLost(false);
      setLines([]);
      setOutgoing(emptyOutgoing);
      setView(null);
      setMembers(false);
      setConfirmation(null);
      setReplyId(undefined);
      setOptimisticReaction(undefined);
      setRemoving(undefined);
      setDeviceSession(null);
      setPausedByService(servicePaused);
      setError(servicePaused ? '運用設定によりこのチャンネルは現在利用できません。' : 'この端末からチャンネルにアクセスできません。');
    }

    async function sync(signalOnly: boolean) {
      if (!live || document.hidden || offline) return;
      if (signalOnly && !pending && !signalPending()) { scheduleFallback(); return; }
      if (manualOperation.current || backgroundSync.current) {
        deferredSync.current = () => schedule(0, signalOnly && !pending);
        return;
      }
      if (readChatLock(user.uid) || auth.currentUser !== user) return;
      const delivery = signalOnly && !pending && !reconnect && !failures && signalAvailable ? queuedSignal : undefined;
      pending = false;
      queuedSignal = undefined;
      const operation = active.current?.sync(true, delivery);
      if (!operation) return;
      backgroundSync.current = operation;
      try {
        const result = await operation;
        failures = 0;
        if (live && !document.hidden && !offline) {
          offlineForSend.current = false;
          show(result);
          const room = result?.view.room;
          if (result?.local.state && room && !room.closed) {
            const historyBehind = result.local.cursor < room.seq;
            const moderationBehind = (result.local.moderationCursor ?? 0) < (room.moderationSeq ?? 0);
            if ((historyBehind && result.view.events.length) || moderationBehind) pending = true;
            // Keep the wake-up until both streams have reached the same snapshot.
            if (!historyBehind && !moderationBehind && (reconnect || resumeAfterRotation.current || interrupted.current)
              && result.view.canSend && !room.joins.length && !room.removals.length) {
              reconnect = false;
              interrupted.current = false;
              resumeAfterRotation.current = false;
              if (result.local.waiting?.length || result.local.pending?.line) resumeQueue.current?.();
            }
          }
        }
      } catch (reason) {
        if (!live) return;
        const servicePaused = reason instanceof MlsTransportError
          && (reason.code === 'service-maintenance' || reason.code === 'service-feature-unavailable');
        if (reason instanceof MlsTransportError && (servicePaused || reason.status === 401 || reason.status === 403)) {
          denyAccess(servicePaused);
        } else {
          retryAt = Date.now() + groupSyncRetryDelay(++failures, signalAvailable);
          if (!navigator.onLine) onOffline();
          if (!(reason instanceof MlsTransportError && reason.status === 409)) setConnectionLost(true);
        }
      } finally {
        backgroundSync.current = undefined;
        if (!flushDeferredSync()) scheduleFallback();
      }
    }

    function resume() {
      pending = true;
      schedule(0);
    }
    function onOnline() { offlineForSend.current = offline = false; reconnect = true; resume(); }
    function onOffline() {
      offlineForSend.current = offline = true;
      reconnect = true;
      signalAvailable = false;
      window.clearTimeout(timer);
      setConnectionLost(true);
    }

    function watchSignal() {
      stopSignal ??= watchGroupSignal(signalRef, id, () => !accessDenied && auth.currentUser === user && !readChatLock(user.uid), (snapshot, replay) => {
        if (!live || document.hidden || snapshot.metadata.hasPendingWrites) return;
        signalDenied = false;
        const signalWasAvailable = signalAvailable;
        const signal = snapshot.data();
        signalAvailable = !snapshot.metadata.fromCache && (signal !== undefined || !roomExists.current);
        if (signalAvailable && (offline || (!signalWasAvailable && failures))) { onOnline(); return; }
        if (signalAvailable && signal) {
          // A visitor can join against a freshly checked roster. Changes between
          // other members do not require downloading every intermediate epoch.
          if (visitor && signal.accepting === true && !pending && !failures) {
            scheduleFallback();
            return;
          }
          queuedSignal = replay ? { seq: signal.seq, revision: signal.revision } : signal as LiveSignal;
        }
        if (signalAvailable && signal && signalPending()) {
          // Only a membership revision changed. Give the first connected member
          // a head start. A newer sequence cancels this one-shot fallback.
          if (!pending && !failures && rotationRank.current>0 && lastRoom.current?.seq === signal.seq) {
            schedule(350+Math.min(20,rotationRank.current)*95,true);
          } else scheduleFallback();
        } else if (!backgroundSync.current && !manualOperation.current) {
          scheduleFallback();
        }
      }, () => { signalAvailable = false; signalDenied = true; resume(); });
    }

    function unavailable(path: string) {
      if (observed.delete(path) && live && !document.hidden) scheduleFallback();
    }

    function observe(path: string, data?: DocumentData) {
      if (!live || document.hidden) return;
      const revision = JSON.stringify(data);
      if (observed.has(path) && observed.get(path) === revision) return;
      if (path === 'accountRestrictions/' + user.uid) {
        window.clearTimeout(limitTimer);
        const until = Number(data?.limits?.send);
        const checkExpiry = () => {
          const remaining = until - Date.now();
          if (remaining <= 0) resume();
          else limitTimer = window.setTimeout(checkExpiry, Math.min(remaining + 30, 2_000_000_000));
        };
        if (Number.isFinite(until) && until > Date.now()) checkExpiry();
      }
      // After all initial snapshots, confirm access with an authoritative read.
      observed.set(path, revision);
      if (covered() && deviceAvailable) resume();
    }

    function watchChanges(collection: string, key: string) {
      const path = collection + '/' + key;
      stops.push(onSnapshot(doc(database, collection, key), { includeMetadataChanges: true }, (snapshot) => {
        if (!live || document.hidden) return;
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) unavailable(path);
        else observe(path, snapshot.data());
      }, () => unavailable(path)));
    }

    function watchPeers() {
      const ids = [...new Set(peerIds)];
      const individual = () => { for (const uid of ids) watchChanges('olmBundles', uid); };
      if (ids.length < 2 || ids.length > 29) { individual(); return; }
      const peers = query(collection(database, 'olmBundles'), where(documentId(), 'in', ids), limit(ids.length));
      stops.push(onSnapshot(peers, {includeMetadataChanges:true}, snapshot=>{
        if (!live || document.hidden) return;
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
          for (const uid of ids) unavailable('olmBundles/'+uid);
          return;
        }
        // A missing document is also a state (legacy account or deleted key).
        const values = new Map(snapshot.docs.map(row=>[row.id,row.data()]));
        const before = covered();
        let changed = false;
        for (const uid of ids) {
          const path='olmBundles/'+uid;
          const revision=JSON.stringify(values.get(uid));
          if (!observed.has(path) || observed.get(path)!==revision) changed=true;
          observed.set(path,revision);
        }
        if ((!before || changed) && covered() && deviceAvailable) resume();
      },()=>{
        if(!live || document.hidden || !stops.length) return;
        // Older Rules still allow individual reads only.
        for(const uid of ids) unavailable('olmBundles/'+uid);
        individual();
      }));
    }

    function watchDevice() {
      if (peerIds.length && !stops.length) {
        if (sharedAccountWatch) {
          const accountPath = 'accountRestrictions/' + user.uid;
          accountObservation.current = value => value === undefined ? unavailable(accountPath) : observe(accountPath, value ?? undefined);
          accountObservation.current(latestAccountObservation.current);
          stops.push(() => { accountObservation.current = undefined; });
        } else watchChanges('accountRestrictions', user.uid);
        watchChanges('serviceStatus', 'current');
        watchPeers();
        for (const uid of outsideList) watchChanges('servers/' + server + '/members', uid);
      }
      stopDevice ??= onSnapshot(doc(database, 'deviceLifecycle', user.uid), { includeMetadataChanges: true }, (snapshot) => {
        if (!live || document.hidden) return;
        const wasAvailable = deviceAvailable;
        deviceAvailable = !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites;
        if (deviceAvailable) {
          const data = snapshot.data();
          const active = !data || ((data.deliveryDevices ?? [data.activeDeviceId]).includes(id) && data.devices?.[id]?.revoked === false);
          if (!active) { denyAccess(); return; }
          const next = data ? JSON.stringify(data.deliveryDevices??[data.activeDeviceId]) : 'legacy';
          if ((deviceState !== undefined && deviceState !== next) || (!wasAvailable && covered())) resume();
          deviceState = next;
        }
        if (!backgroundSync.current && !manualOperation.current) scheduleFallback();
      }, () => { deviceAvailable = false; resume(); });
    }

    function observeDeviceDuringStay() {
      if ((needsReconciliation && !peerKey) || stopDevice || deviceWatchTimer !== undefined) return;
      if (outsideList.length) { watchDevice(); return; }
      // A short visit already ends before the first routine check.
      deviceWatchTimer = window.setTimeout(() => {
        deviceWatchTimer = undefined;
        if (live && !document.hidden) watchDevice();
      }, 15_000);
    }

    function updateVisibility() {
      if (document.hidden) {
        window.clearTimeout(timer);
        stopSignal?.();
        stopSignal = undefined;
        window.clearTimeout(deviceWatchTimer);
        deviceWatchTimer = undefined;
        stopDevice?.();
        stopObservers();
        stopDevice = undefined;
        signalAvailable = false;
        deviceAvailable = false;
      } else {
        watchSignal();
        observeDeviceDuringStay();
        // A foreground visit can verify connectivity even if the browser suggests it is offline.
        offline = false;
        resume();
      }
    }

    document.addEventListener('visibilitychange', updateVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    wakeSync.current = resume;
    if (!document.hidden) { watchSignal(); observeDeviceDuringStay(); }
    schedule(2500);
    return () => {
      live = false;
      window.clearTimeout(timer);
      stopSignal?.();
      window.clearTimeout(deviceWatchTimer);
      stopDevice?.();
      stopObservers();
      deferredSync.current = undefined;
      wakeSync.current = null;
      document.removeEventListener('visibilitychange', updateVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [deviceSession, server, channel, user.uid, membership && membership.packageId, queued, needsReconciliation, peerKey, missingKey, sharedAccountWatch, visitor]);

  async function run(task: () => Promise<void>, fallback: string, preview?: { reaction: MlsLine } | { removal: string }) {
    if (manualOperation.current || readChatLock(user.uid)) return;
    const startedWith = active.current;
    manualOperation.current = true;
    setBusy(true);
    setError('');
    if (preview && 'reaction' in preview) setOptimisticReaction(preview.reaction);
    if (preview && 'removal' in preview) setRemoving(preview.removal);
    try {
      await backgroundSync.current?.catch(() => undefined);
      if (mounted.current && active.current === startedWith && !readChatLock(user.uid)) await task();
    } catch (reason) {
      if (!mounted.current || active.current !== startedWith) return;
      setError(reason instanceof MlsTransportError && reason.status === 429
        ? '連続投稿の上限に達しました。少し待ってから再試行してください。' : deviceAccessMessage(reason) ?? fallback);
      const session = active.current;
      const next = await session?.outgoing().catch(() => undefined);
      if (next && mounted.current && active.current === session) setOutgoing(next);
      if (reason instanceof MlsTransportError && (reason.status === 401 || reason.status === 403)) wakeSync.current?.();
    } finally {
      manualOperation.current = false;
      flushDeferredSync();
      if (mounted.current) {
        setBusy(false);
        if (preview && 'reaction' in preview) setOptimisticReaction(undefined);
        if (preview && 'removal' in preview) setRemoving(undefined);
      }
    }
  }

  function unlock(passphrase: string, remember = false) {
    if (!user || !lifecycleConfigured) return;
    void run(async () => {
      const vault = await openDeviceVaultStore(namespace).read(user.uid);
      if (!vault?.registered) throw new Error('Device registration required');
      const keys = await openSessionDeviceKeys(user, vault, passphrase);
      const connection = openActiveDmConnection(user, vault.publicKeys.deviceId, keys.deviceSigningKey, true);
      const transport = connection.then(({deviceUser}) => {
        if (!deviceUser) throw new Error('Device authentication required');
        return createMlsTransport(user, deviceUser, server, channel);
      });
      void transport.catch(() => undefined);
      if (remember && !vault.localUnlock && mounted.current && auth.currentUser === user && !readChatLock(user.uid)) {
        await rememberedDeviceStore(namespace, user.uid, vault.publicKeys.deviceId).save(passphrase);
      }
      const session = await openMlsRoom(namespace, server + '/' + channel, user.uid, vault.publicKeys.deviceId,
        passphrase, {
          read: (cursor, moderation) => transport.then(value => value.read(cursor, moderation)),
          execute: command => transport.then(value => value.execute(command)),
          submitHistory: ids => transport.then(value => value.submitHistory?.(ids)),
          checkHistory: checkpoint => transport.then(value=>{
            if(!value.checkHistory) throw Error('history-changed');
            return value.checkHistory(checkpoint);
          }),
        }, keys.deviceSigningKey);
      try {
        const [result, {database, deviceUser}] = await Promise.all([session.sync(), connection]);
        if (!deviceUser || !mounted.current || auth.currentUser !== user || readChatLock(user.uid)) { session.close(); return; }
        active.current = session;
        show(result);
        const existing = result.view.room;
        const id = vault.publicKeys.deviceId;
        const joinSibling = existing && !existing.closed && !existing.removals.includes(user.uid)
          && existing.roster.some(p=>p.uid===user.uid && p.device!==id && !removed(existing,p))
          && !existing.roster.some(p=>p.uid===user.uid && p.device===id)
          && !existing.joins.some(p=>p.uid===user.uid && p.device===id)
          && canAddMlsDevice(existing,user.uid,id);
        if(joinSibling && !readChatLock(user.uid) && !document.hidden && auth.currentUser===user) {
          try {
            const joined=await session.join();
            if(!mounted.current || active.current!==session) return;
            show(joined);
          } catch {
            if(!mounted.current || active.current!==session) return;
            setError('この端末での参加を確認できません。接続を確認してもう一度お試しください。');
          }
        }
        setDeviceSession({ database, id: vault.publicKeys.deviceId, agreement: keys.agreementKey, deviceUser,
          backupKey:async (salt, context)=>(await import('../crypto/deviceKeys')).deriveHistoryBackupKey(vault,passphrase,salt,context) });
      } catch (error) {
        session.close();
        if (error instanceof MlsTransportError && [401, 403].includes(error.status)) {
          forgetGroupConnection(user);
          clearSessionDeviceKeys(user);
          clearChatAttachmentPreviews(user, 'server/' + server + '/' + channel);
        }
        throw error;
      }
    }, 'チャンネルを開けません。端末登録、パスフレーズ、利用中の端末と接続を確認してください。');
  }


  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (fileDraft.files.length) {
      if (!mayAttach) { setError('添付を送信できません。ファイルを外すと本文だけ送れます。'); return; }
      if (draft.trim().length && draft.length > replyTextLimit) { setError('添付に返信する本文は1900文字までです。'); return; }
      void sendFiles(draft);
      return;
    }
    submitMessage(draft, true);
  }

  async function sendFiles(text: string) {
    const session = active.current;
    if (!session || !mayAttach || busy || manualOperation.current || fileDraft.processing || readChatLock(user.uid)) return;
    if (outgoing.waiting.length >= MLS_SEND_QUEUE_LIMIT) {
      setError('送信待ちの投稿がいっぱいです。先に送信結果を確認してください。');
      return;
    }
    setError('');
    let queued = false;
    const current = () => mounted.current && active.current === session && !readChatLock(user.uid);
    try {
      queued = await fileDraft.send(text, previewCache?.withImagePreview(attachments.uploadFile) ?? attachments.uploadFile, async (posts) => {
        if (!current()) throw new Error('Group chat was closed');
        const next = await session.enqueueMany(posts);
        if (!current()) return;
        setOutgoing(next);
        if (text.trim()) {
          setDraft(value => value === text ? '' : value);
          setReplyId(undefined);
        }
        queuedVersion.current++;
      });
    } catch (reason) {
      if (!current() || (reason instanceof DOMException && reason.name === 'AbortError')) return;
      setError(reason instanceof AttachmentUnavailable && reason.status === 403
        ? 'このチャンネルに添付を送れません。参加状態や送信権限を確認してください。'
        : reason instanceof AttachmentUnavailable && [429, 503].includes(reason.status)
          ? '添付を送れませんでした。少し待ってからもう一度お試しください。'
          : '添付を送信待ちに追加できませんでした。接続や送信待ちの投稿を確認してください。');
    } finally {
      if (queued && !paused.current) {
        if (document.hidden) interrupted.current = true;
        else void drainQueue();
      }
    }
  }

  function submitMessage(text: string, clearDraft = false, queue = clearDraft) {
    const session = active.current;
    if (!session || !maySend || !text.trim() || (manualOperation.current && !draining.current) || readChatLock(user.uid)) return;
    if (clearDraft && replyId && !reply) return;
    if (clearDraft && reply && text.length > replyTextLimit) { setError('返信は1900文字までです。'); return; }
    const payload = clearDraft && reply ? encodeSecureMessageAction({ type: 'reply', target: reply.id, text }) : text;
    if (queue) {
      if (saving.current) return;
      saving.current = true;
      setSavingText(true);
      void session.enqueue(payload, crypto.randomUUID()).then((next) => {
        if (!mounted.current || active.current !== session) return;
        setOutgoing(next);
        if (clearDraft) {
          setDraft((current) => current === text ? '' : current);
          setReplyId((current) => current === replyId ? undefined : current);
        }
        queuedVersion.current++;
        if (!paused.current) {
          if (document.hidden && !postingPaused.current) interrupted.current = true;
          else void drainQueue();
        }
      }).catch(() => {
        if (mounted.current) setError(`端末に送信内容を保存できませんでした。送信待ちは最大${MLS_SEND_QUEUE_LIMIT}件です。`);
      }).finally(() => {
        saving.current = false;
        if (mounted.current) setSavingText(false);
      });
      return;
    }
    if (queueBlocksActions()) return;
    void run(async () => {
      show(await session.send(payload));
      latest.current?.scrollIntoView({ block: 'nearest' });
    }, '暗号化した投稿を確定できませんでした。鍵の更新と接続を確認してください。');
  }

  function queueBlocksActions() {
    if (!draining.current && !saving.current && !outgoing.waiting.length && !outgoing.uncertain) return false;
    setError('送信待ちの投稿があります。先に送信結果を確認してください。');
    return true;
  }

  async function drainQueue() {
    const session = active.current;
    const currentSession = () => mounted.current && active.current === session && !readChatLock(user.uid);
    const canContinue = () => currentSession() && !document.hidden && !offlineForSend.current && !postingPaused.current;
    if (!session || !canContinue() || manualOperation.current) return;
    manualOperation.current = draining.current = true;
    let observed = queuedVersion.current;
    paused.current = false;
    queueFailure.current = undefined;
    setQueueSending(true);
    setError('');
    let failureMessage: string | undefined;
    try {
      await backgroundSync.current?.catch(() => undefined);
      while (canContinue()) {
        observed = queuedVersion.current;
        const result = await session.deliverNext(canContinue);
        if (!currentSession() || document.hidden || offlineForSend.current) break;
        if (result) {
          show(result);
          if (result.held) {
            paused.current = true;
            if (result.local.state && result.view.canSend && (result.view.room?.joins.length || result.view.room?.removals.length)) {
              resumeAfterRotation.current = true;
              wakeSync.current?.();
            }
            break;
          }
        } else if (observed === queuedVersion.current) break;
      }
    } catch (reason) {
      paused.current = true;
      if (canContinue()) {
        failureMessage = reason instanceof MlsTransportError && reason.status === 429
          ? '連続投稿の上限に達しました。少し待ってから再試行してください。'
          : '投稿を確定できませんでした。鍵の更新と接続を確認してください。';
        setError(failureMessage);
        if (reason instanceof MlsTransportError && [401, 403, 409].includes(reason.status)) wakeSync.current?.();
      }
    } finally {
      if (canContinue()) {
        const next = await session.outgoing().catch(() => undefined);
        if (next && canContinue()) {
          const failedId = next.uncertain ?? next.waiting[0]?.id;
          if (failedId && failureMessage) queueFailure.current = { id: failedId, message: failureMessage };
          setOutgoing(next);
        }
      }
      // A foreground sync reconciles the in-flight receipt before continuing this batch.
      if (document.hidden && currentSession() && !postingPaused.current) interrupted.current = true;
      manualOperation.current = draining.current = false;
      flushDeferredSync();
      if (mounted.current) setQueueSending(false);
      if (!paused.current && observed !== queuedVersion.current) void drainQueue();
    }
  }
  useLayoutEffect(() => {
    resumeQueue.current = () => void drainQueue();
  });

  const parentId = serverState.channels.find((item) => item.id === channel)?.parentId;
  const threads = serverState.channels.filter((item) => item.parentId === channel && canOpenServerChannel(serverState, user.uid, item));
  const stateText = room?.closed ? '終了済み' : connectionLost ? '接続待ち' :
    rotating ? '鍵を更新中' : ready ? '暗号化済み' : queued ? '参加処理中' : membership ? '履歴を同期中' : unlocked ? '未参加' : '端末の確認が必要';
  const displayName = (uid: string) => uid === user.uid ? '自分' : profiles[uid]?.displayName ?? uid;
  const byId = new Map(visibleLines.map((line) => [line.id, line]));
  const reply = replyId ? byId.get(replyId) : undefined;
  const pins = Array.from(interactions.pins.keys()).reverse().flatMap((id) => {
    const line = byId.get(id);
    return line ? [{ id, label: displayName(line.author) + ' · ' + line.text }] : [];
  });
  function react(target: string, emoji: string) {
    const session = active.current;
    if (!session || !maySend || manualOperation.current || queueBlocksActions()) return;
    const on = !interactions.reactions.get(target)?.get(emoji)?.has(user.uid);
    const text = encodeSecureMessageAction({ type: 'reaction', target, emoji, on });
    const reaction = { id: crypto.randomUUID(), author: user.uid, text };
    // Present the change while the existing synchronization or send is in flight.
    void run(async () => show(await session.send(text, reaction.id)),
      'リアクションの反映を確認できませんでした。接続と投稿権限を確認してください。', { reaction });
  }
  function pin(target: string) {
    submitMessage(encodeSecureMessageAction({ type: 'pin', target, on: !interactions.pins.has(target) }));
  }
  function retract(item: MlsLine, files: DmAttachment[] = []) {
    const session = active.current;
    if (!session || !maySend || manualOperation.current || item.author !== user.uid || queueBlocksActions()) return;
    void run(async () => {
      for (const file of files) {
        await attachments.remove(file, AbortSignal.timeout(25_000));
        previewCache?.evict(file);
      }
      show(await session.send(encodeSecureMessageAction({ type: 'retract', target: item.id })));
    }, 'メッセージを削除できませんでした。送信権限、鍵の更新、接続を確認してください。', { removal: item.id });
  }
  function moderate(item: MlsLine, reason: string) {
    const session = active.current;
    if (!session || !mayModerate || manualOperation.current || item.author === user.uid) return;
    void run(async () => {
      await updateServerAdministration(user, server, { op: 'moderateMessage', channel, target: item.id, reason });
      show(await session.sync(false));
    }, '運営削除を確定できませんでした。権限と接続を確認してください。', { removal: item.id });
  }
  function jumpToMessage(id: string) {
    timeline.current?.jump(id);
  }
  const historySession=active.current;
  const sibling=room?.roster.find(m=>m.uid===user.uid && m.device!==deviceSession?.id);
  const fileHistory=membership && membership.membershipStarted && historySession && deviceSession
    ? historySession.backup(deviceSession.backupKey,JSON.stringify([namespace,user.uid,'group',server,channel]),
      ()=>mounted.current && active.current===historySession && auth.currentUser===user && !readChatLock(user.uid),
      setLines)
    : undefined;
  return (
    <main className="relative covo-surface covo-view flex min-h-0 min-w-0 flex-1 flex-col" aria-label={name}>
      <header className="covo-chat-header covo-channel-head flex h-12 shrink-0 items-center gap-2 px-3 md:px-4">
        <button className="covo-mobile-back" aria-label="一覧に戻る" onClick={menu}><ArrowLeft size={18} /></button>
        <Hash size={19} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-bold" title={serverName}>{name}</h1>
        <span className="covo-chip" role="status"><LockKeyhole size={13} aria-hidden="true" />{stateText}</span>
        {ready && membership && !connectionLost && !rotating && <LegacyChannelExport save={async signal => {
          const session = active.current;
          if (!session) throw new Error('history-changed');
          const ensureCurrent = () => {
            signal.throwIfAborted();
            if (!mounted.current || active.current !== session || auth.currentUser !== user || readChatLock(user.uid)) throw new Error('history-changed');
          };
          ensureCurrent();
          const initial = (await session.sync(false)).view;
          if (!initial.room) throw new Error('history-changed');
          const history = await session.history(initial.room);
          const visible = readSecureMessageActions(history, line => line.author, (initial.moderated ?? []).map(line => line.id)).messages;
          const result = await exportLegacyChannel({ server, channel, uid: user.uid }, visible.map(line => {
            const files = parseAttachments(line.text);
            return { ...line, files, text: files.length ? '' : line.text };
          }), attachments.download, signal);
          const current = (await session.sync(false)).view.room;
          ensureCurrent();
          if (!current || current.closed || current.seq !== initial.room.seq || current.revision !== initial.room.revision
              || current.moderationSeq !== initial.room.moderationSeq) throw new Error('history-changed');
          await session.history(current);
          ensureCurrent();
          return result;
        }} />}
        {ready && deviceSession && room && !rotating && membership && (fileHistory || sibling) &&
          <HistoryTransfer backup={fileHistory}
          run={sibling ? async send=>{
            const session=active.current!;
            const {database,id,agreement}=deviceSession;
            const current=()=>mounted.current && active.current===session && auth.currentUser===user && !readChatLock(user.uid);
            const peer=sibling;
            const state=(await getDocFromServer(doc(database,'deviceLifecycle',user.uid))).data() as DeviceLifecycle;
            const local=state.devices[id],remote=state.devices[peer.device];
            if(local?.revoked!==false || remote?.revoked!==false)throw Error('history-changed');
            return historyTransfer(database,{local:local.keys,remote:remote.keys,key:agreement,revision:state.revision},
              {kind:'group',server,channel,seq:room.seq,version:room.revision},
              JSON.stringify([room.epoch,room.moderationSeq??0,[membership.packageId,peer.packageId].sort()]),
              current,()=>session.history(room),async rows=>{
                const lines=await session.history(room,rows);
                if(current())setLines(lines);
                return lines.length;
              })(send);
          } : undefined}/>}
        {ready && <SecureMessageSearch messages={visibleLines} author={(line) => displayName(line.author)}
          jump={jumpToMessage} />}
        {ready && <SecurePins pins={pins} jump={jumpToMessage} />}
        {onSelectThread && parentId && <button type="button" className="covo-icon" aria-label="親チャンネルに戻る" onClick={() => onSelectThread(parentId)}><ArrowLeft size={17} /></button>}
        {onSelectThread && threads.length > 0 && <button type="button" className="covo-icon" aria-label="スレッド一覧" aria-expanded={threadList}
          onClick={() => setThreadList((open) => !open)}><MessageSquareMore size={18} /></button>}
        {!room?.closed && !!room?.roster.length && <button className="covo-icon" aria-label="参加者一覧" aria-expanded={members} onClick={() => setMembers(!members)}>
          <UsersRound size={18} />
        </button>}
      </header>
      {threadList && onSelectThread && <section aria-label="このチャンネルのスレッド" className="shrink-0 border-b border-[var(--dc-border-subtle)] px-3 py-2">
        <ul className="flex max-h-36 flex-wrap gap-2 overflow-auto">
          {threads.map((thread) => <li key={thread.id}><button type="button" className="covo-secondary min-h-11 break-all"
            onClick={() => onSelectThread(thread.id)}>{thread.name}</button></li>)}
        </ul>
      </section>}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
          <div ref={scroll} className="covo-history h-full overflow-y-auto px-4 py-5 sm:px-7">
            <div className="covo-message-list flex flex-col">
              {lifecycleConfigured ? <ChatDeviceGate opened={unlocked} key={user.uid} namespace={namespace} user={user} busy={busy} unlock={unlock} onOpenSecurity={onOpenSecurity} quietStart /> : <p>端末管理 API への接続が必要です。</p>}
              {unlocked && !membership && (
                <section className="covo-section space-y-3">
                  {!room?.closed && room?.removals.includes(user?.uid ?? '') ? <p role="status" className="text-sm">退出後の鍵を更新しています。</p> :
                    queued ? <p role="status" className="text-sm">参加の準備中です。もう1台の端末か、参加中の人にこのチャンネルを開いてもらうと、自動で完了します。</p> :
                    full && !room?.closed ? <p role="status" className="text-sm">{room?.roster.some(p=>p.uid===user.uid) ? '端末の入れ替え中です。参加中の端末でこのチャンネルを開いてください。' : '参加待ちを含めて上限の '+MLS_LIMIT+' 人に達しています。'}</p> :
                    <button className="covo-primary" disabled={busy || connectionLost || ((!room || room.closed) && (sendingPaused || view?.canSend === false))} onClick={() => void run(async () => show(await active.current?.join()),
                      'チャンネルに参加できません。')}>{room?.closed ? '新しい暗号鍵で再開' : participants.some(p=>p.uid===user.uid) ? 'この端末でも参加' : room ? '暗号化チャンネルに参加' : '暗号化チャンネルを開始'}</button>}
                </section>
              )}
              {rotating && membership && <p className="covo-chip self-start">鍵の更新が確定すると投稿を再開できます。</p>}
              {legacy}
              {visibleLines.length > 0 && <ChatTimeline onVisible={rows=>acknowledgeVisible(user,rows.map(l=>l.id),!!membership && !!room?.roster.some(m=>m.uid===user.uid && m.device!==deviceSession?.id))}
                onReadReceipts={receipts.observe} lines={visibleLines} scroll={scroll} handle={timeline} prefix={messagePrefix}
                roomKey={JSON.stringify([user.uid, 'group', server, channel])} own={(entry) => entry.author === user.uid}
                render={(item, index) => {
                const parent = item.replyTo ? byId.get(item.replyTo) : undefined;
                return <article data-mine={item.author===user.uid} key={item.id} id={messagePrefix + item.id} tabIndex={-1} className="covo-message min-w-0">
                <AvatarWithStatus user={profiles[item.author]} size={32} showStatus={false} />
                <div className="min-w-0 flex-1">
                  {item.replyTo && <SecureReplyLink
                    removed={interactions.removed.has(item.replyTo)} removing={item.replyTo === removing}
                    label={parent ? displayName(parent.author) + ' · ' + parent.text : undefined}
                    jump={parent ? () => timeline.current?.jump(parent.id,false,{id:item.id}) : undefined} />}
                  <p className="text-sm font-semibold"><ChatEmojiText text={displayName(item.author)} inline /></p>
                  <div className="covo-receipted-content">
                  {item.files.length ? <div className={item.files.length > 1 ? 'covo-attachment-album' : undefined}>
                    {item.files.map(file => <DmAttachmentCard key={file.id} attachment={file} download={attachments.download} cache={previewCache} />)}</div>
                    : <p className="covo-message-body whitespace-pre-wrap break-words"><ServerExpressionText scope={{ server, uid: user.uid }} text={item.text} /></p>}
                  {item.author === user.uid && <ReadReceipt readers={receipts.readers?.[item.id]} profiles={profiles} group loadProfiles={loadProfiles} />}
                  </div>
                  <SecureReactions reactions={interactions.reactions.get(item.id)} uid={user.uid} busy={busy || !maySend} toggle={(emoji) => react(item.id, emoji)} />
                </div>
                {(maySend || ((mayModerate || (lifecycleConfigured && reportingAllowed)) && item.author !== user.uid)) && <SecureMessageControls busy={busy} pinned={interactions.pins.has(item.id)}
                  readOnly={!maySend}
                  onReport={lifecycleConfigured && reportingAllowed && item.author !== user.uid ? () => ({
                    user, room: { kind: 'mls', server, channel }, target: { id: item.id, author: item.author, excerpt: item.files.length ? '' : item.text },
                    context: [visibleLines[index - 1], visibleLines[index + 1]].flatMap((entry) =>
                      entry && !entry.files.length ? [{ id: entry.id, author: entry.author, excerpt: entry.text }] : []),
                  }) : undefined}
                  attachmentRemoval={item.files.length && item.author === user.uid ? item.files.every(file => file.erasable) ? 'storage' : 'expiry' : undefined}
                  onRetract={maySend && item.author === user.uid ? () => retract(item, item.files) : undefined}
                  onModerate={mayModerate && item.author !== user.uid ? (reason) => moderate(item, reason) : undefined}
                  onReply={() => { setReplyId(item.id); focusChatComposer(messageInput.current); }}
                  onPin={() => pin(item.id)} onReact={(emoji) => react(item.id, emoji)} />}
              </article>;
              }} />}
              {membership && outgoing.waiting.filter((item) => !byId.has(item.id)).map((item) => {
                const action = decodeSecureMessageAction(item.text);
                const parent = action?.type === 'reply' ? byId.get(action.target) : undefined;
                const status = queueSending && outgoing.waiting[0]?.id === item.id ? '送信中'
                  : outgoing.uncertain === item.id ? '送信未確認' : '送信待ち';
                return <article data-mine="true" key={item.id} className="covo-message min-w-0">
                  <AvatarWithStatus user={profiles[user.uid]} size={32} showStatus={false} />
                  <div className="min-w-0 flex-1">
                    {action?.type === 'reply' && <SecureReplyLink removed={interactions.removed.has(action.target)}
                      removing={action.target === removing}
                      label={parent ? displayName(parent.author) + ' · ' + parent.text : undefined}
                      jump={parent ? () => timeline.current?.jump(parent.id,false,{id:item.id}) : undefined} />}
                    <p className="text-sm font-semibold"><span className="bubble-author">自分</span> <span role="status" className="ml-1 text-xs font-normal text-[var(--dc-text-muted)]">{status}</span></p>
                    <p className="covo-message-body whitespace-pre-wrap break-words"><ChatEmojiText text={action?.type === 'reply' ? action.text :
                      parseAttachments(item.text).map(file => file.name).join('、') || item.text} /></p>
                  </div>
                </article>;
              })}
              <div ref={latest} />
          </div>
            </div>
          </div>
          {error && <div className="covo-feedback mx-4 sm:mx-6"><p role="alert">{error}</p>
            {pausedByService && <button type="button" className="covo-secondary mt-2 min-h-11" onClick={() => location.reload()}>状態を再確認</button>}
          </div>}
          {draftStorageFailed && <p role="status" className="mx-4 text-xs">下書きをこの端末に保存できません。画面を閉じると入力内容が消える場合があります。</p>}
          {(optimisticReaction || removing) && <p role="status" className="sr-only">
            {optimisticReaction ? 'リアクションを確認中…' : '削除を確認中…'}
          </p>}
          {confirmation && <section className="covo-feedback mx-4 flex flex-wrap items-center gap-2 sm:mx-6" aria-label="確認">
            <p className="mr-auto text-sm">{confirmation.label}</p>
            <button className="covo-secondary" onClick={() => setConfirmation(null)}>キャンセル</button>
            <button className="covo-primary" disabled={busy || queueSending || savingText || connectionLost} onClick={() => {
              if (manualOperation.current || saving.current) return;
              void run(confirmation.execute, '操作を確定できませんでした。');
              setConfirmation(null);
              setMembers(false);
            }}>確定</button>
          </section>}
          <form className="relative covo-composer mx-4 my-4 flex flex-wrap items-end gap-1 sm:mx-6" onSubmit={send}>
            {replyId && <SecureReplyDraft name={reply && displayName(reply.author)} cancel={() => { setReplyId(undefined); messageInput.current?.focus(); }} />}
            <AttachmentBatchDraft draft={fileDraft} disabled={!!fileDraft.processing} />
            {attachmentUploadEnabled && !attachmentRestricted &&
              <AttachmentBatchPicker draft={fileDraft} disabled={!mayAttach || busy || !!fileDraft.processing} />
            }
            <EmojiComposer expressionScope={{ server, uid: user.uid }} ref={messageInput} setValue={setDraft} rows={1} enterKeyHint={enterToSend ? 'send' : 'enter'} aria-label="グループメッセージ" className="covo-field covo-message-input min-w-0 flex-1" maxLength={reply || fileDraft.files.length ? replyTextLimit : 2000}
              onKeyDown={(event) => submitOnComposerEnter(event, enterToSend)}
              value={draft} onChange={(event) => setDraft(event.target.value)} disabled={!maySend || busy} readOnly={savingText || !!fileDraft.processing}
              placeholder={maySend ? name + ' にメッセージ' : view?.canSend === false ? 'このチャンネルで送信する権限がありません' : '鍵が利用できると入力できます'} />
            {maySend && <ChatEmojiPicker expressionScope={{ server, uid: user.uid }} disabled={busy || savingText || !!fileDraft.processing} onSticker={(value) => submitMessage(value, false, true)} onEmoji={(value) => {
              return messageInput.current ? insertChatEmoji(messageInput.current, value) : false;
            }} />}
            <button className="covo-primary covo-send" aria-label="グループメッセージを送信" disabled={!maySend || busy || savingText || !!fileDraft.processing || (!fileDraft.files.length && (!draft.trim() || Boolean(replyId && !reply)))}><SendHorizontal size={19} fill="currentColor" aria-hidden="true" /></button>
            {membership && !queueSending && (outgoing.waiting.length > 0 || outgoing.uncertain) && <button type="button"
              className="covo-secondary" disabled={!maySend || busy || savingText} onClick={() => void drainQueue()}>送信を再確認</button>}
          </form>
        </div>
        {members && !confirmation && room && !room.closed && <aside className="covo-member-panel covo-view flex flex-col gap-3 overflow-y-auto p-4" aria-label="参加者一覧">
          <h2 className="font-bold">参加者 <span className="text-sm text-[var(--dc-text-muted)]">{participants.length}</span></h2>
          {participants.map((person) => <div className="flex flex-wrap items-center gap-2" key={person.packageId}>
            <AvatarWithStatus user={profiles[person.uid]} size={28} />
            <span className="min-w-0 flex-1 break-all text-sm"><ChatEmojiText text={displayName(person.uid)} inline />{room.roster.filter(p=>p.uid===person.uid && !removed(room,p)).length>1 && ' ・ 2台'}</span>
            {view?.canBan && canModerateServerMember(serverState, user.uid, person.uid) && !room.removals.includes(person.uid) && <button className="covo-icon" type="button"
              aria-label={displayName(person.uid) + 'をBAN'} onClick={() => setConfirmation({
                label: displayName(person.uid) + 'をこのチャンネルからBANしますか？',
                execute: async () => show(await active.current?.ban(person.uid)),
              })}><ShieldOff size={15} /></button>}
          </div>)}
          {waitingUsers.map((person) => <div className="flex items-center gap-2 text-sm" key={person.packageId}>
            <span className="min-w-0 flex-1 break-all"><ChatEmojiText text={displayName(person.uid)} inline /> ・ 参加待ち</span>
            {view?.canBan && canModerateServerMember(serverState, user.uid, person.uid) && <button className="covo-icon" type="button"
              aria-label={displayName(person.uid) + 'をBAN'} onClick={() => setConfirmation({
                label: displayName(person.uid) + 'の参加を拒否し、このチャンネルからBANしますか？',
                execute: async () => show(await active.current?.ban(person.uid)),
              })}><ShieldOff size={15} /></button>}
          </div>)}
          {(membership || queued) && <button className="covo-secondary mt-auto" onClick={() => setConfirmation({
            label: 'すべての端末でこのチャンネルから退出しますか？',
            execute: async () => show(await active.current?.leave()),
          })}>チャンネルから退出</button>}
        </aside>}
      </div>
    </main>
  );
}
