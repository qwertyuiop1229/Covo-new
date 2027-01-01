import { canOpenServerChannel } from '../utils/covoModel';
import type { ChatLocation } from '../utils/localChatState';
import { pickDeviceDisplayPreferences } from '../utils/deviceDisplayPreferences';
import type {
  ActiveModal,
  AppSettings,
  AvatarDecorationId,
  ChannelType,
  ContextMenuState,
  DirectMessageThread,
  DmSubView,
  FriendRelation,
  FriendsTab,
  Message,
  Server,
  ServerEvent,
  ServerFolder,
  ServerPermissionsMap,
  ServerRole,
  ThemeId,
  UiDensity,
  User,
  UserStatus,
} from '../types/covo';
import {
  CURRENT_USER_ID,
  INITIAL_APP_SETTINGS,
  INITIAL_DM_THREADS,
  INITIAL_FRIENDS,
  INITIAL_FOLDERS,
  INITIAL_MESSAGES,
  INITIAL_SERVERS,
  INITIAL_USERS,
} from '../data/initialData';
import { clampSidebarWidth, toggleMessageReaction } from '../utils/covoLogic';
import {
  OWNER_PERMISSIONS,
  computeEffectivePermissions,
  generateShortName,
} from '../utils/covoModel';
import type { RtdbReadState } from '../utils/rtdbModel';
import type { PresenceRecord } from '../services/rtdbService';

export interface CovoState {
  serverInvites?: {ticket:string;room:string;title:string;sender:string;icon?:string;accent?:string}[];
  appMode: 'demo' | 'firebase';
  currentUserId: string;
  messagesLoading: boolean;
  connectionError: string | null;

  users: Record<string, User>;
  servers: Server[];
  serverOrderEdit?: 'draft' | 'saving' | 'failed';
  folders: ServerFolder[];
  dmThreads: DirectMessageThread[];
  dmReadOnViewOnly?: boolean;
  friends: FriendRelation[];
  messages: Record<string, Message[]>;
  typingSummaryByRoom: Record<string, string>;
  lastReadByChannel: Record<string, number>;
  lastReadByDm: Record<string, number>;

  // Navigation
  activeNav: 'dm' | 'server' | 'discover';
  activeServerId: string;
  activeChannelId: string;
  dmSubView: DmSubView;
  friendsTab: FriendsTab;
  highlightedMessageId: string | null;

  // Voice & Audio
  connectedVoiceChannelId: string | null;
  voiceChannelViewOpen: boolean;
  muted: boolean;
  deafened: boolean;
  cameraOn: boolean;
  screenShareOn: boolean;

  // UI & Layout Preferences
  theme: ThemeId;
  slot?: number;
  tint?: number;
  density: UiDensity;
  fontSize: number;
  sidebarWidth: number;
  showMemberList: boolean;
  mutedChannelIds: string[];
  mutedServerIds: string[];
  dismissedMentionIds: string[];
  appSettings: AppSettings;

  // Interactive Overlays
  activeModal: ActiveModal;
  contextMenu: ContextMenuState | null;
  replyToMessageId: string | null;
  toastMessage: string | null;
  toastQueue?: string[];
}

export const INITIAL_STATE: CovoState = {
  appMode: 'demo',
  currentUserId: CURRENT_USER_ID,
  messagesLoading: false,
  connectionError: null,

  users: INITIAL_USERS,
  servers: INITIAL_SERVERS,
  folders: INITIAL_FOLDERS,
  dmThreads: INITIAL_DM_THREADS,
  friends: INITIAL_FRIENDS,
  messages: INITIAL_MESSAGES,
  typingSummaryByRoom: {},
  lastReadByChannel: {},
  lastReadByDm: {},

  activeNav: 'server',
  activeServerId: 'srv_tokyo',
  activeChannelId: 'ch_general',
  dmSubView: 'friends',
  friendsTab: 'online',
  highlightedMessageId: null,

  connectedVoiceChannelId: null,
  voiceChannelViewOpen: false,
  muted: false,
  deafened: false,
  cameraOn: false,
  screenShareOn: false,

  theme: 'ash',
  density: 'default',
  fontSize: 15,
  sidebarWidth: 248,
  showMemberList: true,
  mutedChannelIds: [],
  mutedServerIds: [],
  dismissedMentionIds: [],
  appSettings: INITIAL_APP_SETTINGS,

  activeModal: null,
  contextMenu: null,
  replyToMessageId: null,
  toastMessage: null,
};

