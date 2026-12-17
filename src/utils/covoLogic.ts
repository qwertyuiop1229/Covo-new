import type {
  DirectMessageThread,
  FriendRelation,
  FriendsTab,
  Message,
  MessageReaction,
  Server,
  User,
} from '../types/covo';

/**
 * Determines whether a message should visually group under the previous message
 * (same author, within 5 minutes, not a reply, and same calendar day).
 */
export function shouldGroupMessages(prev: Message | undefined, curr: Message): boolean {
  if (!prev) return false;
  if (prev.authorId !== curr.authorId) return false;
  if (curr.replyToId) return false;

  const prevDate = new Date(prev.timestamp);
  const currDate = new Date(curr.timestamp);
  if (
    prevDate.getFullYear() !== currDate.getFullYear() ||
    prevDate.getMonth() !== currDate.getMonth() ||
    prevDate.getDate() !== currDate.getDate()
  ) {
    return false;
  }

  const diffMs = currDate.getTime() - prevDate.getTime();
  return diffMs >= 0 && diffMs <= 5 * 60 * 1000;
}

/**
 * Formats message timestamp in Japanese Covo style.
 */
export function formatCovoTimestamp(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  if (isSameDay) {
    return `今日 ${hh}:${mm}`;
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();

  if (isYesterday) {
    return `昨日 ${hh}:${mm}`;
  }

  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${hh}:${mm}`;
}

export function formatShortTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDateDivider(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

export function isDifferentDay(prevIso: string | undefined, currIso: string): boolean {
  if (!prevIso) return true;
  const a = new Date(prevIso);
  const b = new Date(currIso);
  return (
    a.getFullYear() !== b.getFullYear() ||
    a.getMonth() !== b.getMonth() ||
    a.getDate() !== b.getDate()
  );
}

/**
 * Filters friends according to the active Friends tab and search query.
 */
export function filterFriends(
  relations: FriendRelation[],
  usersById: Record<string, User>,
  tab: FriendsTab,
  query: string,
): Array<{ relation: FriendRelation; user: User }> {
  const normalizedQuery = query.trim().toLowerCase();

  return relations
    .map((relation) => ({ relation, user: usersById[relation.userId] }))
    .filter((item): item is { relation: FriendRelation; user: User } => {
      if (!item.user) return false;
      if (tab === 'online') {
        if (item.relation.type !== 'friend' || item.user.status === 'offline') return false;
      } else if (tab === 'all') {
        if (item.relation.type !== 'friend') return false;
      } else if (tab === 'pending') {
        if (item.relation.type !== 'pending_in' && item.relation.type !== 'pending_out') return false;
      } else if (tab === 'blocked') {
        if (item.relation.type !== 'blocked') return false;
      } else {
        return false;
      }

      if (!normalizedQuery) return true;
      return (
        item.user.displayName.toLowerCase().includes(normalizedQuery) ||
        item.user.username.toLowerCase().includes(normalizedQuery)
      );
    });
}

/**
 * Toggles a reaction emoji on a message's reaction list.
 */
export function toggleMessageReaction(
  reactions: MessageReaction[],
  emoji: string,
): MessageReaction[] {
  const existing = reactions.find((r) => r.emoji === emoji);
  if (!existing) {
    return [...reactions, { emoji, count: 1, reactedByMe: true }];
  }
  if (existing.reactedByMe) {
    const nextCount = existing.count - 1;
    if (nextCount <= 0) {
      return reactions.filter((r) => r.emoji !== emoji);
    }
    return reactions.map((r) =>
      r.emoji === emoji ? { ...r, count: nextCount, reactedByMe: false } : r,
    );
  }
  return reactions.map((r) =>
    r.emoji === emoji ? { ...r, count: r.count + 1, reactedByMe: true } : r,
  );
}

/**
 * Clamps resizable channel sidebar width within Covo Visual Refresh bounds.
 */
export function clampSidebarWidth(width: number): number {
  return Math.max(210, Math.min(380, Math.round(width)));
}

export interface QuickSwitcherResult {
  id: string;
  kind: 'channel' | 'dm' | 'server';
  label: string;
  sublabel: string;
  serverId?: string;
  channelId?: string;
  threadId?: string;
  unread?: boolean;
}

/**
 * Builds and ranks Quick Switcher (Ctrl+K) results across servers, channels, and DMs.
 */
export function searchQuickSwitcher(
  query: string,
  servers: Server[],
  dmThreads: DirectMessageThread[],
  usersById: Record<string, User>,
): QuickSwitcherResult[] {
  const q = query.trim().toLowerCase();
  const results: QuickSwitcherResult[] = [];

  for (const thread of dmThreads) {
    const user = usersById[thread.userId];
    if (!user) continue;
    if (
      !q ||
      user.displayName.toLowerCase().includes(q) ||
      user.username.toLowerCase().includes(q)
    ) {
      results.push({
        id: `dm-${thread.id}`,
        kind: 'dm',
        label: user.displayName,
        sublabel: `@${user.username} · ダイレクトメッセージ`,
        threadId: thread.id,
        unread: thread.unreadCount > 0,
      });
    }
  }

  for (const server of servers) {
    for (const channel of server.channels) {
      if (
        !q ||
        channel.name.toLowerCase().includes(q) ||
        server.name.toLowerCase().includes(q)
      ) {
        results.push({
          id: `ch-${channel.id}`,
          kind: 'channel',
          label: channel.type === 'voice' ? `🔊 ${channel.name}` : `# ${channel.name}`,
          sublabel: server.name,
          serverId: server.id,
          channelId: channel.id,
          unread: Boolean(channel.unread || (channel.mentionCount && channel.mentionCount > 0)),
        });
      }
    }
  }

  return results.slice(0, 18);
}

