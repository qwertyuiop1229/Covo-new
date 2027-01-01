export type UserStatus = 'online' | 'idle' | 'dnd' | 'offline';
export type ThemeId = 'ash' | 'dark' | 'onyx' | 'midnight' | 'light';
export type UiDensity = 'compact' | 'default' | 'spacious';
export type ChannelType = 'text' | 'voice' | 'announcement' | 'forum';
export type FriendsTab = 'online' | 'all' | 'pending' | 'blocked' | 'add';
export type DmSubView = 'friends' | { threadId: string };
export type AvatarDecorationId = 'none' | 'neon' | 'sakura' | 'aurora' | 'gold' | 'frost' | 'orbit' | 'tide' | 'prism';

export type SettingsTabId =
  | 'account'
  | 'profile'
  | 'security'
  | 'privacy'
  | 'appearance'
  | 'accessibility'
  | 'text_images'
  | 'notifications'
  | 'about'
  | 'diagnostics'
  | 'keybinds';

export interface User {
  id: string;
  username: string;
  displayName: string;
  pronouns?: string;
  avatarUrl?: string;
  avatarColor: string;
  avatarDecoration?: AvatarDecorationId;
  bannerColor: string;
  defaultBannerColor?: string;
  profileBannerPending?: boolean;
  bannerUrl?: string;
  profileThemeColors?: [string, string];
  status: UserStatus;
  lastOnlineAt?: number;
  customStatus?: string;
  activity?: {
    type: 'playing' | 'listening' | 'streaming' | 'working';
    name: string;
    detail?: string;
  };
  bio: string;
  roles?: string[];
  serverNicknames?: Record<string, string>;
  joinedAt: string;
  badges?: ('early' | 'creator' | 'dev' | 'contributor')[];
  email?: string;
  phone?: string;
  twoFactorEnabled?: boolean;
  isBot?: boolean;
}

export interface MessageReaction {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

export interface MessageEmbed {
  title: string;
  description: string;
  url?: string;
  color: string;
  provider?: string;
  footer?: string;
}

export interface Message {
  id: string;
  channelId: string;
  authorId: string;
  content: string;
  timestamp: string; // ISO string
  edited?: boolean;
  pinned?: boolean;
  replyToId?: string;
  reactions: MessageReaction[];
  embed?: MessageEmbed;
  attachmentName?: string;
  attachmentSize?: string;
  mentionMe?: boolean;
  mentionRoleOrEveryone?: boolean;
}

export interface Channel {
  id: string;
  serverId: string;
  categoryId: string | null;
  name: string;
  type: ChannelType;
  topic?: string;
  accessRoleId?: string;
  parentId?: string;
  unread?: boolean;
  mentionCount?: number;
  locked?: boolean;
  voiceUsers?: string[]; // user IDs currently in voice
  userLimit?: number;
}

export interface Category {
  id: string;
  serverId: string;
  name: string;
  collapsed?: boolean;
}

export type ServerPermission =
  | 'administrator'
  | 'manageServer'
  | 'manageRoles'
  | 'manageChannels'
  | 'manageMessages'
  | 'kickMembers'
  | 'createExpressions'
  | 'manageExpressions'
  | 'createInvites'
  | 'sendMessages';

export type ServerPermissionsMap = Record<Exclude<ServerPermission, 'createExpressions' | 'manageExpressions'>, boolean> &
  Partial<Record<'createExpressions' | 'manageExpressions', boolean>>;

export interface ServerRole {
  id: string;
  serverId: string;
  name: string;
  color: string;
  position: number;
  hoist: boolean;
  delegation?: boolean;
  revision?: number;
  permissions: ServerPermissionsMap;
}

export interface ServerEvent {
  id: string;
  serverId: string;
  title: string;
  description: string;
  location: string;
  startAt: string;
  createdBy: string;
  rsvpIds: string[];
}

export interface Server {
  id: string;
  name: string;
  shortName: string;
  iconUrl?: string;
  accentColor: string;
  description: string;
  ownerId?: string;
  suspended?: boolean;
  deletionJob?: boolean;
  categories: Category[];
  channels: Channel[];
  memberIds: string[];
  memberWatchFailed?: boolean;
  memberDetailsReady?: boolean;
  roles?: ServerRole[];
  events?: ServerEvent[] | null;
  memberRoles?: Record<string, string[]>;
  memberRoleOrder?: Record<string, string[]>;
  memberTimeouts?: Record<string, number>;
  memberJoinedAt?: Record<string, number>;
  memberPermissions?: Record<string, ServerPermissionsMap>;
  folderId?: string;
}

export interface ServerFolder {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
}

export interface DirectMessageThread {
  id: string;
  userId: string;
  unreadCount: number;
  lastMessagePreview?: string;
}

export interface FriendRelation {
  userId: string;
  type: 'friend' | 'pending_in' | 'pending_out' | 'blocked';
}

export interface AppSettings {
  compactMessageMode: boolean;
  bubbleMessageMode?: boolean;
  messageGroupSpacing: number; // px
  bubbleMessageGroupSpacing?: number; // px
  bottomSpacing?: number; // px relative to the device layout
  zoomLevel: number; // %
  reduceMotion: boolean;
  showEmbeds: boolean;
  enterToSend: boolean;
  desktopNotif: boolean;
  unreadBadge: boolean;
  soundNotif: boolean;
}

export interface ContextMenuState {
  x: number;
  y: number;
  kind: 'server' | 'channel' | 'message' | 'user' | 'dm';
  targetId: string;
  extraId?: string;
}

export type ActiveModal =
  | null
  | { type: 'settings'; tab: SettingsTabId }
  | { type: 'quick_switcher' }
  | { type: 'create_server' }
  | { type: 'create_channel'; serverId: string; categoryId: string | null }
  | { type: 'edit_channel'; serverId: string; channelId: string }
  | { type: 'server_events'; serverId: string }
  | { type: 'server_nickname'; serverId: string }
  | { type: 'invite'; serverId: string; channelName?: string }
  | { type: 'server_info'; serverId: string }
  | { type: 'server_settings'; serverId: string; confirmDelete?: boolean; tab?: 'overview' | 'roles' | 'members' | 'emoji' | 'sticker' }
  | {
      type: 'confirm_delete_message';
      channelId: string;
      messageId: string;
      authorName: string;
      preview: string;
    }
  | { type: 'confirm_leave'; serverId:string }
  | { type: 'confirm_kick_member'; serverId: string; userId: string; displayName: string }
  | { type: 'user_search' }
  | { type: 'invite_preview'; code: string }
  | { type: 'full_profile'; userId: string; section?: 'servers' | 'friends' };
