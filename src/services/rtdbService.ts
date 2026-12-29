import {
  get,
  limitToLast,
  onDisconnect,
  onValue,
  orderByChild,
  query,
  ref,
  remove,
  serverTimestamp,
  set,
  update,
  type Unsubscribe,
} from 'firebase/database';
import { rtdb } from '../firebase';
import type { Message, ServerPermissionsMap, UserStatus } from '../types/covo';
import { COVO_LIMITS, encodeReactionKey, type RawReactionRecord } from '../utils/covoModel';
import {
  buildRtdbRoomBasePath,
  filterActiveTypingUsers,
  parseRtdbReadState,
  type RtdbReadState,
  type TypingRecord,
} from '../utils/rtdbModel';

export interface PresenceRecord {
  status: UserStatus;
  customStatus?: string;
  updatedAt?: number;
}

export function setupPresenceWithOnDisconnect(
  uid: string,
  status: UserStatus,
  customStatus?: string,
): Unsubscribe {
  if (!rtdb || !uid) return () => undefined;

  const connectedRef = ref(rtdb, '.info/connected');
  const userPresenceRef = ref(rtdb, `presence/${uid}`);

  return onValue(connectedRef, (snap) => {
    if (snap.val() !== true) return;
    void onDisconnect(userPresenceRef)
      .update({
        status: 'offline',
        updatedAt: serverTimestamp(),
      })
      .then(() =>
        update(userPresenceRef, {
          status,
          ...(typeof customStatus === 'string'
            ? { customStatus: customStatus.trim().slice(0, COVO_LIMITS.CUSTOM_STATUS_MAX) }
            : {}),
          updatedAt: serverTimestamp(),
        }),
      )
      .catch(() => undefined);
  });
}

export async function updatePresenceInRtdb(
  uid: string,
  status?: UserStatus,
  customStatus?: string,
): Promise<void> {
  if (!rtdb || !uid) return;
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (status) patch.status = status;
  if (typeof customStatus === 'string') {
    patch.customStatus = customStatus.trim().slice(0, COVO_LIMITS.CUSTOM_STATUS_MAX);
  }
  await update(ref(rtdb, `presence/${uid}`), patch);
}

export function subscribePresenceRtdb(
  onPresence: (map: Record<string, PresenceRecord>) => void,
): Unsubscribe {
  if (!rtdb) return () => undefined;
  return onValue(
    ref(rtdb, 'presence'),
    (snap) => {
      const val = snap.val() as Record<string, Record<string, unknown>> | null;
      if (!val || typeof val !== 'object') {
        onPresence({});
        return;
      }
      const next: Record<string, PresenceRecord> = {};
      for (const [uid, rec] of Object.entries(val)) {
        if (!rec || typeof rec !== 'object') continue;
        const st = rec.status;
        if (st === 'online' || st === 'idle' || st === 'dnd' || st === 'offline') {
          next[uid] = {
            status: st,
            customStatus: typeof rec.customStatus === 'string' ? rec.customStatus : undefined,
            updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : undefined,
          };
        }
      }
      onPresence(next);
    },
    () => undefined,
  );
}

export async function syncServerRoomAccessRtdb(params: {
  serverId: string;
  callerUid: string;
  targetUid: string;
  isTargetOwner: boolean;
  permissions: ServerPermissionsMap;
  callerIsOwner: boolean;
  callerIsManager?: boolean;
}): Promise<void> {
  if (!rtdb || !params.serverId || !params.targetUid) return;

  const accessRef = ref(rtdb, `roomAccess/servers/${params.serverId}/${params.targetUid}`);

  if (params.callerIsOwner && params.isTargetOwner) {
    // Claim roomMeta ownerId once before writing owner access entry
    await set(ref(rtdb, `roomMeta/servers/${params.serverId}/ownerId`), params.targetUid).catch(
      () => undefined,
    );
  }

  const isSelfBootstrap =
    params.targetUid === params.callerUid && !params.callerIsOwner && !params.callerIsManager;

  if (isSelfBootstrap) {
    const existing = await get(accessRef).catch(() => null);
    if (existing?.exists()) return;
    await set(accessRef, {
      member: true,
      isOwner: false,
      isManager: false,
      canSend: Boolean(params.permissions.sendMessages),
      canManageMessages: false,
      updatedAt: serverTimestamp(),
    }).catch(() => undefined);
    return;
  }

  if (!params.callerIsOwner && !params.callerIsManager) return;

  const isManager =
    params.callerIsOwner &&
    !params.isTargetOwner &&
    Boolean(params.permissions.administrator || params.permissions.manageRoles);
  const canManageMessages = Boolean(
    params.isTargetOwner || params.permissions.administrator || params.permissions.manageMessages,
  );
  const canSend = Boolean(
    params.isTargetOwner || params.permissions.administrator || params.permissions.sendMessages,
  );

  await set(accessRef, {
    member: true,
    isOwner: Boolean(params.isTargetOwner),
    isManager,
    canSend,
    canManageMessages,
    updatedAt: serverTimestamp(),
  }).catch(() => undefined);
}

