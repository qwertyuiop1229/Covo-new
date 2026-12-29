import {hasLoginProof} from '../sessionAdmission';
import { savedPush, unsubscribeFromWebPush } from '../services/pushService';
import { pendingSignup, clearSignup } from '../signup';
import { loadServiceStatus } from '../services/serviceStatusClient';
import { preloadLoginDeviceRoster } from '../services/deviceLifecycleClient';
import { isFeatureReleased, type EffectiveServiceStatus } from '../types/serviceOperations';
import { securityConfigured, requestSecurity } from '../services/securityApiClient';
import { isAccountUnavailable, type AccessStatus, type AccountRestrictions } from '../types/accountAccess';
import { updateServerAdministration } from '../services/serverAdminClient';
import { clearDiagnostics, recordFirestoreDiagnostic } from '../security/diagnostics';
import { loadDeviceDisplayPreferences, saveDeviceDisplayPreferences } from '../utils/deviceDisplayPreferences';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, firebaseConfig, isRtdbEnabled } from '../firebase';
import { useLivePresence } from './useLivePresence';
import { useLastChat } from './useLastChat';
import {
  acceptFriendRequestInFirestore,
  blockUserInFirestore,
  cleanupStaleJoinedServer,
  createChannelInFirestore,
  createServerEventInFirestore,
  createServerInFirestore,
  deleteMessageInFirestore,
  deleteServerEventInFirestore,
  deleteServerInFirestore,
  ensureUserInitialized,
  fetchPublicUser,
  leaveServerInFirestore,
  mapChannelDoc,
  mapMessageDoc,
  mapRoleDoc,
  mapServerEventDoc,
  openOrCreateDmThread,
  removeFriendshipInFirestore,
  sendFriendRequestByUsername,
  timestampToIso,
  toggleEventRsvpInFirestore,
  togglePinMessageInFirestore,
  toggleReactionInFirestore,
  unblockUserInFirestore,
  updateChannelInFirestore,
  updateDisplayNameInFirestore,
  updateMemberNicknameInFirestore,
  updatePrivatePrefsInFirestore,
  updateProfileInFirestore,
  updateServerOverviewInFirestore,
  updateStatusInFirestore,
} from '../services/covoService';
import {
  deleteMessageRtdb,
  markChannelReadRtdb,
  markDmReadRtdb,
  removeServerRoomAccessRtdb,
  setChannelMuteRtdb,
  setServerMuteRtdb,
  setTypingStateRtdb,
  setupPresenceWithOnDisconnect,
  subscribeMessagesRtdb,
  subscribePresenceRtdb,
  subscribeReactionsRtdb,
  subscribeReadStateRtdb,
  subscribeTypingRtdb,
  syncDmRoomAccessRtdb,
  syncServerRoomAccessRtdb,
  togglePinMessageRtdb,
  toggleReactionRtdb,
  updatePresenceInRtdb,
  type PresenceRecord,
} from '../services/rtdbService';
import { DEMO_ONLY, MESSAGE_WRITES_PAUSED } from '../security/phase0';
import { covoReducer, INITIAL_STATE, type CovoAction } from '../state/covoReducer';
import type {
  Channel,
  DirectMessageThread,
  FriendRelation,
  Message,
  Server,
  ServerEvent,
  ServerPermissionsMap,
  ServerRole,
  User,
} from '../types/covo';
import {
  DEFAULT_MEMBER_PERMISSIONS,
  OWNER_PERMISSIONS,
  buildReactionSummary,
  extractInviteCode,
  canOpenServerChannel,
  getDmThreadId,
  getOtherParticipantId,
  normalizePermissionsMap,
  type RawReactionRecord,
} from '../utils/covoModel';
import {
  formatTypingSummary,
  loadLocalReadState,
  saveLocalReadState,
} from '../utils/rtdbModel';

