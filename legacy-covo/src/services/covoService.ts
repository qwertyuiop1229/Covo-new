import {
  sendPasswordResetEmail,
  updatePassword,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { doc as liteDoc, getDoc as getLiteDoc, getFirestore as getLiteFirestore, Timestamp as LiteTimestamp } from 'firebase/firestore/lite';
import { auth, db, firebaseConfig, handleFirestoreError, OperationType } from '../firebase';
import { withRequestDeadline } from './requestDeadline';
import type {
  AvatarDecorationId,
  Channel,
  ChannelType,
  Message,
  Server,
  ServerEvent,
  ServerPermissionsMap,
  ServerRole,
  ThemeId,
  UiDensity,
  User,
  UserStatus,
} from '../types/covo';
import {
  COVO_LIMITS,
  DEFAULT_MEMBER_PERMISSIONS,
  OWNER_PERMISSIONS,
  computeEffectivePermissions,
  encodeReactionKey,
  generateInviteCode,
  generateShortName,
  getDmThreadId,
  isValidHandle,
  normalizeHandle,
  normalizePermissionsMap,
} from '../utils/covoModel';

export interface InvitePreview {
  code: string;
  serverId: string;
  serverName: string;
  serverShortName: string;
  serverAccentColor: string;
  createdBy: string;
  usedCount: number;
}

export interface DmThreadRecord {
  id: string;
  participantIds: [string, string];
  otherUserId: string;
  lastMessageText: string;
  lastMessageSenderId: string;
  updatedAt: string;
}

export interface PrivatePreferences {
  theme: ThemeId;
  density: UiDensity;
  fontSize: number;
  reduceMotion: boolean;
  desktopNotif: boolean;
  soundNotif: boolean;
}

const AVATAR_COLORS = ['#5865F2', '#43A25A', '#EB459E', '#F0B232', '#00A8FC', '#E67E22'];

function pickAvatarColor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

export function timestampToIso(value: unknown): string {
  if (value instanceof Timestamp || value instanceof LiteTimestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

export function mapPublicDocToUser(id: string, data: Record<string, unknown>): User {
  const createdAtIso = timestampToIso(data.createdAt);
  const createdDate = new Date(createdAtIso);
  const joinedLabel = `${createdDate.getFullYear()}年${createdDate.getMonth() + 1}月${createdDate.getDate()}日`;

  const themeColors =
    Array.isArray(data.profileThemeColors) && data.profileThemeColors.length === 2
      ? ([String(data.profileThemeColors[0]), String(data.profileThemeColors[1])] as [string, string])
      : undefined;

  return {
    id,
    avatarUrl: typeof data.avatarUrl === 'string' ? data.avatarUrl : undefined,
    username: String(data.username ?? 'covo_user'),
    displayName: String(data.displayName ?? 'Covoユーザー'),
    pronouns: typeof data.pronouns === 'string' && data.pronouns ? data.pronouns : undefined,
    avatarColor: String(data.avatarColor ?? '#5865F2'),
    avatarDecoration: (data.avatarDecoration as AvatarDecorationId | undefined) ?? 'none',
    bannerColor: String(data.bannerColor ?? '#3B429F'),
    profileThemeColors: themeColors,
    status: (data.status as UserStatus | undefined) ?? 'online',
    customStatus: typeof data.customStatus === 'string' && data.customStatus ? data.customStatus : undefined,
    bio: typeof data.bio === 'string' ? data.bio : '',
    joinedAt: joinedLabel,
    badges: ['early'],
  };
}

export function readStartupDocument(collection: string, id: string) {
  const database = getLiteFirestore(auth.app, firebaseConfig.firestoreDatabaseId);
  return withRequestDeadline(new AbortController().signal, () => getLiteDoc(liteDoc(database, collection, id)));
}

export async function ensureUserInitialized(
  fbUser: FirebaseUser,
  preferredDisplayName?: string,
  preferredHandle?: string,
  retryInitialization = true,
): Promise<{ publicUser: User; prefs: PrivatePreferences }> {
  const uid = fbUser.uid;
  const pubRef = doc(db, 'users_public', uid);
  const privRef = doc(db, 'users_private', uid);

  const [pubSnap, privSnap] = await Promise.all([
    readStartupDocument('users_public', uid).catch(err => handleFirestoreError(err, OperationType.GET, pubRef.path)),
    readStartupDocument('users_private', uid).catch(err => handleFirestoreError(err, OperationType.GET, privRef.path)),
  ]);

  const defaultPrefs: PrivatePreferences = {
    theme: 'ash',
    density: 'default',
    fontSize: 15,
    reduceMotion: false,
    desktopNotif: true,
    soundNotif: true,
  };

  if (pubSnap.exists() && privSnap.exists()) {
    const privData = privSnap.data();
    return {
      publicUser: mapPublicDocToUser(uid, pubSnap.data()),
      prefs: {
        theme: (privData.theme as ThemeId) ?? 'ash',
        density: (privData.density as UiDensity) ?? 'default',
        fontSize: typeof privData.fontSize === 'number' ? privData.fontSize : 15,
        reduceMotion: Boolean(privData.reduceMotion),
        desktopNotif: privData.desktopNotif !== false,
        soundNotif: privData.soundNotif !== false,
      },
    };
  }

  if(auth.currentUser!==fbUser)throw Error("Session changed");
  const rawName =
    preferredDisplayName?.trim() ||
    fbUser.displayName?.trim() ||
    fbUser.email?.split('@')[0] ||
    'Covoユーザー';
  const displayName = rawName.slice(0, COVO_LIMITS.DISPLAY_NAME_MAX);

  const baseCandidate = normalizeHandle(
    preferredHandle?.trim() || fbUser.email?.split('@')[0] || `covo_${uid.slice(0, 6)}`,
  );
  let chosenHandle = isValidHandle(baseCandidate) ? baseCandidate : `user_${uid.slice(0, 6).toLowerCase()}`;

  const avatarColor = pickAvatarColor(uid);
  const bannerColor = '#3B429F';

  const batch = writeBatch(db);
  if (!pubSnap.exists()) {
    const ownershipRef = doc(db, 'serverOwnership', uid);
    const [existingHandle, ownership] = await Promise.all([
      readStartupDocument('handles', chosenHandle).catch(err => handleFirestoreError(err, OperationType.GET, 'handles/' + chosenHandle)),
      readStartupDocument('serverOwnership', uid).catch(err => handleFirestoreError(err, OperationType.GET, ownershipRef.path)),
    ]);
    if (existingHandle.exists() && existingHandle.data()?.uid !== uid) {
      const suffix = uid.slice(0, 4).toLowerCase().replace(/[^a-z0-9]/g, 'x');
      chosenHandle = `${chosenHandle.slice(0, COVO_LIMITS.HANDLE_MAX - 5)}_${suffix}`;
    }
    if (!ownership.exists()) batch.set(ownershipRef, { serverIds: [], changedServer: '' });
    batch.set(pubRef, {
      uid,
      username: chosenHandle,
      displayName,
      pronouns: '',
      bio: 'Covoで会話を楽しんでいます。',
      avatarColor,
      bannerColor,
      avatarDecoration: 'none',
      profileThemeColors: ['#292E49', '#536976'],
      status: 'online',
      customStatus: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'handles', chosenHandle), {
      handle: chosenHandle,
      uid,
      displayName,
      avatarColor,
      updatedAt: serverTimestamp(),
    });
  }

  if (!privSnap.exists()) {
    batch.set(privRef, {
      uid,
      email: (fbUser.email ?? '').slice(0, 160),
      ...defaultPrefs,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    if(auth.currentUser!==fbUser)throw Error("Session changed");
    await batch.commit();
  } catch (err) {
    // Another device may have created this profile, or another member claimed the same handle.
    if(retryInitialization && auth.currentUser===fbUser && (err as {code?:string})?.code==='permission-denied'){
      return ensureUserInitialized(fbUser,preferredDisplayName,preferredHandle,false);
    }
    handleFirestoreError(err, OperationType.WRITE, 'users_public/'+uid);
  }

  const freshPub = pubSnap.exists() ? pubSnap : await readStartupDocument('users_public', uid);
  return {
    publicUser: freshPub.exists()
      ? mapPublicDocToUser(uid, freshPub.data())
      : {
          id: uid,
          username: chosenHandle,
          displayName,
          avatarColor,
          bannerColor,
          status: 'online',
          bio: 'Covoで会話を楽しんでいます。',
          joinedAt: '今日',
        },
    prefs: defaultPrefs,
  };
}

export async function fetchPublicUser(uid: string): Promise<User | null> {
  try {
    const snap = await getDoc(doc(db, 'users_public', uid));
    if (!snap.exists()) return null;
    return mapPublicDocToUser(snap.id, snap.data());
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `users_public/${uid}`);
  }
}

export async function searchUsersByQuery(rawQuery: string, excludeUid: string): Promise<User[]> {
  const normalized = rawQuery.trim().replace(/^@+/, '').toLowerCase();

  if (normalized && isValidHandle(normalized)) {
    try {
      const handleSnap = await getDocFromServer(doc(db, 'handles', normalized));
      if (handleSnap.exists()) {
        const uid = String(handleSnap.data().uid);
        if (uid !== excludeUid) {
          const pubUser = await fetchPublicUser(uid);
          if (pubUser?.username === normalized) return [pubUser];
        }
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `handles/${normalized}`);
    }
  }

  return [];
}

export async function renameUser(user: User, name: string) {
  if (!isValidHandle(name) || name !== normalizeHandle(name) || auth.currentUser?.uid !== user.id) throw Error('INVALID');
  if (user.username === name) return;
  const profile = doc(db, 'users_public', user.id);
  const target = doc(db, 'handles', name);
  await runTransaction(db, async txn => {
    const taken = await txn.get(target);
    if (taken.exists()) throw Error('TAKEN');
    const current = (await txn.get(profile)).data();
    if (current?.username !== user.username) throw Error('STALE');
    txn.set(target, { handle: name, uid: user.id, displayName: current.displayName,
      avatarColor: current.avatarColor, updatedAt: serverTimestamp() });
    txn.update(profile, { username: name, updatedAt: serverTimestamp() });
    txn.delete(doc(db, 'handles', user.username));
  });
}

export async function updateProfileInFirestore(
  uid: string,
  payload: {
    displayName: string;
    pronouns: string;
    bio: string;
    bannerColor: string;
    avatarUrl?: string;
    updateHandle?: boolean;
    avatarColor: string;
    avatarDecoration: AvatarDecorationId;
    profileThemeColors: [string, string];
    customStatus: string;
    username: string;
  },
): Promise<void> {
  const cleanName = payload.displayName.trim().slice(0, COVO_LIMITS.DISPLAY_NAME_MAX) || 'Covoユーザー';
  const cleanHandle = normalizeHandle(payload.username);
  const batch = writeBatch(db);

  batch.update(doc(db, 'users_public', uid), {
    displayName: cleanName,
    pronouns: payload.pronouns.trim().slice(0, COVO_LIMITS.PRONOUNS_MAX),
    bio: payload.bio.slice(0, COVO_LIMITS.BIO_MAX),
    bannerColor: payload.bannerColor,
    avatarColor: payload.avatarColor,
    ...(payload.avatarUrl !== undefined && { avatarUrl: payload.avatarUrl || deleteField() }),
    avatarDecoration: payload.avatarDecoration,
    profileThemeColors: payload.profileThemeColors,
    customStatus: payload.customStatus.trim().slice(0, COVO_LIMITS.CUSTOM_STATUS_MAX),
    updatedAt: serverTimestamp(),
  });

  if (payload.updateHandle !== false && isValidHandle(cleanHandle)) {
    batch.update(doc(db, 'handles', cleanHandle), {
      displayName: cleanName,
      avatarColor: payload.avatarColor,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users_public/${uid}`);
  }
}

export async function updateDisplayNameInFirestore(
  uid: string,
  username: string,
  displayName: string,
  fbUser?: FirebaseUser | null,
): Promise<void> {
  const cleanName = displayName.trim().slice(0, COVO_LIMITS.DISPLAY_NAME_MAX) || 'Covoユーザー';
  const cleanHandle = normalizeHandle(username);
  const batch = writeBatch(db);
  batch.update(doc(db, 'users_public', uid), {
    displayName: cleanName,
    updatedAt: serverTimestamp(),
  });
  if (isValidHandle(cleanHandle)) {
    batch.update(doc(db, 'handles', cleanHandle), {
      displayName: cleanName,
      updatedAt: serverTimestamp(),
    });
  }
  try {
    await batch.commit();
    if (fbUser) {
      await updateProfile(fbUser, { displayName: cleanName }).catch(() => undefined);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users_public/${uid}`);
  }
}

export async function updateStatusInFirestore(
  uid: string,
  status?: UserStatus,
  customStatus?: string,
): Promise<void> {
  const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (status) patch.status = status;
  if (typeof customStatus === 'string') {
    patch.customStatus = customStatus.trim().slice(0, COVO_LIMITS.CUSTOM_STATUS_MAX);
  }
  try {
    await updateDoc(doc(db, 'users_public', uid), patch);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users_public/${uid}`);
  }
}

export async function updatePrivatePrefsInFirestore(
  uid: string,
  patch: Partial<PrivatePreferences>,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'users_private', uid), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users_private/${uid}`);
  }
}

export async function sendPasswordResetForCurrentUser(email: string): Promise<void> {
  if (!email) throw new Error('EMAIL_MISSING');
  await sendPasswordResetEmail(auth, email);
}

export async function updatePasswordForCurrentUser(newPassword: string): Promise<void> {
  const user = auth.currentUser;
  if (!user) throw new Error('NOT_AUTHENTICATED');
  try {
    await updatePassword(user, newPassword);
  } catch (err) {
    const code = (err as { code?: string })?.code ?? '';
    if (code === 'auth/requires-recent-login') {
      throw new Error('REQUIRES_RECENT_LOGIN');
    }
    if (code === 'auth/weak-password') {
      throw new Error('WEAK_PASSWORD');
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Friendships & Blocking
// ---------------------------------------------------------------------------

export async function sendFriendRequestByUsername(
  myUid: string,
  rawUsernameOrHandle: string,
): Promise<{ targetUser: User; status: 'pending' | 'accepted' }> {
  const normalized = normalizeHandle(rawUsernameOrHandle);
  if (!isValidHandle(normalized)) {
    throw new Error('INVALID_HANDLE');
  }

  const handleSnap = await getDocFromServer(doc(db, 'handles', normalized));
  if (!handleSnap.exists()) {
    throw new Error('USER_NOT_FOUND');
  }
  const targetUid = String(handleSnap.data().uid);
  if (targetUid === myUid) {
    throw new Error('CANNOT_ADD_SELF');
  }

  const targetUser = await fetchPublicUser(targetUid);
  if (!targetUser) {
    throw new Error('USER_NOT_FOUND');
  }

  const pairId = getDmThreadId(myUid, targetUid);
  const friendRef = doc(db, 'friendships', pairId);
  const existing = await getDoc(friendRef);

  if (existing.exists()) {
    const data = existing.data();
    if (data.status === 'accepted') {
      throw new Error('ALREADY_FRIENDS');
    }
    if (data.recipientId === myUid && data.status === 'pending') {
      await updateDoc(friendRef, {
        status: 'accepted',
        updatedAt: serverTimestamp(),
      });
      return { targetUser, status: 'accepted' };
    }
    throw new Error('REQUEST_ALREADY_SENT');
  }

  const sortedUsers = [myUid, targetUid].sort();
  try {
    await setDoc(friendRef, {
      id: pairId,
      users: sortedUsers,
      requesterId: myUid,
      recipientId: targetUid,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `friendships/${pairId}`);
  }

  return { targetUser, status: 'pending' };
}

export async function sendFriendRequestByUid(
  myUid: string,
  targetUid: string,
): Promise<'pending' | 'accepted'> {
  if (targetUid === myUid) throw new Error('CANNOT_ADD_SELF');
  const pairId = getDmThreadId(myUid, targetUid);
  const friendRef = doc(db, 'friendships', pairId);
  const existing = await getDoc(friendRef);

  if (existing.exists()) {
    const data = existing.data();
    if (data.status === 'accepted') return 'accepted';
    if (data.recipientId === myUid && data.status === 'pending') {
      await updateDoc(friendRef, { status: 'accepted', updatedAt: serverTimestamp() });
      return 'accepted';
    }
    return 'pending';
  }

  const sortedUsers = [myUid, targetUid].sort();
  try {
    await setDoc(friendRef, {
      id: pairId,
      users: sortedUsers,
      requesterId: myUid,
      recipientId: targetUid,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `friendships/${pairId}`);
  }
  return 'pending';
}

export async function acceptFriendRequestInFirestore(
  myUid: string,
  otherUid: string,
): Promise<void> {
  const pairId = getDmThreadId(myUid, otherUid);
  try {
    await updateDoc(doc(db, 'friendships', pairId), {
      status: 'accepted',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `friendships/${pairId}`);
  }
}

export async function removeFriendshipInFirestore(
  myUid: string,
  otherUid: string,
): Promise<void> {
  const pairId = getDmThreadId(myUid, otherUid);
  try {
    await deleteDoc(doc(db, 'friendships', pairId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `friendships/${pairId}`);
  }
}

export async function blockUserInFirestore(myUid: string, targetUid: string): Promise<void> {
  if (myUid === targetUid) return;
  const pairId = getDmThreadId(myUid, targetUid);
  try {
    await setDoc(doc(db, 'users_private', myUid, 'blocked', targetUid), {
      targetUid,
      createdAt: serverTimestamp(),
    });
    // Best-effort cleanup of any active friendship/request
    const friendSnap = await getDoc(doc(db, 'friendships', pairId));
    if (friendSnap.exists()) {
      await deleteDoc(doc(db, 'friendships', pairId));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users_private/${myUid}/blocked/${targetUid}`);
  }
}

export async function unblockUserInFirestore(myUid: string, targetUid: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users_private', myUid, 'blocked', targetUid));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users_private/${myUid}/blocked/${targetUid}`);
  }
}

// ---------------------------------------------------------------------------
// Servers, Channels, Nicknames & Events
// ---------------------------------------------------------------------------

export async function createServerInFirestore(
  uid: string,
  name: string,
  accentColor: string,
): Promise<{ serverId: string; channelId: string }> {
  const cleanName = name.trim().slice(0, COVO_LIMITS.SERVER_NAME_MAX) || '新しいサーバー';
  const serverRef = doc(collection(db, 'servers'));
  const serverId = serverRef.id;
  const channelRef = doc(collection(db, 'servers', serverId, 'channels'));
  const channelId = channelRef.id;

  const quotaRef = doc(db, 'serverOwnership', uid);
  await runTransaction(db, async (txn) => {
    const ownership = await txn.get(quotaRef);
    if (!ownership.exists()) throw new Error('SERVER_OWNERSHIP_PENDING');
    const serverIds: string[] = ownership.data().serverIds;
    if (serverIds.length >= 3) throw new Error('SERVER_CREATION_LIMIT');
    txn.update(quotaRef, { serverIds: arrayUnion(serverId), changedServer: serverId });
    txn.set(serverRef, {
      id: serverId,
      name: cleanName,
      shortName: generateShortName(cleanName),
      accentColor,
      description: `${cleanName} のテキストコミュニティへようこそ。`,
      ownerId: uid,
      memberCount: 1,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    txn.set(doc(db, 'servers', serverId, 'members', uid), {
      uid,
      role: 'owner',
      roleIds: [],
      permissions: OWNER_PERMISSIONS,
      joinedAt: serverTimestamp(),
    });
    txn.set(channelRef, {
      id: channelId,
      serverId,
      name: '一般',
      topic: '雑談や情報共有に使えるテキストチャンネルです。',
      type: 'text',
      createdBy: uid,
      createdAt: serverTimestamp(),
    });
    txn.set(doc(db, 'users_private', uid, 'joinedServers', serverId), {
      serverId,
      role: 'owner',
      joinedAt: serverTimestamp(),
    });
  });

  return { serverId, channelId };
}

export async function createChannelInFirestore(
  uid: string,
  serverId: string,
  name: string,
  channelType: ChannelType,
): Promise<string> {
  const cleanName =
    name.trim().toLowerCase().replace(/\s+/g, '-').slice(0, COVO_LIMITS.CHANNEL_NAME_MAX) || '新しいチャンネル';
  const normalizedType = channelType === 'announcement' ? 'announcement' : 'text';
  const channelRef = doc(collection(db, 'servers', serverId, 'channels'));
  const channelId = channelRef.id;

  try {
    await setDoc(channelRef, {
      id: channelId,
      serverId,
      name: cleanName,
      topic: `${cleanName} チャンネルのトピック`,
      type: normalizedType,
      createdBy: uid,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `servers/${serverId}/channels/${channelId}`);
  }

  return channelId;
}

export async function updateChannelInFirestore(
  serverId: string,
  channelId: string,
  payload: { name: string; topic: string },
): Promise<void> {
  const cleanName =
    payload.name.trim().toLowerCase().replace(/\s+/g, '-').slice(0, COVO_LIMITS.CHANNEL_NAME_MAX) || '一般';
  const cleanTopic = payload.topic.trim().slice(0, COVO_LIMITS.CHANNEL_TOPIC_MAX);
  try {
    await updateDoc(doc(db, 'servers', serverId, 'channels', channelId), {
      name: cleanName,
      topic: cleanTopic,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `servers/${serverId}/channels/${channelId}`);
  }
}

export async function updateMemberNicknameInFirestore(
  serverId: string,
  memberId: string,
  nickname: string,
): Promise<void> {
  const cleanNick = nickname.trim().slice(0, COVO_LIMITS.NICKNAME_MAX);
  try {
    await updateDoc(doc(db, 'servers', serverId, 'members', memberId), {
      nickname: cleanNick,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `servers/${serverId}/members/${memberId}`);
  }
}

export async function createServerEventInFirestore(
  serverId: string,
  uid: string,
  payload: { title: string; description: string; location: string; startAt: string },
): Promise<string> {
  const evRef = doc(collection(db, 'servers', serverId, 'events'));
  const cleanTitle = payload.title.trim().slice(0, COVO_LIMITS.EVENT_TITLE_MAX) || '新しいイベント';
  const cleanDesc = payload.description.trim().slice(0, COVO_LIMITS.EVENT_DESC_MAX);
  const cleanLoc = payload.location.trim().slice(0, COVO_LIMITS.EVENT_LOCATION_MAX) || 'テキストチャンネル';
  const cleanStart = payload.startAt.trim().slice(0, 40) || new Date().toISOString();

  try {
    await setDoc(evRef, {
      id: evRef.id,
      serverId,
      title: cleanTitle,
      description: cleanDesc,
      location: cleanLoc,
      startAt: cleanStart,
      createdBy: uid,
      rsvpIds: [uid],
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `servers/${serverId}/events/${evRef.id}`);
  }
  return evRef.id;
}

export async function toggleEventRsvpInFirestore(
  serverId: string,
  eventId: string,
  uid: string,
  currentRsvpIds: string[],
): Promise<void> {
  const already = currentRsvpIds.includes(uid);
  const nextRsvpIds = already
    ? currentRsvpIds.filter((id) => id !== uid)
    : [...currentRsvpIds, uid].slice(0, 100);
  try {
    await updateDoc(doc(db, 'servers', serverId, 'events', eventId), {
      rsvpIds: nextRsvpIds,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `servers/${serverId}/events/${eventId}`);
  }
}

export async function deleteServerEventInFirestore(
  serverId: string,
  eventId: string,
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'servers', serverId, 'events', eventId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `servers/${serverId}/events/${eventId}`);
  }
}

export async function createInviteInFirestore(
  uid: string,
  server: Server,
): Promise<string> {
  const code = generateInviteCode();
  const inviteRef = doc(db, 'invites', code);
  try {
    await setDoc(inviteRef, {
      code,
      serverId: server.id,
      serverName: server.name.slice(0, COVO_LIMITS.SERVER_NAME_MAX),
      serverShortName: server.shortName.slice(0, 4),
      serverAccentColor: server.accentColor,
      createdBy: uid,
      usedCount: 0, maxUses: 29,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `invites/${code}`);
  }
  return code;
}

export async function fetchInvitePreview(code: string): Promise<InvitePreview | null> {
  try {
    const snap = await getDoc(doc(db, 'invites', code));
    if (!snap.exists()) return null;
    const data = snap.data();
    if (!(data.createdAt instanceof Timestamp) || data.createdAt.toMillis() + 7 * 86400000 <= Date.now()
      || Number(data.usedCount ?? 0) >= (data.maxUses === 29 ? 29 : 25)) return null;
    return {
      code: snap.id,
      serverId: String(data.serverId),
      serverName: String(data.serverName),
      serverShortName: String(data.serverShortName),
      serverAccentColor: String(data.serverAccentColor),
      createdBy: String(data.createdBy),
      usedCount: Number(data.usedCount ?? 0),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `invites/${code}`);
  }
}

export async function joinServerViaInvite(uid: string, code: string): Promise<string> {
  const preview = await fetchInvitePreview(code);
  if (!preview) {
    throw new Error('INVITE_NOT_FOUND');
  }

  const joinedRef = doc(db, 'users_private', uid, 'joinedServers', preview.serverId);
  const alreadySnap = await getDoc(joinedRef);
  if (alreadySnap.exists()) {
    return preview.serverId;
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'servers', preview.serverId, 'members', uid), {
    uid,
    role: 'member',
    roleIds: [],
    permissions: DEFAULT_MEMBER_PERMISSIONS,
    mlsMembershipVersion: 1,
    joinedAt: serverTimestamp(),
  });
  batch.set(joinedRef, {
    serverId: preview.serverId,
    role: 'member',
    inviteCode: code,
    joinedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'servers', preview.serverId), {
    memberCount: increment(1),
    updatedAt: serverTimestamp(),
  });
  batch.update(doc(db, 'invites', code), {
    usedCount: increment(1),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `servers/${preview.serverId}/members/${uid}`);
  }

  return preview.serverId;
}

export async function leaveServerInFirestore(uid: string, serverId: string): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'servers', serverId, 'members', uid));
  batch.delete(doc(db, 'users_private', uid, 'joinedServers', serverId));
  batch.update(doc(db, 'servers', serverId), {
    memberCount: increment(-1),
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `servers/${serverId}/members/${uid}`);
  }
}

export async function cleanupStaleJoinedServer(uid: string, serverId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'users_private', uid, 'joinedServers', serverId));
  } catch {
    // Ignore stale ref cleanup error
  }
}

export async function fetchServerAudit(serverId: string) {
  const events = await getDocs(query(collection(db, 'servers', serverId, 'audit'), orderBy('at', 'desc'), limit(30)));
  return events.docs.flatMap((entry) => {
    const { action, channelId, actorId, targetId, at, label, minutes, reason } = entry.data();
    if (typeof action !== 'string' || typeof actorId !== 'string' || typeof targetId !== 'string' || typeof at !== 'number') return [];
    return [{ id: entry.id, action, channelId: typeof channelId === 'string' ? channelId : undefined, actorId, targetId, at,
      label: typeof label === 'string' ? label : undefined, minutes: typeof minutes === 'number' ? minutes : undefined,
      reason: typeof reason === 'string' ? reason : undefined }];
  });
}

export async function fetchServerBans(serverId: string) {
  const bans = await getDocs(query(collection(db, 'servers', serverId, 'bans'), orderBy('at', 'desc'), limit(50)));
  return bans.docs.map((entry) => ({ uid: entry.id, at: Number(entry.data().at), rank: Number(entry.data().rank), protected: entry.data().protected === true }));
}

export async function updateServerOverviewInFirestore(
  serverId: string,
  payload: { name: string; description: string; accentColor: string },
): Promise<void> {
  const cleanName = payload.name.trim().slice(0, COVO_LIMITS.SERVER_NAME_MAX) || 'サーバー';
  const cleanDesc = payload.description.trim().slice(0, COVO_LIMITS.SERVER_DESC_MAX);
  try {
    await updateDoc(doc(db, 'servers', serverId), {
      name: cleanName,
      shortName: generateShortName(cleanName),
      description: cleanDesc,
      accentColor: payload.accentColor,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `servers/${serverId}`);
  }
}

export async function deleteServerInFirestore(uid: string, serverId: string): Promise<void> {
  try {
    const ownership = await getDoc(doc(db, 'serverOwnership', uid));
    if (!ownership.exists() || !ownership.data().serverIds.includes(serverId)) throw new Error('SERVER_OWNERSHIP_PENDING');
    const serverRef = doc(db, 'servers', serverId);
    const currentServer = await getDoc(serverRef);
    if (!currentServer.exists() || currentServer.data().ownerId !== uid) throw new Error('SERVER_OWNER_REQUIRED');
    if (currentServer.data().deleting !== true) await updateDoc(serverRef, { deleting: true, updatedAt: serverTimestamp() });
    const [channelsSnap, rolesSnap, eventsSnap, membersSnap, auditSnap, bansSnap, timeoutsSnap, expressionsSnap, expressionImagesSnap] = await Promise.all([
      getDocs(collection(db, 'servers', serverId, 'channels')),
      getDocs(collection(db, 'servers', serverId, 'roles')),
      getDocs(collection(db, 'servers', serverId, 'events')),
      getDocs(collection(db, 'servers', serverId, 'members')),
      getDocs(collection(db, 'servers', serverId, 'audit')),
      getDocs(collection(db, 'servers', serverId, 'bans')),
      getDocs(collection(db, 'servers', serverId, 'timeouts')),
      getDocs(collection(db, 'servers', serverId, 'expressions')),
      getDocs(collection(db, 'servers', serverId, 'expressionImages')),
    ]);

    const refsToDelete = [];
    for (const chDoc of channelsSnap.docs) {
      const [msgsSnap, rxSnap] = await Promise.all([
        getDocs(collection(db, 'servers', serverId, 'channels', chDoc.id, 'messages')),
        getDocs(collection(db, 'servers', serverId, 'channels', chDoc.id, 'reactions')),
      ]);
      msgsSnap.docs.forEach((d) => refsToDelete.push(d.ref));
      rxSnap.docs.forEach((d) => refsToDelete.push(d.ref));
      refsToDelete.push(chDoc.ref);
    }
    for (const snapshot of [rolesSnap, auditSnap, bansSnap, timeoutsSnap]) {
      snapshot.docs.forEach((entry) => refsToDelete.push(entry.ref));
    }
    eventsSnap.docs.forEach((d) => refsToDelete.push(d.ref));
    membersSnap.docs.forEach((d) => {
      if (d.id !== uid) refsToDelete.push(d.ref);
    });

    for (let i = 0; i < refsToDelete.length; i += 380) {
      const chunkBatch = writeBatch(db);
      refsToDelete.slice(i, i + 380).forEach((ref) => chunkBatch.delete(ref));
      await chunkBatch.commit();
    }

    const expressionSlots = [...new Set([...expressionsSnap.docs, ...expressionImagesSnap.docs].map(entry => entry.id))];
    for (let offset = 0; offset < expressionSlots.length; offset += 6) {
      const batch = writeBatch(db);
      for (const slot of expressionSlots.slice(offset, offset + 6)) {
        batch.delete(doc(db, 'servers', serverId, 'expressions', slot));
        batch.delete(doc(db, 'servers', serverId, 'expressionImages', slot));
      }
      await batch.commit();
    }

    const finalBatch = writeBatch(db);
    finalBatch.update(doc(db, 'serverOwnership', uid), { serverIds: arrayRemove(serverId), changedServer: serverId });
    finalBatch.set(doc(db, 'retiredServers', serverId), { deletedAt: serverTimestamp() });
    finalBatch.delete(doc(db, 'servers', serverId));
    finalBatch.delete(doc(db, 'servers', serverId, 'members', uid));
    finalBatch.delete(doc(db, 'users_private', uid, 'joinedServers', serverId));
    await finalBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `servers/${serverId}`);
  }
}

export async function openOrCreateDmThread(myUid: string, otherUid: string): Promise<string> {
  const threadId = getDmThreadId(myUid, otherUid);
  const threadRef = doc(db, 'dmThreads', threadId);
  try {
    await runTransaction(db, async (txn) => {
      if ((await txn.get(threadRef)).exists()) return;
      txn.set(threadRef, {
        id: threadId,
        participantIds: [myUid, otherUid].sort(),
        lastMessageText: '',
        lastMessageSenderId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `dmThreads/${threadId}`);
  }
  return threadId;
}

export async function deleteMessageInFirestore(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
}): Promise<void> {
  const msgRef =
    params.mode === 'server' && params.serverId
      ? doc(db, 'servers', params.serverId, 'channels', params.channelOrThreadId, 'messages', params.messageId)
      : doc(db, 'dmThreads', params.channelOrThreadId, 'messages', params.messageId);
  try {
    await deleteDoc(msgRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, msgRef.path);
  }
}

export async function togglePinMessageInFirestore(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
  nextPinned: boolean;
}): Promise<void> {
  const msgRef =
    params.mode === 'server' && params.serverId
      ? doc(db, 'servers', params.serverId, 'channels', params.channelOrThreadId, 'messages', params.messageId)
      : doc(db, 'dmThreads', params.channelOrThreadId, 'messages', params.messageId);
  try {
    await updateDoc(msgRef, { pinned: params.nextPinned });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, msgRef.path);
  }
}

export async function toggleReactionInFirestore(params: {
  mode: 'server' | 'dm';
  serverId?: string;
  channelOrThreadId: string;
  messageId: string;
  userId: string;
  emoji: string;
  currentlyReacted: boolean;
}): Promise<void> {
  const reactionId = `${params.messageId}__${params.userId}__${encodeReactionKey(params.emoji)}`;
  const reactionRef =
    params.mode === 'server' && params.serverId
      ? doc(db, 'servers', params.serverId, 'channels', params.channelOrThreadId, 'reactions', reactionId)
      : doc(db, 'dmThreads', params.channelOrThreadId, 'reactions', reactionId);

  try {
    if (params.currentlyReacted) {
      await deleteDoc(reactionRef);
    } else {
      await setDoc(reactionRef, {
        messageId: params.messageId,
        userId: params.userId,
        emoji: params.emoji.slice(0, 16),
        createdAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, reactionRef.path);
  }
}

export function mapMessageDoc(id: string, data: Record<string, unknown>): Message {
  return {
    id,
    channelId: String(data.channelId ?? ''),
    authorId: String(data.authorId ?? ''),
    content: String(data.content ?? ''),
    timestamp: timestampToIso(data.createdAt),
    edited: Boolean(data.edited),
    pinned: Boolean(data.pinned),
    replyToId: typeof data.replyToId === 'string' && data.replyToId ? data.replyToId : undefined,
    reactions: [],
  };
}

export function mapChannelDoc(serverId: string, id: string, data: Record<string, unknown>): Channel {
  return {
    id,
    serverId,
    categoryId: 'cat_text',
    name: String(data.name ?? '一般'),
    type: (data.type as ChannelType) === 'announcement' ? 'announcement' : 'text',
    topic: typeof data.topic === 'string' ? data.topic : '',
    accessRoleId: typeof data.accessRoleId === 'string' ? data.accessRoleId : undefined,
    parentId: typeof data.parentId === 'string' ? data.parentId : undefined,
  };
}

export function mapRoleDoc(serverId: string, id: string, data: Record<string, unknown>): ServerRole {
  return {
    id,
    serverId,
    name: String(data.name ?? 'ロール'),
    color: typeof data.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(data.color) ? data.color : '#949CF7',
    position: typeof data.position === 'number' ? data.position : 0,
    hoist: Boolean(data.hoist),
    delegation: data.delegation === true,
    revision: typeof data.revision === 'number' ? data.revision : 0,
    permissions: normalizePermissionsMap(
      (data.permissions as Partial<ServerPermissionsMap> | undefined) ?? undefined,
    ),
  };
}

export function mapServerEventDoc(
  serverId: string,
  id: string,
  data: Record<string, unknown>,
): ServerEvent {
  return {
    id,
    serverId,
    title: String(data.title ?? 'イベント'),
    description: String(data.description ?? ''),
    location: String(data.location ?? ''),
    startAt: String(data.startAt ?? new Date().toISOString()),
    createdBy: String(data.createdBy ?? ''),
    rsvpIds: Array.isArray(data.rsvpIds) ? data.rsvpIds.map(String) : [],
  };
}