export async function removeServerRoomAccessRtdb(serverId: string, targetUid: string): Promise<void> {
  if (!rtdb || !serverId || !targetUid) return;
  await remove(ref(rtdb, `roomAccess/servers/${serverId}/${targetUid}`)).catch(() => undefined);
}

export async function syncDmRoomAccessRtdb(threadId: string, uid: string): Promise<void> {
  if (!rtdb || !threadId || !uid) return;
  await set(ref(rtdb, `roomAccess/dmThreads/${threadId}/participants/${uid}`), true).catch(
    () => undefined,
  );
}

export function subscribeMessagesRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  onMessages: (msgs: Message[]) => void;
  onError: (err: Error) => void;
}): Unsubscribe {
  if (!rtdb) return () => undefined;
  const basePath = buildRtdbRoomBasePath(
    'messages',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) return () => undefined;

  const q = query(ref(rtdb, basePath), orderByChild('createdAt'), limitToLast(60));
  return onValue(
    q,
    (snap) => {
      const val = snap.val() as Record<string, Record<string, unknown>> | null;
      if (!val || typeof val !== 'object') {
        params.onMessages([]);
        return;
      }
      const list: Message[] = Object.entries(val)
        .map(([id, data]) => {
          const createdMs = typeof data.createdAt === 'number' ? data.createdAt : Date.now();
          return {
            id,
            channelId: String(data.channelId ?? params.channelOrThreadId),
            authorId: String(data.authorId ?? ''),
            content: String(data.content ?? ''),
            timestamp: new Date(createdMs).toISOString(),
            edited: Boolean(data.edited),
            pinned: Boolean(data.pinned),
            replyToId:
              typeof data.replyToId === 'string' && data.replyToId ? data.replyToId : undefined,
            reactions: [],
            _sortMs: createdMs,
          };
        })
        .sort((a, b) => a._sortMs - b._sortMs)
        .map(({ _sortMs: _ignored, ...msg }) => msg);
      params.onMessages(list);
    },
    (err) => params.onError(err),
  );
}

export async function deleteMessageRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
}): Promise<void> {
  if (!rtdb) throw new Error('RTDB_NOT_CONFIGURED');
  const basePath = buildRtdbRoomBasePath(
    'messages',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) throw new Error('INVALID_RTDB_PATH');
  await remove(ref(rtdb, `${basePath}/${params.messageId}`));
}

export async function togglePinMessageRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
  nextPinned: boolean;
}): Promise<void> {
  if (!rtdb) throw new Error('RTDB_NOT_CONFIGURED');
  const basePath = buildRtdbRoomBasePath(
    'messages',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) throw new Error('INVALID_RTDB_PATH');
  await update(ref(rtdb, `${basePath}/${params.messageId}`), {
    pinned: params.nextPinned,
  });
}

export function subscribeReactionsRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  onReactions: (records: RawReactionRecord[]) => void;
}): Unsubscribe {
  if (!rtdb) return () => undefined;
  const basePath = buildRtdbRoomBasePath(
    'reactions',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) return () => undefined;

  return onValue(
    ref(rtdb, basePath),
    (snap) => {
      const val = snap.val() as Record<string, Record<string, unknown>> | null;
      if (!val || typeof val !== 'object') {
        params.onReactions([]);
        return;
      }
      const list: RawReactionRecord[] = Object.values(val)
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
        .map((d) => ({
          messageId: String(d.messageId ?? ''),
          userId: String(d.userId ?? ''),
          emoji: String(d.emoji ?? ''),
        }));
      params.onReactions(list);
    },
    () => undefined,
  );
}