export function getStatusLabelJa(status: User['status']): string {
  switch (status) {
    case 'online':
      return 'オンライン';
    case 'idle':
      return '退席中';
    case 'dnd':
      return '取り込み中';
    case 'offline':
      return 'オフライン';
  }
}

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Clamps a floating element (e.g. context menu or popout) inside viewport bounds.
 */
export function clampFloatingBox(
  anchorX: number,
  anchorY: number,
  boxWidth: number,
  boxHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin: number = 10,
): { left: number; top: number } {
  let left = anchorX;
  let top = anchorY;

  if (left + boxWidth > viewportWidth - margin) {
    left = Math.max(margin, anchorX - boxWidth);
  }
  if (top + boxHeight > viewportHeight - margin) {
    top = Math.max(margin, anchorY - boxHeight);
  }

  left = Math.max(margin, Math.min(viewportWidth - boxWidth - margin, left));
  top = Math.max(margin, Math.min(viewportHeight - boxHeight - margin, top));
  return { left, top };
}

/**
 * Computes a viewport-safe tooltip position with automatic edge flipping and clamping.
 */
export function computeTooltipPosition(
  triggerRect: RectLike,
  tooltipWidth: number,
  tooltipHeight: number,
  preferredSide: 'top' | 'bottom' | 'left' | 'right',
  viewportWidth: number,
  viewportHeight: number,
  gap: number = 8,
  margin: number = 10,
): { left: number; top: number; resolvedSide: 'top' | 'bottom' | 'left' | 'right' } {
  let side = preferredSide;

  if (side === 'top' && triggerRect.top - gap - tooltipHeight < margin) {
    side = 'bottom';
  } else if (side === 'bottom' && triggerRect.bottom + gap + tooltipHeight > viewportHeight - margin) {
    side = 'top';
  } else if (side === 'left' && triggerRect.left - gap - tooltipWidth < margin) {
    side = 'right';
  } else if (side === 'right' && triggerRect.right + gap + tooltipWidth > viewportWidth - margin) {
    side = 'left';
  }

  let left = 0;
  let top = 0;

  if (side === 'top') {
    left = triggerRect.left + triggerRect.width / 2 - tooltipWidth / 2;
    top = triggerRect.top - gap - tooltipHeight;
  } else if (side === 'bottom') {
    left = triggerRect.left + triggerRect.width / 2 - tooltipWidth / 2;
    top = triggerRect.bottom + gap;
  } else if (side === 'left') {
    left = triggerRect.left - gap - tooltipWidth;
    top = triggerRect.top + triggerRect.height / 2 - tooltipHeight / 2;
  } else {
    left = triggerRect.right + gap;
    top = triggerRect.top + triggerRect.height / 2 - tooltipHeight / 2;
  }

  left = Math.max(margin, Math.min(viewportWidth - tooltipWidth - margin, left));
  top = Math.max(margin, Math.min(viewportHeight - tooltipHeight - margin, top));

  return { left, top, resolvedSide: side };
}
