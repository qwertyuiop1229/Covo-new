import type { Channel } from '../types/covo';

export interface TypingRecord {
  uid: string;
  displayName: string;
  updatedAt: number;
}

export interface RtdbReadState {
  channels: Record<string, number>;
  dms: Record<string, number>;
  mutedChannels: string[];
  mutedServers: string[];
}

export const TYPING_TTL_MS = 5000;

export function buildRtdbRoomBasePath(
  kind: 'messages' | 'reactions' | 'typing',
  mode: 'server' | 'dm',
  channelOrThreadId: string,
  serverId?: string,
): string | null {
  const cleanRoomId = channelOrThreadId.trim();
  if (!cleanRoomId || /[.#$[\]/]/.test(cleanRoomId)) return null;

  if (mode === 'server') {
    const cleanServerId = (serverId ?? '').trim();
    if (!cleanServerId || /[.#$[\]/]/.test(cleanServerId)) return null;
    return `${kind}/servers/${cleanServerId}/${cleanRoomId}`;
  }

  return `${kind}/dmThreads/${cleanRoomId}`;
}

export function sanitizeRtdbKey(raw: string): string {
  return raw.replace(/[.#$[\]/]/g, '_').slice(0, 128);
}

export function filterActiveTypingUsers(
  records: Record<string, TypingRecord | null | undefined> | null | undefined,
  currentUid: string,
  nowMs: number,
  ttlMs: number = TYPING_TTL_MS,
): TypingRecord[] {
  if (!records || typeof records !== 'object') return [];
  return Object.values(records)
    .filter((rec): rec is TypingRecord => {
      if (!rec || typeof rec.uid !== 'string' || !rec.uid) return false;
      if (rec.uid === currentUid) return false;
      if (typeof rec.updatedAt !== 'number') return false;
      return nowMs - rec.updatedAt <= ttlMs;
    })
    .sort((a, b) => a.updatedAt - b.updatedAt);
}

export function formatTypingSummary(records: TypingRecord[]): string {
  if (records.length === 0) return '';
  if (records.length === 1) return `${records[0].displayName} が入力中...`;
  if (records.length === 2) {
    return `${records[0].displayName} と ${records[1].displayName} が入力中...`;
  }
  return `${records[0].displayName} ほか ${records.length - 1}人 が入力中...`;
}

export function parseRtdbReadState(raw: unknown): RtdbReadState {
  if (!raw || typeof raw !== 'object') {
    return { channels: {}, dms: {}, mutedChannels: [], mutedServers: [] };
  }
  const obj = raw as Record<string, unknown>;

  const channels: Record<string, number> = {};
  if (obj.channels && typeof obj.channels === 'object') {
    for (const [k, v] of Object.entries(obj.channels as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) channels[k] = v;
    }
  }

  const dms: Record<string, number> = {};
  if (obj.dms && typeof obj.dms === 'object') {
    for (const [k, v] of Object.entries(obj.dms as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) dms[k] = v;
    }
  }

  const mutedChannels: string[] = [];
  if (obj.mutedChannels && typeof obj.mutedChannels === 'object') {
    for (const [k, v] of Object.entries(obj.mutedChannels as Record<string, unknown>)) {
      if (v === true) mutedChannels.push(k);
    }
  }

  const mutedServers: string[] = [];
  if (obj.mutedServers && typeof obj.mutedServers === 'object') {
    for (const [k, v] of Object.entries(obj.mutedServers as Record<string, unknown>)) {
      if (v === true) mutedServers.push(k);
    }
  }

  return { channels, dms, mutedChannels, mutedServers };
}

export function applyChannelReadState(
  channels: Channel[],
  latestActivityByChannel: Record<string, number>,
  lastReadByChannel: Record<string, number>,
  activeChannelId: string,
  mutedChannelIds: string[],
  mutedServerIds: string[],
  serverId: string,
): Channel[] {
  const isServerMuted = mutedServerIds.includes(serverId);
  return channels.map((ch) => {
    if (ch.id === activeChannelId) {
      return { ...ch, unread: false, mentionCount: 0 };
    }
    if (isServerMuted || mutedChannelIds.includes(ch.id)) {
      return { ...ch, unread: false };
    }
    const latestTs = latestActivityByChannel[ch.id] ?? 0;
    const readTs = lastReadByChannel[ch.id] ?? 0;
    if (latestTs > readTs) {
      return { ...ch, unread: true };
    }
    return ch.unread ? { ...ch, unread: false } : ch;
  });
}

export function loadLocalReadState(uid: string): RtdbReadState {
  if (typeof window === 'undefined' || !uid) {
    return { channels: {}, dms: {}, mutedChannels: [], mutedServers: [] };
  }
  try {
    const raw = window.localStorage.getItem(`covo_read_state_${uid}`);
    if (!raw) return { channels: {}, dms: {}, mutedChannels: [], mutedServers: [] };
    return parseRtdbReadState(JSON.parse(raw));
  } catch {
    return { channels: {}, dms: {}, mutedChannels: [], mutedServers: [] };
  }
}

export function saveLocalReadState(uid: string, state: RtdbReadState): void {
  if (typeof window === 'undefined' || !uid) return;
  try {
    const mutedChObj: Record<string, boolean> = {};
    state.mutedChannels.forEach((id) => {
      mutedChObj[id] = true;
    });
    const mutedSrvObj: Record<string, boolean> = {};
    state.mutedServers.forEach((id) => {
      mutedSrvObj[id] = true;
    });
    window.localStorage.setItem(
      `covo_read_state_${uid}`,
      JSON.stringify({
        channels: state.channels,
        dms: state.dms,
        mutedChannels: mutedChObj,
        mutedServers: mutedSrvObj,
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}