export async function toggleReactionRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
  userId: string;
  emoji: string;
  currentlyReacted: boolean;
}): Promise<void> {
  if (!rtdb) throw new Error('RTDB_NOT_CONFIGURED');
  const basePath = buildRtdbRoomBasePath(
    'reactions',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) throw new Error('INVALID_RTDB_PATH');
  const reactionId = `${params.messageId}__${params.userId}__${encodeReactionKey(params.emoji)}`;
  const targetRef = ref(rtdb, `${basePath}/${reactionId}`);

  if (params.currentlyReacted) {
    await remove(targetRef);
  } else {
    await set(targetRef, {
      messageId: params.messageId,
      userId: params.userId,
      emoji: params.emoji.slice(0, 16),
      createdAt: serverTimestamp(),
    });
  }
}

export async function setTypingStateRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  uid: string;
  displayName: string;
  isTyping: boolean;
}): Promise<void> {
  if (!rtdb) return;
  const basePath = buildRtdbRoomBasePath(
    'typing',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) return;
  const typingRef = ref(rtdb, `${basePath}/${params.uid}`);
  if (!params.isTyping) {
    await remove(typingRef).catch(() => undefined);
    return;
  }
  await onDisconnect(typingRef)
    .remove()
    .catch(() => undefined);
  await set(typingRef, {
    uid: params.uid,
    displayName: params.displayName.trim().slice(0, 40) || 'ユーザー',
    updatedAt: serverTimestamp(),
  }).catch(() => undefined);
}

export function subscribeTypingRtdb(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  currentUid: string;
  onTyping: (users: TypingRecord[]) => void;
}): Unsubscribe {
  if (!rtdb) return () => undefined;
  const basePath = buildRtdbRoomBasePath(
    'typing',
    params.mode,
    params.channelOrThreadId,
    params.serverId,
  );
  if (!basePath) return () => undefined;

  return onValue(
    ref(rtdb, basePath),
    (snap) => {
      const val = snap.val() as Record<string, TypingRecord> | null;
      params.onTyping(filterActiveTypingUsers(val, params.currentUid, Date.now()));
    },
    () => undefined,
  );
}

export function subscribeReadStateRtdb(
  uid: string,
  onReadState: (state: RtdbReadState) => void,
): Unsubscribe {
  if (!rtdb || !uid) return () => undefined;
  return onValue(
    ref(rtdb, `readState/${uid}`),
    (snap) => {
      onReadState(parseRtdbReadState(snap.val()));
    },
    () => undefined,
  );
}

export async function markChannelReadRtdb(uid: string, channelId: string, reportFailure = false): Promise<void> {
  if (!rtdb || !uid || !channelId) {
    if (reportFailure) throw new Error('Read state unavailable');
    return;
  }
  try {
    await set(ref(rtdb, `readState/${uid}/channels/${channelId}`), serverTimestamp());
  } catch (error) {
    if (reportFailure) throw error;
  }
}

export async function markDmReadRtdb(uid: string, threadId: string): Promise<void> {
  if (!rtdb || !uid || !threadId) return;
  await set(ref(rtdb, `readState/${uid}/dms/${threadId}`), serverTimestamp()).catch(
    () => undefined,
  );
}

export async function setChannelMuteRtdb(
  uid: string,
  channelId: string,
  muted: boolean,
): Promise<void> {
  if (!rtdb || !uid || !channelId) return;
  const target = ref(rtdb, `readState/${uid}/mutedChannels/${channelId}`);
  if (muted) {
    await set(target, true).catch(() => undefined);
  } else {
    await remove(target).catch(() => undefined);
  }
}

export async function setServerMuteRtdb(
  uid: string,
  serverId: string,
  muted: boolean,
): Promise<void> {
  if (!rtdb || !uid || !serverId) return;
  const target = ref(rtdb, `readState/${uid}/mutedServers/${serverId}`);
  if (muted) {
    await set(target, true).catch(() => undefined);
  } else {
    await remove(target).catch(() => undefined);
  }
}