export type CovoAction =
  | { type: 'RESTORE_CHAT'; location: ChatLocation }
  | { type: 'SELECT_HOME'; subView?: DmSubView }
  | { type: 'SELECT_DISCOVER' }
  | { type: 'SELECT_SERVER'; serverId: string }
  | { type: 'SELECT_CHANNEL'; serverId: string; channelId: string; highlightMessageId?: string }
  | { type: 'CLEAR_HIGHLIGHT_MESSAGE' }
  | { type: 'OPEN_DM_WITH_USER'; userId: string }
  | { type: 'CLOSE_DM_THREAD'; threadId: string }
  | { type: 'SET_FRIENDS_TAB'; tab: FriendsTab }
  | { type: 'TOGGLE_CATEGORY'; serverId: string; categoryId: string }
  | { type: 'TOGGLE_FOLDER'; folderId: string }
  | { type: 'SET_SIDEBAR_WIDTH'; width: number }
  | { type: 'TOGGLE_MEMBER_LIST' }
  | { type: 'TOGGLE_MUTE' }
  | { type: 'TOGGLE_DEAFEN' }
  | { type: 'TOGGLE_CAMERA' }
  | { type: 'TOGGLE_SCREENSHARE' }
  | { type: 'DISCONNECT_VOICE' }
  | { type: 'SET_VOICE_VIEW_OPEN'; open: boolean }
  | { type: 'SET_THEME'; theme: ThemeId }
  | { type: 'SET_DENSITY'; density: UiDensity }
  | { type: 'SET_FONT_SIZE'; size: number }
  | { type: 'SET_USER_STATUS'; status: UserStatus }
  | { type: 'SET_CUSTOM_STATUS'; text: string }
  | { type: 'UPDATE_MY_PROFILE'; displayName: string; bio: string }
  | {
      type: 'UPDATE_MY_PROFILE_FULL';
      done?: (ok: boolean) => void;
      payload: {
        displayName: string;
        pronouns: string;
        bio: string;
        bannerColor: string;
        bannerUrl?: string;
        avatarUrl?: string;
        avatarColor: string;
        avatarDecoration: AvatarDecorationId;
        profileThemeColors: [string, string];
        customStatus: string;
        serverId?: string;
        serverNickname?: string;
      };
    }
  | {
      type: 'UPDATE_MY_ACCOUNT';
      payload: Partial<Pick<User, 'displayName' | 'username' | 'email' | 'phone' | 'twoFactorEnabled'>>;
    }
  | { type: 'UPDATE_APP_SETTINGS'; patch: Partial<AppSettings> }
  | { type: 'SEND_MESSAGE'; channelId: string; content: string; attachmentName?: string }
  | { type: 'EDIT_MESSAGE'; channelId: string; messageId: string; content: string }
  | { type: 'DELETE_MESSAGE'; channelId: string; messageId: string }
  | { type: 'TOGGLE_PIN_MESSAGE'; channelId: string; messageId: string }
  | { type: 'TOGGLE_REACTION'; channelId: string; messageId: string; emoji: string }
  | { type: 'SET_REPLY_TO'; messageId: string | null }
  | { type: 'TOGGLE_MUTE_CHANNEL'; channelId: string }
  | { type: 'TOGGLE_MUTE_SERVER'; serverId: string }
  | { type: 'MARK_CHANNEL_READ'; serverId: string; channelId: string }
  | { type: 'MARK_SERVER_READ'; serverId: string; done?: (ok: boolean) => void }
  | { type: 'MARK_DM_READ'; threadId: string }
  | { type: 'DISMISS_MENTION'; messageId: string }
  | { type: 'ADD_SERVER'; name: string; accentColor: string; iconUrl?: string; onError?: (message: string) => void }
  | { type: 'UPDATE_SERVER_OVERVIEW'; serverId: string; name: string; description: string; accentColor: string; iconUrl?: string; done?: (ok: boolean) => void }
  | { type: 'DELETE_SERVER'; serverId: string }
  | { type: 'UPSERT_SERVER_ROLE'; serverId: string; role: ServerRole }
  | { type: 'DELETE_SERVER_ROLE'; serverId: string; roleId: string }
  | { type: 'SET_MEMBER_ROLES'; serverId: string; userId: string; roleIds: string[]; done?: (ok: boolean) => void }
  | { type: 'KICK_MEMBER'; serverId: string; userId: string }
  | { type: 'ADD_CHANNEL'; serverId: string; categoryId: string | null; name: string; channelType: ChannelType }
  | { type: 'UPDATE_CHANNEL'; serverId: string; channelId: string; name: string; topic: string }
  | { type: 'DELETE_CHANNEL'; serverId: string; channelId: string }
  | { type: 'SET_SERVER_NICKNAME'; serverId: string; nickname: string; done?: (ok: boolean) => void }
  | { type: 'UPSERT_SERVER_NICKNAMES'; serverId: string; nicknames: Record<string, string> }
  | {
      type: 'ADD_SERVER_EVENT';
      serverId: string;
      title: string;
      description: string;
      location: string;
      startAt: string;
    }
  | { type: 'TOGGLE_EVENT_RSVP'; serverId: string; eventId: string }
  | { type: 'DELETE_SERVER_EVENT'; serverId: string; eventId: string }
  | { type: 'ACCEPT_FRIEND'; userId: string }
  | { type: 'BLOCK_USER'; userId: string }
  | { type: 'INVITE_USER_TO_SERVER'; userId: string; serverId: string; done: (ok: boolean) => void }
  | { type: 'REMOVE_FRIEND_RELATION'; userId: string }
  | { type: 'ADD_FRIEND_REQUEST'; username: string }
  | { type: 'SET_FRIEND_RELATIONS'; relations: FriendRelation[] }
  | { type: 'APPLY_RTDB_READ_STATE'; readState: RtdbReadState }
  | { type: 'APPLY_PRESENCE_MAP'; presence: Record<string, PresenceRecord> }
  | { type: 'SET_ROOM_TYPING'; roomId: string; summary: string }
  | { type: 'SET_MODAL'; modal: ActiveModal }
  | { type: 'SET_CONTEXT_MENU'; menu: ContextMenuState | null }
  | { type: 'SHOW_TOAST'; message: string | null }
  | {
      type: 'HYDRATE_FIREBASE_SESSION';
      uid: string;
      publicUser: User;
      prefs: {
        theme: ThemeId;
        density: UiDensity;
        fontSize: number;
        reduceMotion: boolean;
        desktopNotif: boolean;
        soundNotif: boolean;
      };
    }
  | { type: 'SET_SERVERS'; servers: Server[] }
  | { type: 'REORDER_SERVERS'; order: string[] }
  | { type: 'SAVE_SERVER_ORDER' }
  | { type: 'DISCARD_SERVER_ORDER' }
  | { type: 'UPSERT_USERS'; users: Record<string, User> }
  | { type: 'SET_DM_THREADS'; dmThreads: DirectMessageThread[] }
  | { type: 'SET_CHANNEL_MESSAGES'; serverId: string; channelId: string; messages: Message[] }
  | { type: 'SET_MESSAGES_LOADING'; loading: boolean }
  | { type: 'SET_CONNECTION_ERROR'; error: string | null }
  | { type: 'RESET_TO_DEMO' };