export function useCovoSession(preview = DEMO_ONLY) {
  const [state, rawDispatch] = useReducer(covoReducer, INITIAL_STATE, (initial) => ({
    ...initial, appSettings: loadDeviceDisplayPreferences(initial.appSettings),
  }));
  useEffect(() => { if (!preview || DEMO_ONLY) saveDeviceDisplayPreferences(state.appSettings); }, [preview, state.appSettings]);
  const [authReady, setAuthReady] = useState(false);
  const cancelStartupRoster = useRef<() => void>(undefined);
  const [admittedUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [checkedUser, setCheckedUser] = useState<FirebaseUser | null>(null);
  const devicePending = admittedUser !== checkedUser ? admittedUser : null;
  const firebaseUser = devicePending ? null : admittedUser;
  useEffect(()=>{ if (!admittedUser) setCheckedUser(null); },[admittedUser]);
  const [pendingVerificationUser, setPendingVerificationUser] = useState<FirebaseUser | null>(null);
  const [accountGate, setAccountGate] = useState<{ user: FirebaseUser; status?: AccessStatus }>();
  const [serviceStatus, setServiceStatus] = useState<EffectiveServiceStatus>();
  const [accountRestrictions, setAccountRestrictions] = useState<AccountRestrictions>();
  const [accountRestrictionSnapshot, setAccountRestrictionSnapshot] = useState<{ user: FirebaseUser; value: AccountRestrictions | null }>();
  const observedAccountRestrictions = accountRestrictionSnapshot?.user === admittedUser ? accountRestrictionSnapshot?.value : undefined;
  const [demoMode, setDemoMode] = useState(preview);
  const [blocksReadyFor, setBlocksReadyFor] = useState<FirebaseUser>();
  const dmReleased = isFeatureReleased(serviceStatus, 'dm');
  const groupsReleased = isFeatureReleased(serviceStatus, 'groups');
  const { restored: restoredChat, waitingForRoles, cancelRestore } = useLastChat(
    firebaseConfig.projectId + '-' + (firebaseConfig.firestoreDatabaseId ?? '(default)'),
    !demoMode && state.appMode === 'firebase' && state.currentUserId === firebaseUser?.uid
      && !/^\/control\/?$/.test(location.pathname) ? firebaseUser.uid : undefined,
    state, rawDispatch, { dm: dmReleased, groups: groupsReleased, blocksReady: blocksReadyFor === firebaseUser },
    !demoMode && !/^\/control\/?$/.test(location.pathname) ? devicePending?.uid : undefined,
  );

  const presencePeers = state.activeNav === 'server'
    ? state.servers.find(server => server.id === state.activeServerId)?.memberIds ?? []
    : [...state.friends.filter(relation => relation.type === 'friend').map(relation => relation.userId),
      ...state.dmThreads.map(thread => thread.userId)];
  const blockedPresencePeers = new Set(state.friends.filter(relation => relation.type === 'blocked').map(relation => relation.userId));
  const livePresence = useLivePresence(
    !demoMode && state.appMode === 'firebase' && !/^\/control\/?$/.test(location.pathname) ? firebaseUser : null,
    auth.app, [...new Set(presencePeers)].filter(uid => !blockedPresencePeers.has(uid)).slice(0, 100),
    firebaseUser ? state.users[firebaseUser.uid]?.status : undefined,
  );
  const updateLivePresence = livePresence.update;

  const pendingSignupRef = useRef<{ displayName: string; handle: string } | null>(null);
  const pendingInviteRef = useRef<string | null>(
    typeof window !== 'undefined' ? extractInviteCode(window.location.search) : null,
  );
  const pendingTargetRef = useRef<{ serverId: string; channelId?: string } | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const userCacheRef = useRef<Record<string, User>>({});
  const profileReads = useRef(new WeakMap<Record<string, User>, Map<string, number>>());
  const pendingProfiles = useRef(new Set<string>());
  const pendingUnblocks = useRef(new Set<string>());
  const latestPresenceRef = useRef<Record<string, PresenceRecord>>({});
  const lastTypingEmitRef = useRef<number>(0);
  const typingClearTimerRef = useRef<number | null>(null);

  const ensureUsersCached = useCallback(async (uids: string[], refresh = false) => {
    const cache = userCacheRef.current;
    const pending = pendingProfiles.current;
    const reads = profileReads.current.get(cache) ?? new Map<string, number>();
    profileReads.current.set(cache, reads);
    const missing = [...new Set(uids)].filter(id => id && !pending.has(id) && (
      refresh ? Date.now() - (reads.get(id) ?? 0) >= 60_000 : !cache[id] && !stateRef.current.users[id]
    ));
    if (missing.length === 0) return;
    for (const id of missing) pending.add(id);
    for (let offset=0; offset<missing.length && userCacheRef.current===cache; offset+=30) {
      const fetchedEntries: Record<string, User> = {};
      await Promise.all(
        missing.slice(offset,offset+30).map(async (id) => {
        try {
          const u = await fetchPublicUser(id);
          if (u && userCacheRef.current === cache) {
            const live = latestPresenceRef.current[id];
            const mergedUser: User = live
              ? {
                  ...u,
                  status: live.status,
                  customStatus: live.customStatus !== undefined ? live.customStatus || undefined : u.customStatus,
                }
              : u;
            reads.set(id, Date.now());
            cache[id] = mergedUser;
            fetchedEntries[id] = mergedUser;
          }
        } catch {
          // Ignore individual user fetch failures
        } finally {
          pending.delete(id);
        }
      }),
    );
    if (userCacheRef.current === cache && Object.keys(fetchedEntries).length > 0) {
      rawDispatch({ type: 'UPSERT_USERS', users: fetchedEntries });
    }
    }
  }, []);

  const hydrateVerifiedUser = useCallback(async (user: FirebaseUser) => {
    setPendingVerificationUser(null);
    setDemoMode(false);
    if (/^\/control\/?$/.test(window.location.pathname)) {
      setFirebaseUser(user);
      return;
    }
    const service = loadServiceStatus(user).catch(() => undefined);
    try {
      const signupMeta = pendingSignupRef.current ?? pendingSignup(user.uid);
      const [{ publicUser, prefs }, status] = await Promise.all([
        ensureUserInitialized(user, signupMeta?.displayName, signupMeta?.handle),
        service,
      ]);
      if (auth.currentUser !== user) return;
      if (status?.maintenance.all) cancelStartupRoster.current?.();
      setServiceStatus(status);
      pendingSignupRef.current = null;
      clearSignup(user.uid);
      setAccountGate(undefined);
      setFirebaseUser(user);
      userCacheRef.current[user.uid] = publicUser;
      const cache = userCacheRef.current;
      const reads = profileReads.current.get(cache) ?? new Map<string, number>();
      reads.set(user.uid, Date.now());
      profileReads.current.set(cache, reads);
      rawDispatch({
        type: 'HYDRATE_FIREBASE_SESSION',
        uid: user.uid,
        publicUser,
        prefs,
      });

      if (!isRtdbEnabled) {
        const localRs = loadLocalReadState(user.uid);
        rawDispatch({ type: 'APPLY_RTDB_READ_STATE', readState: localRs });
      }

      if (pendingInviteRef.current) {
        const code = pendingInviteRef.current;
        pendingInviteRef.current = null;
        rawDispatch({ type: 'SET_MODAL', modal: { type: 'invite_preview', code } });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Firebase接続エラー';
      const serviceState = await service;
      if (auth.currentUser !== user) return;
      cancelStartupRoster.current?.();
      setServiceStatus(serviceState);
      if (msg === 'permission-denied' && securityConfigured) {
        const status = await requestSecurity<AccessStatus>(user, 'registration', AbortSignal.timeout(12_000), { op: 'status', sessionProtocol: 1 }).catch(() => undefined);
        if (auth.currentUser !== user) return;
        setFirebaseUser(null);
        setAccountGate({ user, status });
      } else {
        setFirebaseUser(null);
        setAccountGate({ user });
      }
    }
  }, []);

  const updateRegistration = useCallback(async (op: 'status' | 'admit' | 'apply', code?: string) => {
    const user = accountGate?.user;
    if (!user || auth.currentUser !== user) return;
    if (!securityConfigured && op === 'status') { await hydrateVerifiedUser(user); return; }
    const status = await requestSecurity<AccessStatus>(user, 'registration', AbortSignal.timeout(12_000), { op, sessionProtocol: 1, ...(code && { code }) });
    if (auth.currentUser !== user) return;
    setAccountGate({ user, status });
    if (status.admitted && !isAccountUnavailable(status.restrictions, Date.now())) await hydrateVerifiedUser(user);
  }, [accountGate, hydrateVerifiedUser]);

  // Auth listener
  useEffect(() => {
    if (preview) {
      setAuthReady(true);
      return;
    }
    let account: string | null | undefined;
    const unsub = onAuthStateChanged(auth, async (user) => {
      const nextAccount = user?.uid ?? null;
      cancelStartupRoster.current?.();
      cancelStartupRoster.current = undefined;
      if (account !== undefined && account !== nextAccount) {
        clearDiagnostics();
        setFirebaseUser(null);
        setAccountGate(undefined);
        setAccountRestrictions(undefined);
        setAccountRestrictionSnapshot(undefined);
        setServiceStatus(undefined);
        userCacheRef.current = {};
        pendingProfiles.current = new Set();
        rawDispatch({ type: 'RESET_TO_DEMO' });
      }
      account = nextAccount;
      if (!user) {
        setFirebaseUser(null);
        setPendingVerificationUser(null);
        setAccountGate(undefined);
        setAccountRestrictions(undefined);
        setAccountRestrictionSnapshot(undefined);
        setServiceStatus(undefined);
        pendingSignupRef.current = null;
        userCacheRef.current = {};
        pendingProfiles.current = new Set();
        rawDispatch({ type: 'RESET_TO_DEMO' });
        setAuthReady(true);
        return;
      }

      if (!hasLoginProof(user)) {
        setFirebaseUser(null);
        setPendingVerificationUser(user);
        setAuthReady(true);
        return;
      }

      if (!/^\/control\/?$/.test(location.pathname)) {
        const namespace = firebaseConfig.projectId + '-' + (firebaseConfig.firestoreDatabaseId ?? '(default)');
        cancelStartupRoster.current = preloadLoginDeviceRoster(user, namespace);
      }
      await hydrateVerifiedUser(user);
      if (auth.currentUser === user) setAuthReady(true);
    });
    return () => { unsub(); cancelStartupRoster.current?.(); };
  }, [hydrateVerifiedUser, preview]);

  useEffect(() => {
    if (!admittedUser || preview) return;
    const user = admittedUser;
    let active = true;
    const stop = onSnapshot(doc(db, 'accountRestrictions', user.uid), { includeMetadataChanges: true }, (snapshot) => {
      if (!active || auth.currentUser !== user) return;
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        setAccountRestrictionSnapshot(undefined);
        return;
      }
      const restrictions = snapshot.data() as AccountRestrictions | undefined;
      setAccountRestrictionSnapshot({ user, value: restrictions ?? null });
      setAccountRestrictions(restrictions);
      const cutoff = restrictions?.sessionsRevokedThrough;
      if (!cutoff) return;
      void user.getIdTokenResult().then(async (token) => {
        if (active && auth.currentUser === user && Number(token.claims.auth_time ?? 0) <= cutoff) await signOut(auth);
      }).catch(() => undefined);
    }, error => {
      if (active && auth.currentUser === user) setAccountRestrictionSnapshot(undefined);
      recordFirestoreDiagnostic(error.code);
    });
    return () => { active = false; stop(); };
  }, [admittedUser, preview]);

  // RTDB Presence + Read State listeners (when RTDB is configured)
  useEffect(() => {
    if (!firebaseUser || demoMode || state.appMode !== 'firebase' || !isRtdbEnabled) return;
    const uid = firebaseUser.uid;
    const me = stateRef.current.users[uid];

    const unsubConn = setupPresenceWithOnDisconnect(uid, me?.status ?? 'online', me?.customStatus);
    const unsubPresence = subscribePresenceRtdb((presenceMap) => {
      latestPresenceRef.current = presenceMap;
      rawDispatch({ type: 'APPLY_PRESENCE_MAP', presence: presenceMap });
    });
    const unsubRead = subscribeReadStateRtdb(uid, (readState) => {
      rawDispatch({ type: 'APPLY_RTDB_READ_STATE', readState });
    });

    return () => {
      unsubConn();
      unsubPresence();
      unsubRead();
    };
  }, [firebaseUser, demoMode, state.appMode]);

  // Listen to Friendships & Blocked Users in Firestore
  useEffect(() => {
    if (!firebaseUser || demoMode || state.appMode !== 'firebase') return;
    const uid = firebaseUser.uid;

    let latestFriendDocs: Array<{
      otherUid: string;
      status: 'pending' | 'accepted';
      requesterId: string;
    }> = [];
    let latestBlockedIds = new Set<string>();

    const emitRelations = () => {
      const relations: FriendRelation[] = [];
      const seen = new Set<string>();

      for (const bUid of latestBlockedIds) {
        seen.add(bUid);
        relations.push({ userId: bUid, type: 'blocked' });
      }

      for (const rec of latestFriendDocs) {
        if (seen.has(rec.otherUid)) continue;
        seen.add(rec.otherUid);
        relations.push({
          userId: rec.otherUid,
          type:
            rec.status === 'accepted'
              ? 'friend'
              : rec.requesterId === uid
                ? 'pending_out'
                : 'pending_in',
        });
      }

      void ensureUsersCached(Array.from(seen));
      rawDispatch({ type: 'SET_FRIEND_RELATIONS', relations });
    };

    const unsubFriends = onSnapshot(
      query(collection(db, 'friendships'), where('users', 'array-contains', uid), limit(50)),
      (snap) => {
        latestFriendDocs = snap.docs
          .map((d) => {
            const data = d.data();
            const users = Array.isArray(data.users) ? data.users.map(String) : [];
            const otherUid = getOtherParticipantId(users, uid) ?? '';
            return {
              otherUid,
              status: data.status === 'accepted' ? ('accepted' as const) : ('pending' as const),
              requesterId: String(data.requesterId ?? ''),
            };
          })
          .filter((r) => Boolean(r.otherUid));
        emitRelations();
      },
      () => undefined,
    );

    const unsubBlocked = onSnapshot(
      query(collection(db, 'users_private', uid, 'blocked'), limit(50)),
      (snap) => {
        latestBlockedIds = new Set(snap.docs.map((d) => d.id));
        emitRelations();
        setBlocksReadyFor(firebaseUser);
      },
      () => undefined,
    );

    return () => {
      unsubFriends();
      unsubBlocked();
    };
  }, [firebaseUser, demoMode, state.appMode, ensureUsersCached]);

  const refreshServerDetails = useRef<(() => void) | null>(null);
  const modalServerId = state.activeModal && 'serverId' in state.activeModal ? state.activeModal.serverId : '';
  const detailServerId = state.activeNav === 'server' ? state.activeServerId : '';
  const eventServerId = state.activeModal?.type === 'server_events' ? state.activeModal.serverId : '';
  const rememberedDetailId = useRef(detailServerId);
  rememberedDetailId.current = detailServerId;
  const detailIds = useRef<string[]>([]);
  detailIds.current = [detailServerId, modalServerId, waitingForRoles].filter(Boolean);
  const eventServer = useRef(eventServerId);
  eventServer.current = eventServerId;

  // Keep server navigation live and load detail subscriptions for the screens that use them.
  useEffect(() => {
    if (!firebaseUser || demoMode || state.appMode !== 'firebase') return;

    const uid = firebaseUser.uid;
    const serverUnsubs = new Map<
      string,
      {
        meta: Unsubscribe;
        channels: Unsubscribe;
        details?: Unsubscribe;
        detailsExpiry?: number;
        events?: Unsubscribe;
      }
    >();
    const serverMap = new Map<
      string,
      {
        id: string;
        name: string;
        shortName: string;
        accentColor: string;
        description: string;
        ownerId: string;
        suspended: boolean;
        deletionJob: boolean;
        channels: Channel[];
        memberIds: string[];
        memberWatchFailed?: boolean;
        memberDetailsReady?: boolean;
        roles: ServerRole[];
        events?: ServerEvent[] | null;
        memberRoles: Record<string, string[]>;
        memberPermissions: Record<string, ServerPermissionsMap>;
        memberTimeouts: Record<string, number>;
        memberJoinedAt: Record<string, number>;
      }
    >();

    const emitServers = () => {
      const list: Server[] = Array.from(serverMap.values()).map((s) => ({
        id: s.id,
        name: s.name,
        shortName: s.shortName,
        accentColor: s.accentColor,
        description: s.description,
        ownerId: s.ownerId,
        suspended: s.suspended,
        deletionJob: s.deletionJob,
        categories: [
          {
            id: 'cat_text',
            serverId: s.id,
            name: 'テキストチャンネル',
            collapsed: false,
          },
        ],
        channels: s.channels,
        memberIds: s.memberIds,
        memberWatchFailed: s.memberWatchFailed,
        memberDetailsReady: s.memberDetailsReady,
        roles: s.roles,
        events: s.events,
        memberRoles: s.memberRoles,
        memberPermissions: s.memberPermissions,
        memberTimeouts: s.memberTimeouts,
        memberJoinedAt: s.memberJoinedAt,
      }));
      rawDispatch({ type: 'SET_SERVERS', servers: list });
    };

    const detachServer = (srvId: string) => {
      const handles = serverUnsubs.get(srvId);
      if (handles) {
        handles.meta();
        handles.channels();
        window.clearTimeout(handles.detailsExpiry);
        handles.details?.();
        handles.events?.();
        serverUnsubs.delete(srvId);
      }
      serverMap.delete(srvId);
    };

    function subscribeDetails(srvId: string): Unsubscribe {
      const membersUnsub = onSnapshot(
        query(collection(db, 'servers', srvId, 'members'), limit(50)),
        (memSnap) => {
          const cur = serverMap.get(srvId);
          if (!cur) return;
          const ids = memSnap.docs.map((d) => d.id);
          const nextRolesMap: Record<string, string[]> = {};
          const nextPermsMap: Record<string, ServerPermissionsMap> = {};
          const nextTimeouts: Record<string, number> = {};
          const nextJoinedAt: Record<string, number> = {};
          const nextNicksMap: Record<string, string> = {};

          for (const d of memSnap.docs) {
            const mData = d.data();
            nextRolesMap[d.id] = Array.isArray(mData.roleIds)
              ? mData.roleIds.map(String)
              : [];
            const isOwnerRole = mData.role === 'owner' || d.id === cur.ownerId;
            nextPermsMap[d.id] = isOwnerRole
              ? { ...OWNER_PERMISSIONS }
              : normalizePermissionsMap(
                  (mData.permissions as Partial<ServerPermissionsMap> | undefined) ?? undefined,
                  DEFAULT_MEMBER_PERMISSIONS,
                );
            if (typeof mData.timeoutUntil === 'number' && mData.timeoutUntil > 0) nextTimeouts[d.id] = mData.timeoutUntil;
            if (mData.joinedAt instanceof Timestamp) nextJoinedAt[d.id] = Math.floor(mData.joinedAt.toMillis());
            nextNicksMap[d.id] = typeof mData.nickname === 'string' ? mData.nickname : '';
          }

          cur.memberWatchFailed = false;
          cur.memberDetailsReady = true;
          cur.memberIds = ids;
          cur.memberRoles = nextRolesMap;
          cur.memberPermissions = nextPermsMap;
          cur.memberTimeouts = nextTimeouts;
          cur.memberJoinedAt = nextJoinedAt;
          void ensureUsersCached(ids);
          rawDispatch({ type: 'UPSERT_SERVER_NICKNAMES', serverId: srvId, nicknames: nextNicksMap });
          emitServers();

          if (isRtdbEnabled && cur.ownerId) {
            const callerIsOwner = cur.ownerId === uid;
            const myPerms = nextPermsMap[uid] ?? DEFAULT_MEMBER_PERMISSIONS;
            const callerIsManager = !callerIsOwner && Boolean(myPerms.administrator || myPerms.manageRoles);

            if (callerIsOwner || callerIsManager) {
              for (const mId of ids) {
                const isTargetOwner = mId === cur.ownerId;
                if (isTargetOwner && !callerIsOwner) continue;
                void syncServerRoomAccessRtdb({
                  serverId: srvId,
                  callerUid: uid,
                  targetUid: mId,
                  isTargetOwner,
                  permissions: nextPermsMap[mId] ?? DEFAULT_MEMBER_PERMISSIONS,
                  callerIsOwner,
                  callerIsManager,
                });
              }
            } else if (ids.includes(uid)) {
              void syncServerRoomAccessRtdb({
                serverId: srvId,
                callerUid: uid,
                targetUid: uid,
                isTargetOwner: false,
                permissions: myPerms,
                callerIsOwner: false,
              });
            }
          }
        },
        () => {
          const cur = serverMap.get(srvId);
          if (!cur) return;
          cur.memberWatchFailed = true;
          emitServers();
        },
      );

      const rolesUnsub = onSnapshot(
        query(collection(db, 'servers', srvId, 'roles'), limit(30)),
        (roleSnap) => {
          const cur = serverMap.get(srvId);
          if (!cur) return;
          cur.roles = roleSnap.docs
            .map((d) => mapRoleDoc(srvId, d.id, d.data()))
            .sort((a, b) => b.position - a.position);
          emitServers();
        },
        () => undefined,
      );

      return () => { membersUnsub(); rolesUnsub(); };
    }

    function subscribeEvents(srvId: string): Unsubscribe {
      return onSnapshot(
        query(collection(db, 'servers', srvId, 'events'), limit(30)),
        (evSnap) => {
          const cur = serverMap.get(srvId);
          if (!cur) return;
          cur.events = evSnap.docs
            .map((d) => mapServerEventDoc(srvId, d.id, d.data()))
            .sort((a, b) => a.startAt.localeCompare(b.startAt));
          emitServers();
        },
        () => {
          const cur = serverMap.get(srvId);
          if (!cur) return;
          cur.events = null;
          emitServers();
        },
      );
    }

    const stopDetails = (handles: { details?: Unsubscribe; detailsExpiry?: number }) => {
      window.clearTimeout(handles.detailsExpiry);
      handles.detailsExpiry = undefined;
      handles.details?.();
      handles.details = undefined;
    };
    let lastVisitedServer = '';
    const syncDetailSubscriptions = () => {
      const wanted = new Set(detailIds.current);
      if (rememberedDetailId.current) lastVisitedServer = rememberedDetailId.current;
      for (const [id, handles] of serverUnsubs) {
        if (wanted.has(id)) {
          window.clearTimeout(handles.detailsExpiry);
          handles.detailsExpiry = undefined;
          handles.details ??= subscribeDetails(id);
        } else if (handles.details && !document.hidden && id === lastVisitedServer && !wanted.size) {
          handles.detailsExpiry ??= window.setTimeout(() => stopDetails(handles), 12_000);
        } else if (handles.details) {
          stopDetails(handles);
        }
        if (eventServer.current === id) {
          handles.events ??= subscribeEvents(id);
        } else if (handles.events) {
          handles.events();
          handles.events = undefined;
        }
      }
    };
    refreshServerDetails.current = syncDetailSubscriptions;
    document.addEventListener('visibilitychange', syncDetailSubscriptions);

    const unsubJoined = onSnapshot(
      collection(db, 'users_private', uid, 'joinedServers'),
      (snap) => {
        const joinedIds = new Set(snap.docs.map((d) => d.id));

        for (const srvId of Array.from(serverUnsubs.keys())) {
          if (!joinedIds.has(srvId)) {
            detachServer(srvId);
          }
        }

        for (const srvId of joinedIds) {
          if (serverUnsubs.has(srvId)) continue;

          serverMap.set(srvId, {
            id: srvId,
            name: 'サーバー',
            shortName: 'CV',
            accentColor: '#5865F2',
            description: '',
            ownerId: '',
            suspended: false,
            deletionJob: false,
            channels: [],
            memberIds: [uid],
            roles: [],
            memberRoles: {},
            memberPermissions: {},
            memberTimeouts: {},
            memberJoinedAt: {},
          });

          const metaUnsub = onSnapshot(
            doc(db, 'servers', srvId),
            { includeMetadataChanges: true },
            (srvSnap) => {
              if (!srvSnap.exists()) {
                if (srvSnap.metadata.fromCache || srvSnap.metadata.hasPendingWrites) return;
                detachServer(srvId);
                emitServers();
                void cleanupStaleJoinedServer(uid, srvId);
                return;
              }
              const data = srvSnap.data();
              const cur = serverMap.get(srvId);
              if (!cur) return;
              cur.name = String(data.name ?? 'サーバー');
              cur.shortName = String(data.shortName ?? 'CV');
              cur.accentColor = String(data.accentColor ?? '#5865F2');
              cur.description = String(data.description ?? '');
              cur.ownerId = typeof data.ownerId === 'string' ? data.ownerId : '';
              cur.suspended = data.suspended === true;
              cur.deletionJob = data.deletionJob === true;
              if (isRtdbEnabled && cur.ownerId === uid) {
                void syncServerRoomAccessRtdb({
                  serverId: srvId,
                  callerUid: uid,
                  targetUid: uid,
                  isTargetOwner: true,
                  permissions: OWNER_PERMISSIONS,
                  callerIsOwner: true,
                });
              }
              emitServers();
            },
            () => {
              detachServer(srvId);
              emitServers();
            },
          );

          const channelsUnsub = onSnapshot(
            query(collection(db, 'servers', srvId, 'channels'), orderBy('createdAt', 'asc'), limit(50)),
            (chSnap) => {
              const cur = serverMap.get(srvId);
              if (!cur) return;
              cur.channels = chSnap.docs.map((d) => mapChannelDoc(srvId, d.id, d.data()));
              emitServers();
            },
            () => undefined,
          );

          serverUnsubs.set(srvId, { meta: metaUnsub, channels: channelsUnsub });
        }

        syncDetailSubscriptions();
        emitServers();
      },
      (err) => {
        recordFirestoreDiagnostic(err.code);
        rawDispatch({ type: 'SET_CONNECTION_ERROR', error: err.message });
      },
    );

    return () => {
      refreshServerDetails.current = null;
      document.removeEventListener('visibilitychange', syncDetailSubscriptions);
      unsubJoined();
      for (const srvId of Array.from(serverUnsubs.keys())) {
        detachServer(srvId);
      }
      serverUnsubs.clear();
    };
  }, [firebaseUser, demoMode, state.appMode, ensureUsersCached]);

  useEffect(() => {
    refreshServerDetails.current?.();
  }, [detailServerId, modalServerId, eventServerId, waitingForRoles]);

  // Deterministically select newly created/joined server or channel once snapshot arrives
  useEffect(() => {
    const pending = pendingTargetRef.current;
    if (!pending) return;
    const srv = state.servers.find((s) => s.id === pending.serverId);
    if (!srv) return;
    if (pending.channelId) {
      const ch = srv.channels.find((c) => c.id === pending.channelId);
      if (!ch) return;
      pendingTargetRef.current = null;
      rawDispatch({ type: 'SELECT_CHANNEL', serverId: srv.id, channelId: ch.id });
    } else if (srv.channels.length > 0) {
      pendingTargetRef.current = null;
      rawDispatch({ type: 'SELECT_SERVER', serverId: srv.id });
    }
  }, [state.servers]);

  const confirmedThreads = useRef(new Set<string>());
  // Listen to 1-on-1 DM threads
  useEffect(() => {
    if (!firebaseUser || demoMode || state.appMode !== 'firebase' || !dmReleased) return;
    const uid = firebaseUser.uid;
    const q = query(
      collection(db, 'dmThreads'),
      where('participantIds', 'array-contains', uid),
    );

    let emitted = false;
    const unsub = onSnapshot(
      q,
      { includeMetadataChanges: true },
      (snap) => {
        confirmedThreads.current = snap.metadata.fromCache || snap.metadata.hasPendingWrites
          ? new Set() : new Set(snap.docs.map(row => row.id));
        if (emitted && !snap.docChanges().length) return;
        emitted = true;
        const rawList = snap.docs
          .map((d) => {
            const data = d.data();
            const participants = Array.isArray(data.participantIds)
              ? data.participantIds.map(String)
              : [];
            const otherUid = getOtherParticipantId(participants, uid) ?? uid;
            return {
              id: d.id,
              userId: otherUid,
              unreadCount: 0,
              lastMessagePreview:
                typeof data.lastMessageText === 'string' && data.lastMessageText
                  ? data.lastMessageText
                  : undefined,
              updatedAtMs: new Date(timestampToIso(data.updatedAt)).getTime(),
            };
          })
          .sort((a, b) => b.updatedAtMs - a.updatedAtMs);

        const threads: DirectMessageThread[] = rawList.map(({ updatedAtMs: _u, ...rest }) => rest);
        if (isRtdbEnabled) {
          for (const change of snap.docChanges()) {
            if (change.type === 'added') void syncDmRoomAccessRtdb(change.doc.id, uid);
          }
        }
        void ensureUsersCached(threads.map((t) => t.userId));
        rawDispatch({ type: 'SET_DM_THREADS', dmThreads: threads });
      },
      (err) => {
        confirmedThreads.current.clear();
        rawDispatch({ type: 'SET_CONNECTION_ERROR', error: err.message });
      },
    );

    return () => {
      confirmedThreads.current.clear();
      unsub();
    };
  }, [firebaseUser, demoMode, state.appMode, ensureUsersCached, dmReleased]);

  // Listen to active channel or active DM messages + reactions + typing (RTDB primary, Firestore fallback)
  const activeDmThreadId =
    state.activeNav === 'dm' && typeof state.dmSubView === 'object'
      ? state.dmSubView.threadId
      : '';
  const selectedServer = state.activeNav === 'server' ? state.servers.find((server) => server.id === state.activeServerId) : undefined;
  // The reducer can change the background server selection while a DM stays open.
  // Only the visible, permitted room should control the live history listener.
  const selectedChannel = selectedServer?.channels.find((channel) => channel.id === state.activeChannelId);
  const activeChannelType = selectedServer && selectedChannel && groupsReleased && !selectedServer.suspended
    && !selectedServer.deletionJob && canOpenServerChannel(selectedServer, state.currentUserId, selectedChannel)
    ? selectedChannel.type : undefined;
  const historyServerId = activeChannelType ? state.activeServerId : '';
  const historyChannelId = activeChannelType ? state.activeChannelId : '';
  const historyDmId = dmReleased ? activeDmThreadId : '';
  const emptyArchives = useMemo(() => new Map<string, number>(), [firebaseUser, state.appMode]);

  useEffect(() => {
    if (!firebaseUser || demoMode || state.appMode !== 'firebase') return;
    const uid = firebaseUser.uid;

    const isServerRoom = Boolean(historyServerId);
    const isDmRoom = Boolean(historyDmId);
    if (!isServerRoom && !isDmRoom) return;

    const targetId = historyChannelId || historyDmId;
    rawDispatch({ type: 'SET_MESSAGES_LOADING', loading: true });

    let latestMsgs: Message[] = [];
    let latestReactions: Record<string, Message['reactions']> = {};

    const emitMerged = () => {
      const merged = latestMsgs.map((m) => ({
        ...m,
        reactions: latestReactions[m.id] ?? [],
      }));
      rawDispatch({ type: 'SET_CHANNEL_MESSAGES', serverId: historyServerId, channelId: targetId, messages: merged });
    };

    if (isRtdbEnabled) {
      const mode = isServerRoom ? 'server' : 'dm';
      const srvId = isServerRoom ? historyServerId : undefined;
      if (isDmRoom) {
        void syncDmRoomAccessRtdb(historyDmId, uid);
      }

      const unsubMsgs = subscribeMessagesRtdb({
        mode,
        serverId: srvId,
        channelOrThreadId: targetId,
        onMessages: (msgs) => {
          latestMsgs = msgs;
          const authorIds = Array.from(new Set(msgs.map((m) => m.authorId)));
          void ensureUsersCached(authorIds);
          emitMerged();
        },
        onError: (err) => {
          rawDispatch({ type: 'SET_MESSAGES_LOADING', loading: false });
          rawDispatch({ type: 'SET_CONNECTION_ERROR', error: err.message });
        },
      });

      const unsubReactions = subscribeReactionsRtdb({
        mode,
        serverId: srvId,
        channelOrThreadId: targetId,
        onReactions: (records) => {
          latestReactions = buildReactionSummary(records, uid);
          emitMerged();
        },
      });

      const unsubTyping = subscribeTypingRtdb({
        mode,
        serverId: srvId,
        channelOrThreadId: targetId,
        currentUid: uid,
        onTyping: (records) => {
          rawDispatch({
            type: 'SET_ROOM_TYPING',
            roomId: targetId,
            summary: formatTypingSummary(records),
          });
        },
      });

      return () => {
        unsubMsgs();
        unsubReactions();
        unsubTyping();
        rawDispatch({ type: 'SET_ROOM_TYPING', roomId: targetId, summary: '' });
      };
    }

    const msgsCol = isServerRoom
      ? collection(db, 'servers', historyServerId, 'channels', historyChannelId, 'messages')
      : collection(db, 'dmThreads', historyDmId, 'messages');

    const reactionsCol = isServerRoom
      ? collection(db, 'servers', historyServerId, 'channels', historyChannelId, 'reactions')
      : collection(db, 'dmThreads', historyDmId, 'reactions');

    const secureHistory = isDmRoom || activeChannelType === 'text' || activeChannelType === 'announcement';
    // Both legacy collections prohibit client creates. Remember only confirmed
    // empty results for quick returns. Never cache an error or a message here.
    if (secureHistory && (emptyArchives.get(msgsCol.path) ?? 0) > performance.now()) {
      emitMerged();
      return;
    }
    const unsubMsgs = onSnapshot(
      query(msgsCol, orderBy('createdAt', 'desc'), limit(secureHistory ? 1 : 60)),
      { includeMetadataChanges: secureHistory },
      (snap) => {
        if (secureHistory && !snap.metadata.fromCache && !snap.metadata.hasPendingWrites) {
          emptyArchives.delete(msgsCol.path);
          if (snap.empty) {
            emptyArchives.set(msgsCol.path, performance.now() + 300_000);
            if (emptyArchives.size > 64) emptyArchives.delete(emptyArchives.keys().next().value!);
          }
        }
        latestMsgs = snap.docs.map((d) => mapMessageDoc(d.id, d.data())).reverse();
        if (!secureHistory) void ensureUsersCached([...new Set(latestMsgs.map((m) => m.authorId))]);
        emitMerged();
      },
      (err) => {
        if (err.code === 'permission-denied') {
          latestMsgs = [];
          emitMerged();
        }
        rawDispatch({ type: 'SET_MESSAGES_LOADING', loading: false });
        if (err.code !== 'permission-denied') rawDispatch({ type: 'SET_CONNECTION_ERROR', error: err.message });
      },
    );

    // Secure chat shows legacy text only. Its reactions travel with the encrypted messages.
    if (isDmRoom || activeChannelType === 'text' || activeChannelType === 'announcement') return unsubMsgs;

    const unsubReactions = onSnapshot(
      query(reactionsCol, limit(200)),
      (snap) => {
        const records: RawReactionRecord[] = snap.docs.map((d) => {
          const data = d.data();
          return {
            messageId: String(data.messageId ?? ''),
            userId: String(data.userId ?? ''),
            emoji: String(data.emoji ?? ''),
          };
        });
        latestReactions = buildReactionSummary(records, uid);
        emitMerged();
      },
      () => undefined,
    );

    return () => {
      unsubMsgs();
      unsubReactions();
    };
  }, [
    firebaseUser,
    demoMode,
    state.appMode,
    historyServerId,
    historyChannelId,
    historyDmId,
    activeChannelType,
    emptyArchives,
    ensureUsersCached,
  ]);

  const notifyTyping = useCallback(
    (roomId: string, active: boolean) => {
      if (!firebaseUser || demoMode || stateRef.current.appMode !== 'firebase' || !isRtdbEnabled) {
        return;
      }
      const curState = stateRef.current;
      const isDm = curState.activeNav === 'dm';
      const me = curState.users[firebaseUser.uid];
      const displayName = me?.displayName ?? 'ユーザー';

      if (!active) {
        if (typingClearTimerRef.current) {
          window.clearTimeout(typingClearTimerRef.current);
          typingClearTimerRef.current = null;
        }
        lastTypingEmitRef.current = 0;
        void setTypingStateRtdb({
          mode: isDm ? 'dm' : 'server',
          serverId: isDm ? undefined : curState.activeServerId,
          channelOrThreadId: roomId,
          uid: firebaseUser.uid,
          displayName,
          isTyping: false,
        });
        return;
      }

      const now = Date.now();
      if (now - lastTypingEmitRef.current >= 2200) {
        lastTypingEmitRef.current = now;
        void setTypingStateRtdb({
          mode: isDm ? 'dm' : 'server',
          serverId: isDm ? undefined : curState.activeServerId,
          channelOrThreadId: roomId,
          uid: firebaseUser.uid,
          displayName,
          isTyping: true,
        });
      }
      if (typingClearTimerRef.current) {
        window.clearTimeout(typingClearTimerRef.current);
      }
      typingClearTimerRef.current = window.setTimeout(() => {
        void setTypingStateRtdb({
          mode: isDm ? 'dm' : 'server',
          serverId: isDm ? undefined : curState.activeServerId,
          channelOrThreadId: roomId,
          uid: firebaseUser.uid,
          displayName,
          isTyping: false,
        });
      }, 3500);
    },
    [firebaseUser, demoMode],
  );

  const persistLocalFallbackReadState = useCallback(
    (uid: string, nextPatch: Partial<{ channels: Record<string, number>; dms: Record<string, number>; mutedChannels: string[]; mutedServers: string[] }>) => {
      if (isRtdbEnabled) return;
      const cur = stateRef.current;
      saveLocalReadState(uid, {
        channels: nextPatch.channels ?? cur.lastReadByChannel,
        dms: nextPatch.dms ?? cur.lastReadByDm,
        mutedChannels: nextPatch.mutedChannels ?? cur.mutedChannelIds,
        mutedServers: nextPatch.mutedServers ?? cur.mutedServerIds,
      });
    },
    [],
  );

  const dispatchWithSync: React.Dispatch<CovoAction> = useCallback(
    (action) => {
      const curState = stateRef.current;
      if (curState.appMode !== 'firebase' || !firebaseUser || demoMode) {
        rawDispatch(action);
        if (action.type === 'MARK_SERVER_READ') action.done?.(true);
        if (action.type === 'REMOVE_FRIEND_RELATION' && curState.friends.some((relation) =>
          relation.type === 'blocked' && relation.userId === action.userId)) {
          rawDispatch({ type: 'SHOW_TOAST', message: 'ブロックを解除しました' });
        }
        return;
      }

      const uid = firebaseUser.uid;

      if (action.type === 'SELECT_HOME' || action.type === 'SELECT_SERVER' || action.type === 'SELECT_CHANNEL'
        || action.type === 'SELECT_DISCOVER' || action.type === 'OPEN_DM_WITH_USER' || action.type === 'CLOSE_DM_THREAD') cancelRestore();
      switch (action.type) {
        case 'SEND_MESSAGE':
        case 'EDIT_MESSAGE':
          rawDispatch({ type: 'SHOW_TOAST', message: MESSAGE_WRITES_PAUSED });
          return;

        case 'DELETE_MESSAGE': {
          const isDm = curState.activeNav === 'dm';
          const delPromise = isRtdbEnabled
            ? deleteMessageRtdb({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
              })
            : deleteMessageInFirestore({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
              });
          void delPromise
            .then(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: 'メッセージを削除しました' });
            })
            .catch(() => {
              rawDispatch({
                type: 'SHOW_TOAST',
                message: 'メッセージ削除に失敗しました（削除権限をご確認ください）',
              });
            });
          return;
        }

        case 'TOGGLE_PIN_MESSAGE': {
          const isDm = curState.activeNav === 'dm';
          const list = curState.messages[action.channelId] ?? [];
          const target = list.find((m) => m.id === action.messageId);
          const pinPromise = isRtdbEnabled
            ? togglePinMessageRtdb({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
                nextPinned: !target?.pinned,
              })
            : togglePinMessageInFirestore({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
                nextPinned: !target?.pinned,
              });
          void pinPromise.catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'ピン留め更新に失敗しました（権限をご確認ください）',
            });
          });
          return;
        }

        case 'TOGGLE_REACTION': {
          const isDm = curState.activeNav === 'dm';
          const list = curState.messages[action.channelId] ?? [];
          const msg = list.find((m) => m.id === action.messageId);
          const currentlyReacted =
            msg?.reactions.find((r) => r.emoji === action.emoji)?.reactedByMe ?? false;
          const reactPromise = isRtdbEnabled
            ? toggleReactionRtdb({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
                userId: uid,
                emoji: action.emoji,
                currentlyReacted,
              })
            : toggleReactionInFirestore({
                mode: isDm ? 'dm' : 'server',
                serverId: isDm ? undefined : curState.activeServerId,
                channelOrThreadId: action.channelId,
                messageId: action.messageId,
                userId: uid,
                emoji: action.emoji,
                currentlyReacted,
              });
          void reactPromise.catch(() => {
            rawDispatch({ type: 'SHOW_TOAST', message: 'リアクション更新に失敗しました' });
          });
          return;
        }

        case 'SELECT_CHANNEL': {
          rawDispatch(action);
          if (isRtdbEnabled) {
            void markChannelReadRtdb(uid, action.channelId);
          } else {
            persistLocalFallbackReadState(uid, {
              channels: { ...curState.lastReadByChannel, [action.channelId]: Date.now() },
            });
          }
          return;
        }

        case 'SELECT_SERVER': {
          rawDispatch(action);
          const srv = curState.servers.find((s) => s.id === action.serverId);
          const firstCh = srv?.channels.find((c) => c.type !== 'voice') ?? srv?.channels[0];
          if (firstCh) {
            if (isRtdbEnabled) {
              void markChannelReadRtdb(uid, firstCh.id);
            } else {
              persistLocalFallbackReadState(uid, {
                channels: { ...curState.lastReadByChannel, [firstCh.id]: Date.now() },
              });
            }
          }
          return;
        }

        case 'SELECT_HOME': {
          rawDispatch(action);
          if (action.subView && typeof action.subView === 'object' && 'threadId' in action.subView) {
            const tId = action.subView.threadId;
            const peer = curState.dmThreads.find(thread => thread.id === tId)?.userId;
            if (peer) void ensureUsersCached([peer], true);
            if (isRtdbEnabled) {
              void markDmReadRtdb(uid, tId);
            } else {
              persistLocalFallbackReadState(uid, {
                dms: { ...curState.lastReadByDm, [tId]: Date.now() },
              });
            }
          }
          return;
        }

        case 'MARK_CHANNEL_READ': {
          rawDispatch(action);
          if (isRtdbEnabled) {
            void markChannelReadRtdb(uid, action.channelId);
          } else {
            persistLocalFallbackReadState(uid, {
              channels: { ...curState.lastReadByChannel, [action.channelId]: Date.now() },
            });
          }
          return;
        }

        case 'MARK_SERVER_READ': {
          rawDispatch(action);
          const srv = curState.servers.find((s) => s.id === action.serverId);
          const now = Date.now();
          const nextChMap = { ...curState.lastReadByChannel };
          const writes = srv?.channels.map((c) => {
            nextChMap[c.id] = now;
            if (isRtdbEnabled) return markChannelReadRtdb(uid, c.id, true);
          });
          if (!isRtdbEnabled) {
            persistLocalFallbackReadState(uid, { channels: nextChMap });
          }
          void Promise.all(writes ?? []).then(() => action.done?.(!!srv), () => {
            action.done?.(false);
            rawDispatch({ type: 'SHOW_TOAST', message: '既読にできませんでした。' });
          });
          return;
        }

        case 'MARK_DM_READ': {
          rawDispatch(action);
          if (isRtdbEnabled) {
            void markDmReadRtdb(uid, action.threadId);
          } else {
            persistLocalFallbackReadState(uid, {
              dms: { ...curState.lastReadByDm, [action.threadId]: Date.now() },
            });
          }
          return;
        }

        case 'TOGGLE_MUTE_CHANNEL': {
          const nextMuted = !curState.mutedChannelIds.includes(action.channelId);
          rawDispatch(action);
          if (isRtdbEnabled) {
            void setChannelMuteRtdb(uid, action.channelId, nextMuted);
          } else {
            const nextList = nextMuted
              ? [...curState.mutedChannelIds, action.channelId]
              : curState.mutedChannelIds.filter((id) => id !== action.channelId);
            persistLocalFallbackReadState(uid, { mutedChannels: nextList });
          }
          return;
        }

        case 'TOGGLE_MUTE_SERVER': {
          const nextMuted = !curState.mutedServerIds.includes(action.serverId);
          rawDispatch(action);
          if (isRtdbEnabled) {
            void setServerMuteRtdb(uid, action.serverId, nextMuted);
          } else {
            const nextList = nextMuted
              ? [...curState.mutedServerIds, action.serverId]
              : curState.mutedServerIds.filter((id) => id !== action.serverId);
            persistLocalFallbackReadState(uid, { mutedServers: nextList });
          }
          return;
        }

        case 'ADD_SERVER': {
          void createServerInFirestore(uid, action.name, action.accentColor)
            .then(({ serverId, channelId }) => {
              pendingTargetRef.current = { serverId, channelId };
              if (isRtdbEnabled) {
                void syncServerRoomAccessRtdb({
                  serverId,
                  callerUid: uid,
                  targetUid: uid,
                  isTargetOwner: true,
                  permissions: OWNER_PERMISSIONS,
                  callerIsOwner: true,
                });
              }
              rawDispatch({ type: 'SET_MODAL', modal: null });
              rawDispatch({
                type: 'SHOW_TOAST',
                message: `サーバー「${action.name.trim() || '新しいサーバー'}」を作成しました`,
              });
            })
            .catch((error) => {
              const message = error?.message === 'SERVER_CREATION_LIMIT' ? '作成できるサーバーは1アカウントにつき3件までです。'
                : error?.message === 'SERVER_OWNERSHIP_PENDING' ? 'サーバーの作成枠を準備しています。'
                : 'サーバー作成に失敗しました';
              if (action.onError) action.onError(message);
              else rawDispatch({ type: 'SHOW_TOAST', message });
            });
          return;
        }

        case 'UPDATE_SERVER_OVERVIEW': {
          rawDispatch(action);
          void updateServerOverviewInFirestore(action.serverId, {
            name: action.name,
            description: action.description,
            accentColor: action.accentColor,
          }).catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'サーバー設定の保存に失敗しました（管理権限をご確認ください）',
            });
          });
          return;
        }

        case 'DELETE_SERVER': {
          void deleteServerInFirestore(uid, action.serverId).then(() => rawDispatch(action)).catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'サーバー削除に失敗しました（オーナーのみ実行できます）',
            });
          });
          return;
        }

        case 'UPSERT_SERVER_ROLE':
        case 'DELETE_SERVER_ROLE':
        case 'SET_MEMBER_ROLES':
        case 'KICK_MEMBER': {
          const server = curState.servers.find((item) => item.id === action.serverId);
          const command = action.type === 'UPSERT_SERVER_ROLE' ? { op: 'saveRole' as const, role: action.role }
            : action.type === 'DELETE_SERVER_ROLE' ? { op: 'deleteRole' as const, roleId: action.roleId,
              revision: server?.roles?.find((role) => role.id === action.roleId)?.revision ?? 0 }
            : action.type === 'SET_MEMBER_ROLES' ? { op: 'assignRoles' as const, target: action.userId, roleIds: action.roleIds,
              expectedRoleIds: server?.memberRoles?.[action.userId] ?? [] }
            : { op: 'kick' as const, target: action.userId };
          void updateServerAdministration(firebaseUser, action.serverId, command)
            .then(() => {
              if (action.type === 'SET_MEMBER_ROLES') action.done?.(true);
              rawDispatch({ type: 'SHOW_TOAST', message: action.type === 'KICK_MEMBER' ? 'メンバーをキックしました。' : 'ロールの変更を保存しました。' });
            })
            .catch((error: Error) => {
              if (action.type === 'SET_MEMBER_ROLES') action.done?.(false);
              rawDispatch({ type: 'SHOW_TOAST', message: error.message });
            });
          return;
        }

        case 'ADD_CHANNEL': {
          void createChannelInFirestore(uid, action.serverId, action.name, action.channelType)
            .then((channelId) => {
              pendingTargetRef.current = { serverId: action.serverId, channelId };
              rawDispatch({ type: 'SET_MODAL', modal: null });
              rawDispatch({ type: 'SHOW_TOAST', message: `チャンネル「${action.name}」を作成しました` });
            })
            .catch(() => {
              rawDispatch({
                type: 'SHOW_TOAST',
                message: 'チャンネル作成に失敗しました（チャンネル管理権限をご確認ください）',
              });
            });
          return;
        }

        case 'UPDATE_CHANNEL': {
          rawDispatch(action);
          void updateChannelInFirestore(action.serverId, action.channelId, {
            name: action.name,
            topic: action.topic,
          }).catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'チャンネルの更新に失敗しました（管理権限をご確認ください）',
            });
          });
          return;
        }

        case 'DELETE_CHANNEL': {
          void updateServerAdministration(firebaseUser, action.serverId, { op: 'deleteChannel', channel: action.channelId })
            .then(() => rawDispatch(action))
            .catch((error: Error) => rawDispatch({ type: 'SHOW_TOAST', message: error.message }));
          return;
        }

        case 'SET_SERVER_NICKNAME': {
          rawDispatch(action);
          void updateMemberNicknameInFirestore(action.serverId, uid, action.nickname).catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'サーバーニックネームの保存に失敗しました',
            });
          });
          return;
        }

        case 'ADD_SERVER_EVENT': {
          void createServerEventInFirestore(action.serverId, uid, {
            title: action.title,
            description: action.description,
            location: action.location,
            startAt: action.startAt,
          })
            .then(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: `イベント「${action.title}」を作成しました` });
            })
            .catch(() => {
              rawDispatch({
                type: 'SHOW_TOAST',
                message: 'イベントの作成に失敗しました（管理権限をご確認ください）',
              });
            });
          return;
        }

        case 'TOGGLE_EVENT_RSVP': {
          const srv = curState.servers.find((s) => s.id === action.serverId);
          const ev = srv?.events?.find((e) => e.id === action.eventId);
          if (!ev) return;
          rawDispatch(action);
          void toggleEventRsvpInFirestore(action.serverId, action.eventId, uid, ev.rsvpIds).catch(
            () => {
              rawDispatch({ type: 'SHOW_TOAST', message: '参加予定の更新に失敗しました' });
            },
          );
          return;
        }

        case 'DELETE_SERVER_EVENT': {
          rawDispatch(action);
          void deleteServerEventInFirestore(action.serverId, action.eventId).catch(() => {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'イベントの削除に失敗しました（権限をご確認ください）',
            });
          });
          return;
        }

        case 'ADD_FRIEND_REQUEST': {
          void sendFriendRequestByUsername(uid, action.username)
            .then(({ targetUser, status }) => {
              rawDispatch({ type: 'UPSERT_USERS', users: { [targetUser.id]: targetUser } });
              rawDispatch({
                type: 'SHOW_TOAST',
                message:
                  status === 'accepted'
                    ? `@${targetUser.username} とフレンドになりました！`
                    : `@${targetUser.username} にフレンド申請を送信しました`,
              });
            })
            .catch((err) => {
              const code = err instanceof Error ? err.message : '';
              const msg =
                code === 'USER_NOT_FOUND'
                  ? 'そのユーザー名のアカウントが見つかりませんでした'
                  : code === 'CANNOT_ADD_SELF'
                    ? '自分自身にはフレンド申請を送れません'
                    : code === 'ALREADY_FRIENDS'
                      ? 'すでにフレンド登録されています'
                      : code === 'REQUEST_ALREADY_SENT'
                        ? 'すでにフレンド申請を送信済みです'
                        : code === 'INVALID_HANDLE'
                          ? 'ユーザーIDは半角英数字とアンダースコアで3〜24文字です。アンダースコアは任意です。'
                          : (err as {code?:string})?.code === 'permission-denied'
                            ? 'フレンド申請を送れませんでした。送信権限を確認してください。'
                            : 'フレンド申請を送れませんでした。接続を確認して、もう一度お試しください。';
              rawDispatch({ type: 'SHOW_TOAST', message: msg });
            });
          return;
        }

        case 'ACCEPT_FRIEND': {
          rawDispatch(action);
          void acceptFriendRequestInFirestore(uid, action.userId).catch(() => {
            rawDispatch({ type: 'SHOW_TOAST', message: 'フレンド申請の承認に失敗しました' });
          });
          return;
        }

        case 'REMOVE_FRIEND_RELATION': {
          const prevRel = curState.friends.find((f) => f.userId === action.userId);
          if (prevRel?.type === 'blocked') {
            const key = uid + ':' + action.userId;
            if (pendingUnblocks.current.has(key)) return;
            pendingUnblocks.current.add(key);
            void unblockUserInFirestore(uid, action.userId).then(() => {
              if (stateRef.current.currentUserId === uid) rawDispatch({ type: 'SHOW_TOAST', message: 'ブロックを解除しました' });
            }).catch(() => {
              if (stateRef.current.currentUserId === uid) rawDispatch({ type: 'SHOW_TOAST', message: 'ブロック解除に失敗しました' });
            }).finally(() => pendingUnblocks.current.delete(key));
          } else {
            rawDispatch(action);
            void removeFriendshipInFirestore(uid, action.userId).catch(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: 'フレンド関係の解除に失敗しました' });
            });
          }
          return;
        }

        case 'BLOCK_USER': {
          rawDispatch(action);
          void blockUserInFirestore(uid, action.userId).catch(() => {
            rawDispatch({ type: 'SHOW_TOAST', message: 'ブロック処理に失敗しました' });
          });
          return;
        }

        case 'OPEN_DM_WITH_USER': {
          if (action.userId === uid) return;
          if (curState.friends.some((f) => f.userId === action.userId && f.type === 'blocked')) {
            rawDispatch({
              type: 'SHOW_TOAST',
              message: 'ブロック中のユーザーにはDMを開けません。先にブロックを解除してください。',
            });
            return;
          }
          const existingId = getDmThreadId(uid, action.userId);
          void ensureUsersCached([action.userId])
            .then(() => {
              if (auth.currentUser !== firebaseUser) return;
              if (confirmedThreads.current.has(existingId)
                && stateRef.current.dmThreads.some(thread => thread.id === existingId && thread.userId === action.userId)) {
                return existingId;
              }
              return openOrCreateDmThread(uid, action.userId);
            })
            .then((threadId) => {
              if (!threadId || auth.currentUser !== firebaseUser) return;
              if (isRtdbEnabled) {
                void syncDmRoomAccessRtdb(threadId, uid);
              }
              rawDispatch({ type: 'SELECT_HOME', subView: { threadId } });
            })
            .catch(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: 'ダイレクトメッセージを開始できませんでした' });
            });
          return;
        }

        case 'SET_USER_STATUS': {
          rawDispatch(action);
          void updateLivePresence(action.status).catch(() => {
            rawDispatch({ type: 'SHOW_TOAST', message: 'オンライン状態を同期できませんでした' });
          });
          if (isRtdbEnabled) {
            void updatePresenceInRtdb(uid, action.status).catch(() => undefined);
          } else {
            void updateStatusInFirestore(uid, action.status).catch(() => undefined);
          }
          return;
        }

        case 'SET_CUSTOM_STATUS': {
          rawDispatch(action);
          if (isRtdbEnabled) {
            void updatePresenceInRtdb(uid, undefined, action.text).catch(() => undefined);
          }
          void updateStatusInFirestore(uid, undefined, action.text).catch(() => undefined);
          return;
        }

        case 'UPDATE_MY_PROFILE_FULL': {
          const me = curState.users[uid];
          if (me) {
            void updateProfileInFirestore(uid, {
              ...action.payload,
              username: me.username,
              updateHandle: me.displayName !== action.payload.displayName || me.avatarColor !== action.payload.avatarColor,
              avatarUrl: (me.avatarUrl ?? '') === action.payload.avatarUrl ? undefined : action.payload.avatarUrl,
            }).then(() => {
              if (auth.currentUser?.uid !== uid) return;
              rawDispatch(action);
              rawDispatch({ type: 'SHOW_TOAST', message: 'プロフィールを保存しました' });
            }).catch(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: 'プロフィールの保存に失敗しました' });
            });
            if (isRtdbEnabled) {
              void updatePresenceInRtdb(uid, undefined, action.payload.customStatus).catch(
                () => undefined,
              );
            }
          }
          if (action.payload.serverId && typeof action.payload.serverNickname === 'string') {
            void updateMemberNicknameInFirestore(
              action.payload.serverId,
              uid,
              action.payload.serverNickname,
            ).catch(() => undefined);
          }
          return;
        }

        case 'UPDATE_MY_ACCOUNT': {
          rawDispatch(action);
          const me = curState.users[uid];
          if (me && action.payload.displayName) {
            void updateDisplayNameInFirestore(
              uid,
              me.username,
              action.payload.displayName,
              firebaseUser,
            ).catch(() => {
              rawDispatch({ type: 'SHOW_TOAST', message: '表示名の保存に失敗しました' });
            });
          }
          return;
        }

        case 'SET_THEME': {
          if (curState.theme === action.theme) return;
          rawDispatch(action);
          void updatePrivatePrefsInFirestore(uid, { theme: action.theme }).catch(() => undefined);
          return;
        }

        case 'SET_DENSITY': {
          if (curState.density === action.density) return;
          rawDispatch(action);
          void updatePrivatePrefsInFirestore(uid, { density: action.density }).catch(() => undefined);
          return;
        }

        case 'SET_FONT_SIZE': {
          if (curState.fontSize === action.size) return;
          rawDispatch(action);
          void updatePrivatePrefsInFirestore(uid, { fontSize: action.size }).catch(() => undefined);
          return;
        }

        case 'UPDATE_APP_SETTINGS': {
          rawDispatch(action);
          const patch: Record<string, unknown> = {};
          if (typeof action.patch.reduceMotion === 'boolean' && action.patch.reduceMotion !== curState.appSettings.reduceMotion) {
            patch.reduceMotion = action.patch.reduceMotion;
          }
          if (typeof action.patch.desktopNotif === 'boolean' && action.patch.desktopNotif !== curState.appSettings.desktopNotif) {
            patch.desktopNotif = action.patch.desktopNotif;
          }
          if (typeof action.patch.soundNotif === 'boolean' && action.patch.soundNotif !== curState.appSettings.soundNotif) {
            patch.soundNotif = action.patch.soundNotif;
          }
          if (Object.keys(patch).length > 0) {
            void updatePrivatePrefsInFirestore(uid, patch).catch(() => undefined);
          }
          return;
        }

        default:
          rawDispatch(action);
      }
    },
    [firebaseUser, demoMode, ensureUsersCached, persistLocalFallbackReadState, cancelRestore, updateLivePresence],
  );

  const leaveServer = useCallback(
    async (serverId: string) => {
      if (!firebaseUser || stateRef.current.appMode !== 'firebase') {
        rawDispatch({ type: 'SHOW_TOAST', message: 'サーバー脱退アクション（デモ）' });
        return;
      }
      try {
        await leaveServerInFirestore(firebaseUser.uid, serverId);
        if (isRtdbEnabled) {
          await removeServerRoomAccessRtdb(serverId, firebaseUser.uid);
        }
        rawDispatch({ type: 'SHOW_TOAST', message: 'サーバーから脱退しました' });
      } catch {
        rawDispatch({ type: 'SHOW_TOAST', message: 'サーバーの脱退に失敗しました' });
      }
    },
    [firebaseUser],
  );

  const logout = useCallback(async () => {
    if (firebaseUser) {
      livePresence.close();
      if (isRtdbEnabled) {
        await updatePresenceInRtdb(firebaseUser.uid, 'offline').catch(() => undefined);
      }
      if (savedPush(firebaseUser)) await unsubscribeFromWebPush(firebaseUser).catch(() => undefined);
      if(auth.currentUser!==firebaseUser)return;
      await signOut(auth);
      if(auth.currentUser)return;
    }
    setDemoMode(preview);
    rawDispatch({ type: 'RESET_TO_DEMO' });
  }, [firebaseUser, preview, livePresence.close]);

  const presentedUsers = livePresence.project(state.users);
  return {
    devicePending, setCheckedUser,
    restoredChat,
    state: presentedUsers === state.users ? state : { ...state, users: presentedUsers },
    dispatch: dispatchWithSync,
    rawDispatch,
    authReady,
    firebaseUser,
    pendingVerificationUser,
    accountGate,
    accountRestrictions,
    observedAccountRestrictions,
    serviceStatus,
    updateRegistration,
    demoMode,
    notifyTyping,
    ensureUsersCached,
    exitDemoToAuth: () => setDemoMode(false),
    prepareSignupHandle: (displayName: string, handle: string) => {
      pendingSignupRef.current = { displayName, handle };
    },
    confirmVerification: async () => {
      if (auth.currentUser?.emailVerified) {
        const user = auth.currentUser;
        await user.getIdToken(true);
        if (auth.currentUser === user) await hydrateVerifiedUser(user);
      }
    },
    selectServerWhenReady: (serverId: string) => {
      cancelRestore();
      pendingTargetRef.current = { serverId };
    },
    leaveServer,
    logout,
    retryConnection: async () => {
      if (firebaseUser) {
        await hydrateVerifiedUser(firebaseUser);
      }
    },
  };
}