export function covoReducer(state: CovoState, action: CovoAction): CovoState {
  if (action.type === 'REORDER_SERVERS') {
    const rank = new Map(action.order.map((id, index) => [id, index]));
    return {...state,servers:[...state.servers].sort((a,b)=>(rank.get(a.id)??rank.size)-(rank.get(b.id)??Infinity))};
  }
  switch (action.type) {
    case 'RESTORE_CHAT': {
      const target = action.location;
      if (target.kind === 'dm') {
        const thread = state.dmThreads.find(item => item.id === target.thread);
        if (!thread || state.friends.some(item => item.userId === thread.userId && item.type === 'blocked')) return state;
        return { ...state, activeNav: 'dm', dmSubView: { threadId: thread.id }, voiceChannelViewOpen: false };
      }
      const server = state.servers.find(item => item.id === target.server);
      const channel = server?.channels.find(item => item.id === target.channel);
      if (!server || server.suspended || server.deletionJob || !channel || channel.type === 'voice'
          || !canOpenServerChannel(server, state.currentUserId, channel)) return state;
      return { ...state, activeNav: 'server', activeServerId: server.id, activeChannelId: channel.id, voiceChannelViewOpen: false };
    }
    case 'SELECT_HOME': {
      const nextSubView = action.subView ?? state.dmSubView;
      let nextThreads = state.dmThreads;
      const nextLastReadByDm = { ...state.lastReadByDm };
      if (typeof nextSubView === 'object' && 'threadId' in nextSubView) {
        nextThreads = state.dmThreads.map((t) =>
          t.id === nextSubView.threadId ? { ...t, unreadCount: 0 } : t,
        );
        nextLastReadByDm[nextSubView.threadId] = Date.now();
      }
      return {
        ...state,
        activeNav: 'dm',
        dmSubView: nextSubView,
        dmThreads: nextThreads,
        lastReadByDm: nextLastReadByDm,
        voiceChannelViewOpen: false,
        replyToMessageId: null,
        contextMenu: null,
      };
    }

    case 'SELECT_DISCOVER':
      return {
        ...state,
        activeNav: 'discover',
        voiceChannelViewOpen: false,
        contextMenu: null,
      };

    case 'SELECT_SERVER': {
      const server = state.servers.find((s) => s.id === action.serverId);
      if (!server) return state;
      const firstTextChannel =
        server.channels.find((c) => c.type !== 'voice' && !c.parentId && canOpenServerChannel(server, state.currentUserId, c))
        ?? server.channels.find((c) => canOpenServerChannel(server, state.currentUserId, c));
      const nextChannelId = firstTextChannel ? firstTextChannel.id : '';
      return {
        ...state,
        activeNav: 'server',
        activeServerId: server.id,
        activeChannelId: nextChannelId,
        voiceChannelViewOpen: false,
        replyToMessageId: null,
        contextMenu: null,
        highlightedMessageId: null,
        lastReadByChannel: nextChannelId
          ? { ...state.lastReadByChannel, [nextChannelId]: Date.now() }
          : state.lastReadByChannel,
        servers: state.servers.map((s) =>
          s.id === server.id
            ? {
                ...s,
                channels: s.channels.map((c) =>
                  c.id === nextChannelId ? { ...c, unread: false, mentionCount: 0 } : c,
                ),
              }
            : s,
        ),
      };
    }

    case 'SELECT_CHANNEL': {
      const server = state.servers.find((s) => s.id === action.serverId);
      const channel = server?.channels.find((c) => c.id === action.channelId);
      if (!server || !channel || !canOpenServerChannel(server, state.currentUserId, channel)) return state;

      if (channel.type === 'voice') {
        const alreadyConnected = state.connectedVoiceChannelId === channel.id;
        const updatedServers = state.servers.map((s) => ({
          ...s,
          channels: s.channels.map((c) => {
            if (c.type !== 'voice') return c;
            const withoutMe = (c.voiceUsers ?? []).filter((id) => id !== state.currentUserId);
            if (c.id === channel.id) {
              return { ...c, voiceUsers: [...withoutMe, state.currentUserId] };
            }
            return { ...c, voiceUsers: withoutMe };
          }),
        }));

        return {
          ...state,
          activeNav: 'server',
          activeServerId: server.id,
          connectedVoiceChannelId: channel.id,
          voiceChannelViewOpen: alreadyConnected ? !state.voiceChannelViewOpen : true,
          servers: updatedServers,
          contextMenu: null,
        };
      }

      return {
        ...state,
        activeNav: 'server',
        activeServerId: server.id,
        activeChannelId: channel.id,
        voiceChannelViewOpen: false,
        replyToMessageId: null,
        contextMenu: null,
        highlightedMessageId: action.highlightMessageId ?? null,
        lastReadByChannel: { ...state.lastReadByChannel, [channel.id]: Date.now() },
        servers: state.servers.map((s) =>
          s.id === server.id
            ? {
                ...s,
                channels: s.channels.map((c) =>
                  c.id === channel.id ? { ...c, unread: false, mentionCount: 0 } : c,
                ),
              }
            : s,
        ),
      };
    }

    case 'CLEAR_HIGHLIGHT_MESSAGE':
      return { ...state, highlightedMessageId: null };

    case 'OPEN_DM_WITH_USER': {
      if (action.userId === state.currentUserId) return state;
      const isBlocked = state.friends.some(
        (f) => f.userId === action.userId && f.type === 'blocked',
      );
      if (isBlocked) {
        return {
          ...state,
          contextMenu: null,
          toastMessage: 'ブロック中のユーザーにはDMを開けません。先にブロックを解除してください。',
        };
      }
      let existing = state.dmThreads.find((t) => t.userId === action.userId);
      let nextThreads = state.dmThreads;
      if (!existing) {
        existing = {
          id: `dm_${action.userId}`,
          userId: action.userId,
          unreadCount: 0,
        };
        nextThreads = [existing, ...state.dmThreads];
      } else {
        nextThreads = state.dmThreads.map((t) =>
          t.id === existing!.id ? { ...t, unreadCount: 0 } : t,
        );
      }
      return {
        ...state,
        activeNav: 'dm',
        dmSubView: { threadId: existing.id },
        dmThreads: nextThreads,
        lastReadByDm: { ...state.lastReadByDm, [existing.id]: Date.now() },
        voiceChannelViewOpen: false,
        replyToMessageId: null,
        contextMenu: null,
      };
    }

    case 'CLOSE_DM_THREAD': {
      const nextThreads = state.dmThreads.filter((t) => t.id !== action.threadId);
      const isCurrent =
        typeof state.dmSubView === 'object' && state.dmSubView.threadId === action.threadId;
      return {
        ...state,
        dmThreads: nextThreads,
        dmSubView: isCurrent ? 'friends' : state.dmSubView,
      };
    }

    case 'SET_FRIENDS_TAB':
      return { ...state, friendsTab: action.tab };

    case 'TOGGLE_CATEGORY':
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                categories: s.categories.map((cat) =>
                  cat.id === action.categoryId ? { ...cat, collapsed: !cat.collapsed } : cat,
                ),
              }
            : s,
        ),
      };

    case 'TOGGLE_FOLDER':
      return {
        ...state,
        folders: state.folders.map((f) =>
          f.id === action.folderId ? { ...f, collapsed: !f.collapsed } : f,
        ),
      };

    case 'SET_SIDEBAR_WIDTH':
      return { ...state, sidebarWidth: clampSidebarWidth(action.width) };

    case 'TOGGLE_MEMBER_LIST':
      return { ...state, showMemberList: !state.showMemberList };

    case 'TOGGLE_MUTE':
      if (state.deafened && state.muted) {
        return { ...state, muted: false, deafened: false };
      }
      return { ...state, muted: !state.muted };

    case 'TOGGLE_DEAFEN': {
      const nextDeafened = !state.deafened;
      return {
        ...state,
        deafened: nextDeafened,
        muted: nextDeafened ? true : false,
      };
    }

    case 'TOGGLE_CAMERA':
      return { ...state, cameraOn: !state.cameraOn };

    case 'TOGGLE_SCREENSHARE':
      return { ...state, screenShareOn: !state.screenShareOn };

    case 'DISCONNECT_VOICE':
      return {
        ...state,
        connectedVoiceChannelId: null,
        voiceChannelViewOpen: false,
        cameraOn: false,
        screenShareOn: false,
        servers: state.servers.map((s) => ({
          ...s,
          channels: s.channels.map((c) =>
            c.type === 'voice'
              ? {
                  ...c,
                  voiceUsers: (c.voiceUsers ?? []).filter((id) => id !== state.currentUserId),
                }
              : c,
          ),
        })),
      };

    case 'SET_VOICE_VIEW_OPEN':
      return { ...state, voiceChannelViewOpen: action.open };

    case 'SET_THEME':
      return { ...state, theme: action.theme };

    case 'SET_DENSITY':
      return { ...state, density: action.density };

    case 'SET_FONT_SIZE':
      return { ...state, fontSize: Math.max(12, Math.min(20, action.size)) };

    case 'SET_USER_STATUS': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            status: action.status,
          },
        },
      };
    }

    case 'SET_CUSTOM_STATUS': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            customStatus: action.text || undefined,
          },
        },
      };
    }

    case 'UPDATE_MY_PROFILE': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            displayName: action.displayName.trim() || me.displayName,
            bio: action.bio,
          },
        },
      };
    }

    case 'UPDATE_MY_PROFILE_FULL': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      const nextNicknames = { ...(me.serverNicknames ?? {}) };
      if (action.payload.serverId) {
        if (action.payload.serverNickname?.trim()) {
          nextNicknames[action.payload.serverId] = action.payload.serverNickname.trim().slice(0, 32);
        } else {
          delete nextNicknames[action.payload.serverId];
        }
      }
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            displayName: action.payload.displayName.trim() || me.displayName,
            pronouns: action.payload.pronouns.trim(),
            bio: action.payload.bio,
            bannerColor: action.payload.bannerColor,
            bannerUrl: action.payload.bannerUrl,
            avatarColor: action.payload.avatarColor,
            avatarUrl: action.payload.avatarUrl ?? me.avatarUrl,
            avatarDecoration: action.payload.avatarDecoration,
            profileThemeColors: action.payload.profileThemeColors,
            customStatus: action.payload.customStatus.trim() || undefined,
            serverNicknames: nextNicknames,
          },
        },
      };
    }

    case 'UPDATE_MY_ACCOUNT': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            ...action.payload,
          },
        },
      };
    }

    case 'UPDATE_APP_SETTINGS':
      return {
        ...state,
        appSettings: {
          ...state.appSettings,
          ...action.patch,
        },
      };

    case 'SEND_MESSAGE': {
      const trimmed = action.content.trim();
      if (!trimmed && !action.attachmentName) return state;

      const dmThread = state.dmThreads.find((t) => t.id === action.channelId);
      if (dmThread && state.friends.some((f) => f.userId === dmThread.userId && f.type === 'blocked')) {
        return {
          ...state,
          toastMessage: 'ブロック中のユーザーにはメッセージを送信できません',
        };
      }

      const newMsg: Message = {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        channelId: action.channelId,
        authorId: state.currentUserId,
        content: trimmed,
        timestamp: new Date().toISOString(),
        replyToId: state.replyToMessageId ?? undefined,
        reactions: [],
        attachmentName: action.attachmentName,
        attachmentSize: action.attachmentName ? '1.4 MB' : undefined,
      };

      const existingList = state.messages[action.channelId] ?? [];
      const nextDmThreads = state.dmThreads.map((t) =>
        t.id === action.channelId
          ? { ...t, lastMessagePreview: trimmed || action.attachmentName }
          : t,
      );

      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: [...existingList, newMsg],
        },
        dmThreads: nextDmThreads,
        replyToMessageId: null,
      };
    }

    case 'EDIT_MESSAGE': {
      const list = state.messages[action.channelId] ?? [];
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: list.map((m) =>
            m.id === action.messageId ? { ...m, content: action.content, edited: true } : m,
          ),
        },
      };
    }

    case 'DELETE_MESSAGE': {
      const list = state.messages[action.channelId] ?? [];
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: list.filter((m) => m.id !== action.messageId),
        },
      };
    }

    case 'TOGGLE_PIN_MESSAGE': {
      const list = state.messages[action.channelId] ?? [];
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: list.map((m) =>
            m.id === action.messageId ? { ...m, pinned: !m.pinned } : m,
          ),
        },
      };
    }

    case 'TOGGLE_REACTION': {
      const list = state.messages[action.channelId] ?? [];
      return {
        ...state,
        messages: {
          ...state.messages,
          [action.channelId]: list.map((m) =>
            m.id === action.messageId
              ? { ...m, reactions: toggleMessageReaction(m.reactions, action.emoji) }
              : m,
          ),
        },
      };
    }

    case 'SET_REPLY_TO':
      return { ...state, replyToMessageId: action.messageId };

    case 'TOGGLE_MUTE_CHANNEL': {
      const exists = state.mutedChannelIds.includes(action.channelId);
      return {
        ...state,
        mutedChannelIds: exists
          ? state.mutedChannelIds.filter((id) => id !== action.channelId)
          : [...state.mutedChannelIds, action.channelId],
      };
    }

    case 'TOGGLE_MUTE_SERVER': {
      const exists = state.mutedServerIds.includes(action.serverId);
      return {
        ...state,
        mutedServerIds: exists
          ? state.mutedServerIds.filter((id) => id !== action.serverId)
          : [...state.mutedServerIds, action.serverId],
        contextMenu: null,
      };
    }

    case 'MARK_CHANNEL_READ':
      return {
        ...state,
        lastReadByChannel: { ...state.lastReadByChannel, [action.channelId]: Date.now() },
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                channels: s.channels.map((c) =>
                  c.id === action.channelId ? { ...c, unread: false, mentionCount: 0 } : c,
                ),
              }
            : s,
        ),
      };

    case 'MARK_SERVER_READ': {
      const targetSrv = state.servers.find((s) => s.id === action.serverId);
      const nextRead = { ...state.lastReadByChannel };
      const now = Date.now();
      targetSrv?.channels.forEach((c) => {
        nextRead[c.id] = now;
      });
      return {
        ...state,
        lastReadByChannel: nextRead,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                channels: s.channels.map((c) => ({ ...c, unread: false, mentionCount: 0 })),
              }
            : s,
        ),
        contextMenu: null,
      };
    }

    case 'MARK_DM_READ':
      return {
        ...state,
        lastReadByDm: { ...state.lastReadByDm, [action.threadId]: Date.now() },
        dmThreads: state.dmThreads.map((t) =>
          t.id === action.threadId ? { ...t, unreadCount: 0 } : t,
        ),
        contextMenu: null,
      };

    case 'DISMISS_MENTION':
      return {
        ...state,
        dismissedMentionIds: [...state.dismissedMentionIds, action.messageId],
      };

    case 'ADD_SERVER': {
      if (state.servers.filter((server) => server.ownerId === state.currentUserId).length >= 3) {
        return { ...state, toastMessage: '作成できるサーバーは1アカウントにつき3件までです。' };
      }
      const id = `srv_${Date.now()}`;
      const catTextId = `cat_t_${Date.now()}`;
      const catVoiceId = `cat_v_${Date.now()}`;
      const chGeneralId = `ch_g_${Date.now()}`;
      const chVoiceId = `ch_v_${Date.now()}`;
      const trimmed = action.name.trim() || '新しいサーバー';
      const shortName = trimmed.slice(0, 2).toUpperCase();

      const newServer: Server = {
        id,
        name: trimmed,
        shortName,
        accentColor: action.accentColor,
        description: `${trimmed} へようこそ！`,
        ownerId: state.currentUserId,
        memberIds: [state.currentUserId, 'u_yuki', 'u_takuya'],
        roles: [],
        events: [],
        memberRoles: { [state.currentUserId]: [] },
        memberPermissions: { [state.currentUserId]: { ...OWNER_PERMISSIONS } },
        categories: [
          { id: catTextId, serverId: id, name: 'テキストチャンネル', collapsed: false },
          { id: catVoiceId, serverId: id, name: 'ボイスチャンネル', collapsed: false },
        ],
        channels: [
          {
            id: chGeneralId,
            serverId: id,
            categoryId: catTextId,
            name: '一般',
            type: 'text',
            topic: '新しく作成されたチャンネルです。',
          },
          {
            id: chVoiceId,
            serverId: id,
            categoryId: catVoiceId,
            name: '一般通話',
            type: 'voice',
            voiceUsers: [],
          },
        ],
      };

      return {
        ...state,
        servers: [...state.servers, newServer],
        activeNav: 'server',
        activeServerId: id,
        activeChannelId: chGeneralId,
        activeModal: null,
        toastMessage: `サーバー「${trimmed}」を作成しました`,
      };
    }

    case 'UPDATE_SERVER_OVERVIEW': {
      const cleanName = action.name.trim() || 'サーバー';
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                name: cleanName,
                shortName: generateShortName(cleanName),
                description: action.description,
                accentColor: action.accentColor,
              }
            : s,
        ),
        toastMessage: 'サーバー設定を保存しました',
      };
    }

    case 'DELETE_SERVER': {
      const nextServers = state.servers.filter((s) => s.id !== action.serverId);
      const deletingActive = state.activeServerId === action.serverId;
      const nextActiveServer = deletingActive
        ? nextServers[0]
        : nextServers.find((s) => s.id === state.activeServerId) ?? nextServers[0];
      const nextChannelId = deletingActive
        ? nextActiveServer?.channels.find((c) => c.type !== 'voice')?.id ??
          nextActiveServer?.channels[0]?.id ??
          ''
        : state.activeChannelId;
      const modalBelongsToDeleted =
        state.activeModal &&
        'serverId' in state.activeModal &&
        state.activeModal.serverId === action.serverId;

      return {
        ...state,
        servers: nextServers,
        activeServerId: nextActiveServer?.id ?? '',
        activeChannelId: nextChannelId,
        activeNav:
          state.activeNav === 'server' && nextServers.length === 0 ? 'dm' : state.activeNav,
        activeModal: modalBelongsToDeleted ? null : state.activeModal,
        toastMessage: 'サーバーを削除しました',
      };
    }

    case 'UPSERT_SERVER_ROLE': {
      return {
        ...state,
        servers: state.servers.map((s) => {
          if (s.id !== action.serverId) return s;
          const prevRoles = s.roles ?? [];
          const exists = prevRoles.some((r) => r.id === action.role.id);
          const nextRoles = (
            exists
              ? prevRoles.map((r) => (r.id === action.role.id ? action.role : r))
              : [...prevRoles, action.role]
          ).sort((a, b) => b.position - a.position);

          const nextMemberPermissions: Record<string, ServerPermissionsMap> = {
            ...(s.memberPermissions ?? {}),
          };
          for (const memberId of s.memberIds) {
            const roleIds = s.memberRoles?.[memberId] ?? [];
            nextMemberPermissions[memberId] = computeEffectivePermissions(
              s.ownerId === memberId,
              roleIds,
              nextRoles,
            );
          }

          return {
            ...s,
            roles: nextRoles,
            memberPermissions: nextMemberPermissions,
          };
        }),
        toastMessage: `ロール「${action.role.name}」を保存しました`,
      };
    }

    case 'DELETE_SERVER_ROLE': {
      return {
        ...state,
        servers: state.servers.map((s) => {
          if (s.id !== action.serverId) return s;
          const nextRoles = (s.roles ?? []).filter((r) => r.id !== action.roleId);
          const nextMemberRoles: Record<string, string[]> = {};
          const nextMemberPermissions: Record<string, ServerPermissionsMap> = {};
          for (const memberId of s.memberIds) {
            const cleanedIds = (s.memberRoles?.[memberId] ?? []).filter((id) => id !== action.roleId);
            nextMemberRoles[memberId] = cleanedIds;
            nextMemberPermissions[memberId] = computeEffectivePermissions(
              s.ownerId === memberId,
              cleanedIds,
              nextRoles,
            );
          }
          return {
            ...s,
            roles: nextRoles,
            memberRoles: nextMemberRoles,
            memberPermissions: nextMemberPermissions,
          };
        }),
        toastMessage: 'ロールを削除しました',
      };
    }

    case 'SET_MEMBER_ROLES': {
      return {
        ...state,
        servers: state.servers.map((s) => {
          if (s.id !== action.serverId) return s;
          const roles = s.roles ?? [];
          const uniqueRoleIds = Array.from(new Set(action.roleIds)).slice(0, 20);
          const nextMemberRoles = {
            ...(s.memberRoles ?? {}),
            [action.userId]: uniqueRoleIds,
          };
          const nextMemberPermissions = {
            ...(s.memberPermissions ?? {}),
            [action.userId]: computeEffectivePermissions(
              s.ownerId === action.userId,
              uniqueRoleIds,
              roles,
            ),
          };
          return {
            ...s,
            memberRoles: nextMemberRoles,
            memberRoleOrder: { ...s.memberRoleOrder, [action.userId]: uniqueRoleIds },
            memberPermissions: nextMemberPermissions,
          };
        }),
      };
    }

    case 'KICK_MEMBER': {
      return {
        ...state,
        servers: state.servers.map((s) => {
          if (s.id !== action.serverId || s.ownerId === action.userId) return s;
          const nextMemberRoles = { ...(s.memberRoles ?? {}) };
          const nextMemberPermissions = { ...(s.memberPermissions ?? {}) };
          delete nextMemberRoles[action.userId];
          delete nextMemberPermissions[action.userId];
          return {
            ...s,
            memberIds: s.memberIds.filter((id) => id !== action.userId),
            memberRoles: nextMemberRoles,
            memberPermissions: nextMemberPermissions,
          };
        }),
        contextMenu: null,
        toastMessage: 'メンバーをサーバーからキックしました',
      };
    }

    case 'ADD_CHANNEL': {
      const cleanName =
        action.name.trim().toLowerCase().replace(/\s+/g, '-') || '新しいチャンネル';
      const newChId = `ch_${Date.now()}`;
      const nextServers = state.servers.map((s) =>
        s.id === action.serverId
          ? {
              ...s,
              channels: [
                ...s.channels,
                {
                  id: newChId,
                  serverId: action.serverId,
                  categoryId: action.categoryId,
                  name: cleanName,
                  type: action.channelType,
                  voiceUsers: action.channelType === 'voice' ? [] : undefined,
                  topic:
                    action.channelType !== 'voice'
                      ? `${cleanName} チャンネルのトピック`
                      : undefined,
                },
              ],
            }
          : s,
      );

      return {
        ...state,
        servers: nextServers,
        activeNav: 'server',
        activeServerId: action.serverId,
        activeChannelId: action.channelType !== 'voice' ? newChId : state.activeChannelId,
        activeModal: null,
        toastMessage: `チャンネル「${cleanName}」を作成しました`,
      };
    }

    case 'UPDATE_CHANNEL': {
      const cleanName =
        action.name.trim().toLowerCase().replace(/\s+/g, '-') || '一般';
      const cleanTopic = action.topic.trim();
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                channels: s.channels.map((c) =>
                  c.id === action.channelId
                    ? { ...c, name: cleanName, topic: cleanTopic }
                    : c,
                ),
              }
            : s,
        ),
        activeModal: null,
        toastMessage: `チャンネル「#${cleanName}」を更新しました`,
      };
    }

    case 'DELETE_CHANNEL': {
      const targetSrv = state.servers.find((s) => s.id === action.serverId);
      const removed = new Set((targetSrv?.channels ?? []).filter((c) => c.id === action.channelId || c.parentId === action.channelId).map((c) => c.id));
      const remaining = (targetSrv?.channels ?? []).filter((c) => !removed.has(c.id));
      const accessible = targetSrv ? remaining.filter((channel) => canOpenServerChannel(targetSrv, state.currentUserId, channel)) : [];
      const fallbackChannel = accessible.find((c) => c.type !== 'voice' && !c.parentId) ?? accessible[0] ?? null;
      const nextActiveChannelId =
        state.activeServerId === action.serverId && removed.has(state.activeChannelId)
          ? fallbackChannel?.id ?? ''
          : state.activeChannelId;

      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId ? { ...s, channels: remaining } : s,
        ),
        activeChannelId: nextActiveChannelId,
        connectedVoiceChannelId:
          state.connectedVoiceChannelId === action.channelId
            ? null
            : state.connectedVoiceChannelId,
        activeModal: null,
        contextMenu: null,
        toastMessage: 'チャンネルを削除しました',
      };
    }

    case 'SET_SERVER_NICKNAME': {
      const me = state.users[state.currentUserId];
      if (!me) return state;
      const nextNicknames = { ...(me.serverNicknames ?? {}) };
      const trimmed = action.nickname.trim().slice(0, 32);
      if (trimmed) {
        nextNicknames[action.serverId] = trimmed;
      } else {
        delete nextNicknames[action.serverId];
      }
      return {
        ...state,
        users: {
          ...state.users,
          [state.currentUserId]: {
            ...me,
            serverNicknames: nextNicknames,
          },
        },
        activeModal: null,
        toastMessage: trimmed
          ? `サーバーニックネームを「${trimmed}」に設定しました`
          : 'サーバーニックネームをリセットしました',
      };
    }

    case 'UPSERT_SERVER_NICKNAMES': {
      const nextUsers = { ...state.users };
      let changed = false;
      for (const [uid, nick] of Object.entries(action.nicknames)) {
        const user = nextUsers[uid];
        if (!user) continue;
        const curNick = user.serverNicknames?.[action.serverId] ?? '';
        if (curNick === nick) continue;
        const nextMap = { ...(user.serverNicknames ?? {}) };
        if (nick) {
          nextMap[action.serverId] = nick;
        } else {
          delete nextMap[action.serverId];
        }
        nextUsers[uid] = { ...user, serverNicknames: nextMap };
        changed = true;
      }
      if (!changed) return state;
      return { ...state, users: nextUsers };
    }

    case 'ADD_SERVER_EVENT': {
      const newEvent: ServerEvent = {
        id: `ev_${Date.now()}`,
        serverId: action.serverId,
        title: action.title.trim().slice(0, 80) || 'コミュニティイベント',
        description: action.description.trim().slice(0, 400),
        location: action.location.trim().slice(0, 80) || 'テキストチャンネル',
        startAt: action.startAt,
        createdBy: state.currentUserId,
        rsvpIds: [state.currentUserId],
      };
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? { ...s, events: [...(s.events ?? []), newEvent] }
            : s,
        ),
        toastMessage: `イベント「${newEvent.title}」を作成しました`,
      };
    }

    case 'TOGGLE_EVENT_RSVP': {
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                events: (s.events ?? []).map((ev) => {
                  if (ev.id !== action.eventId) return ev;
                  const exists = ev.rsvpIds.includes(state.currentUserId);
                  return {
                    ...ev,
                    rsvpIds: exists
                      ? ev.rsvpIds.filter((id) => id !== state.currentUserId)
                      : [...ev.rsvpIds, state.currentUserId],
                  };
                }),
              }
            : s,
        ),
      };
    }

    case 'DELETE_SERVER_EVENT': {
      return {
        ...state,
        servers: state.servers.map((s) =>
          s.id === action.serverId
            ? {
                ...s,
                events: (s.events ?? []).filter((ev) => ev.id !== action.eventId),
              }
            : s,
        ),
        toastMessage: 'イベントを削除しました',
      };
    }

    case 'ACCEPT_FRIEND':
      return {
        ...state,
        friends: state.friends.map((f) =>
          f.userId === action.userId ? { ...f, type: 'friend' } : f,
        ),
        toastMessage: 'フレンド申請を承認しました',
      };

    case 'BLOCK_USER': {
      const exists = state.friends.some((f) => f.userId === action.userId);
      return {
        ...state,
        friends: exists
          ? state.friends.map((f) =>
              f.userId === action.userId ? { ...f, type: 'blocked' } : f,
            )
          : [...state.friends, { userId: action.userId, type: 'blocked' }],
        contextMenu: null,
        toastMessage: 'ユーザーをブロックしました',
      };
    }

    case 'REMOVE_FRIEND_RELATION':
      return {
        ...state,
        friends: state.friends.filter((f) => f.userId !== action.userId),
      };

    case 'ADD_FRIEND_REQUEST': {
      const clean = action.username.trim().replace(/^@/, '');
      if (!clean) return state;
      const lower = clean.toLowerCase();
      const existingUser = Object.values(state.users).find(
        (u) => u.username.toLowerCase() === lower,
      );
      if (existingUser) {
        if (existingUser.id === state.currentUserId) {
          return { ...state, toastMessage: '自分自身にはフレンド申請を送れません' };
        }
        const existingRel = state.friends.find((f) => f.userId === existingUser.id);
        if (existingRel) {
          const msg =
            existingRel.type === 'friend'
              ? 'すでにフレンド登録されています'
              : existingRel.type === 'blocked'
                ? 'ブロック中のユーザーです。先にブロックを解除してください'
                : existingRel.type === 'pending_in'
                  ? `@${existingUser.username} からの申請が届いています（保留中から承認できます）`
                  : 'すでにフレンド申請を送信済みです';
          return { ...state, toastMessage: msg };
        }
        return {
          ...state,
          friends: [...state.friends, { userId: existingUser.id, type: 'pending_out' }],
          toastMessage: `@${existingUser.username} にフレンド申請を送信しました`,
        };
      }
      const newId = `u_req_${Date.now()}`;
      const newUser: User = {
        id: newId,
        username: clean,
        displayName: clean,
        avatarColor: '#5865F2',
        bannerColor: '#36393F',
        status: 'offline',
        bio: 'フレンド申請送信済み',
        joinedAt: '2026年12月9日',
      };
      return {
        ...state,
        users: { ...state.users, [newId]: newUser },
        friends: [...state.friends, { userId: newId, type: 'pending_out' }],
        toastMessage: `@${clean} にフレンド申請を送信しました`,
      };
    }

    case 'SET_FRIEND_RELATIONS':
      return {
        ...state,
        friends: action.relations,
      };

    case 'APPLY_RTDB_READ_STATE':
      return {
        ...state,
        lastReadByChannel: {
          ...state.lastReadByChannel,
          ...action.readState.channels,
        },
        lastReadByDm: {
          ...state.lastReadByDm,
          ...action.readState.dms,
        },
        mutedChannelIds: action.readState.mutedChannels,
        mutedServerIds: action.readState.mutedServers,
      };

    case 'APPLY_PRESENCE_MAP': {
      const nextUsers = { ...state.users };
      let changed = false;
      for (const [uid, rec] of Object.entries(action.presence)) {
        const cur = nextUsers[uid];
        if (!cur) continue;
        const nextCustom =
          rec.customStatus !== undefined ? rec.customStatus || undefined : cur.customStatus;
        if (cur.status !== rec.status || cur.customStatus !== nextCustom) {
          nextUsers[uid] = {
            ...cur,
            status: rec.status,
            customStatus: nextCustom,
          };
          changed = true;
        }
      }
      if (!changed) return state;
      return { ...state, users: nextUsers };
    }

    case 'SET_ROOM_TYPING':
      return {
        ...state,
        typingSummaryByRoom: {
          ...state.typingSummaryByRoom,
          [action.roomId]: action.summary,
        },
      };

    case 'SET_MODAL':
      return { ...state, activeModal: action.modal, contextMenu: null };

    case 'SET_CONTEXT_MENU':
      return { ...state, contextMenu: action.menu };

    case 'SHOW_TOAST':
      return { ...state, toastMessage: action.message, toastQueue: action.message ? [...(state.toastQueue ?? []), action.message].slice(-20) : [] };

    case 'HYDRATE_FIREBASE_SESSION':
      return {
        ...state,
        appMode: 'firebase',
        currentUserId: action.uid,
        connectionError: null,
        users: {
          [action.uid]: action.publicUser,
        },
        servers: [],
        folders: [],
        dmThreads: [],
        friends: [],
        messages: {},
        typingSummaryByRoom: {},
        lastReadByChannel: {},
        lastReadByDm: {},
        mutedChannelIds: [],
        mutedServerIds: [],
        activeNav: 'dm',
        activeServerId: '',
        activeChannelId: '',
        dmSubView: 'friends',
        theme: action.prefs.theme,
        density: action.prefs.density,
        fontSize: action.prefs.fontSize,
        appSettings: {
          ...state.appSettings,
          reduceMotion: action.prefs.reduceMotion,
          desktopNotif: action.prefs.desktopNotif,
          soundNotif: action.prefs.soundNotif,
        },
      };

    case 'SET_SERVERS': {
      const nextServers = action.servers;
      // Invalidate legacy previews in the same render that removes channel access.
      let messages = state.messages;
      for (const previous of state.servers) {
        const server = nextServers.find((item) => item.id === previous.id);
        if (server && server.channels === previous.channels && server.memberRoles === previous.memberRoles
          && server.memberPermissions === previous.memberPermissions && server.ownerId === previous.ownerId
          && server.roles === previous.roles && server.memberIds === previous.memberIds
          && !server.suspended && !server.deletionJob) continue;
        for (const { id } of previous.channels) {
          if (!Object.hasOwn(messages, id)) continue;
          const channel = server?.channels.find((item) => item.id === id);
          if (server && channel && !server.suspended && !server.deletionJob
            && canOpenServerChannel(server, state.currentUserId, channel)) continue;
          if (messages === state.messages) messages = { ...messages };
          delete messages[id];
        }
      }
      const stillHasActiveServer = nextServers.some((s) => s.id === state.activeServerId);
      const nextActiveServer = stillHasActiveServer
        ? nextServers.find((s) => s.id === state.activeServerId)
        : nextServers[0];
      const stillHasChannel = nextActiveServer?.channels.some(
        (c) => c.id === state.activeChannelId,
      );
      const nextChannelId = stillHasChannel
        ? state.activeChannelId
        : nextActiveServer?.channels.find((channel) => canOpenServerChannel(nextActiveServer, state.currentUserId, channel))?.id ?? '';
      return {
        ...state,
        messages,
        servers: nextServers,
        activeServerId: nextActiveServer?.id ?? '',
        activeChannelId: nextChannelId,
        activeNav:
          state.activeNav === 'server' && nextServers.length === 0 ? 'dm' : state.activeNav,
      };
    }

    case 'UPSERT_USERS': {
      const mergedUsers = { ...state.users };
      for (const [id, incomingUser] of Object.entries(action.users)) {
        const prev = mergedUsers[id];
        mergedUsers[id] = prev
          ? {
              ...incomingUser,
              serverNicknames: prev.serverNicknames ?? incomingUser.serverNicknames,
            }
          : incomingUser;
      }
      return {
        ...state,
        users: mergedUsers,
      };
    }

    case 'SET_DM_THREADS':
      return {
        ...state,
        dmThreads: action.dmThreads,
      };

    case 'SET_CHANNEL_MESSAGES':
      // A snapshot already queued before unsubscribe must not repopulate revoked history.
      if (action.serverId) {
        const server = state.servers.find((item) => item.id === action.serverId);
        const channel = server?.channels.find((item) => item.id === action.channelId);
        if (!server || !channel || server.suspended || server.deletionJob
          || !canOpenServerChannel(server, state.currentUserId, channel)) return state;
      }
      return {
        ...state,
        messagesLoading: false,
        messages: {
          ...state.messages,
          [action.channelId]: action.messages,
        },
      };

    case 'SET_MESSAGES_LOADING':
      return { ...state, messagesLoading: action.loading };

    case 'SET_CONNECTION_ERROR':
      return { ...state, connectionError: action.error };

    case 'RESET_TO_DEMO':
      return {
        ...INITIAL_STATE,
        appSettings: { ...INITIAL_STATE.appSettings, ...pickDeviceDisplayPreferences(state.appSettings) },
      };

    default:
      return state;
  }
}
