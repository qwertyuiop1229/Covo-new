import React from 'react';
import { Crown } from 'lucide-react';
import type { CovoState } from '../state/covoReducer';
import type { User } from '../types/covo';
import { compareServerRolePriority, getMemberTopRole, serverRoleRank } from '../utils/covoModel';
import { LastOnline } from './LastOnline';
import { AvatarWithStatus } from './AvatarWithStatus';

interface MemberListProps {
  state: CovoState;
  compactOpen?: boolean;
  width?: number;
  onSelectUser: (userId: string, rect: DOMRect) => void;
  onContextMenuUser?: (userId: string, x: number, y: number) => void;
}

export const MemberList: React.FC<MemberListProps> = ({
  state,
  compactOpen = false,
  width,
  onSelectUser,
  onContextMenuUser,
}) => {
  const server = state.servers.find((s) => s.id === state.activeServerId);
  if (!server) return null;

  const highestRoles = new Map(server.memberIds.map(id => [id, getMemberTopRole(server, id)]));
  const members = server.memberIds
    .map((id) => state.users[id])
    .filter((u): u is User => Boolean(u));

  const hoistedRoles = [...(server.roles ?? [])]
    .filter((r) => r.hoist)
    .sort(compareServerRolePriority);

  const onlineMembers = members.filter((u) => u.status !== 'offline')
    .sort((a,b)=>serverRoleRank(server,b.id)-serverRoleRank(server,a.id));
  const offlineMembers = members.filter((u) => u.status === 'offline')
    .sort((a,b)=>(b.lastOnlineAt??0)-(a.lastOnlineAt??0));
  const assignedOnlineIds = new Set<string>();

  const groups: Array<{
    key: string;
    title: string;
    color?: string;
    list: User[];
    isOffline?: boolean;
  }> = [];

  for (const role of hoistedRoles) {
    const roleMembers = onlineMembers.filter((u) => {
      if (assignedOnlineIds.has(u.id)) return false;
      const memberRoleIds = server.memberRoles?.[u.id] ?? [];
      return memberRoleIds.includes(role.id);
    });
    if (roleMembers.length > 0) {
      roleMembers.forEach((u) => assignedOnlineIds.add(u.id));
      groups.push({
        key: `role_${role.id}`,
        title: role.name,
        color: role.color,
        list: roleMembers,
      });
    }
  }

  const remainingOnline = onlineMembers.filter((u) => !assignedOnlineIds.has(u.id));
  if (remainingOnline.length > 0) {
    groups.push({
      key: 'online',
      title: 'オンライン',
      list: remainingOnline,
    });
  }

  if (offlineMembers.length > 0) {
    groups.push({
      key: 'offline',
      title: 'オフライン',
      list: offlineMembers,
      isOffline: true,
    });
  }

  return (
    <aside
      aria-label="メンバーリスト"
      data-compact-open={compactOpen || undefined}
      className="covo-member-list dc-theme-surface w-60 shrink-0 border-l overflow-y-auto dc-scroll px-2 py-4 space-y-5 hidden lg:block"
      style={{
        width,
        backgroundColor: 'var(--dc-bg-sidebar)',
        borderColor: 'var(--dc-border-subtle)',
      }}
    >
      {groups.map((group) => (
        <div key={group.key}>
          <h3 className="px-2 pb-1.5 text-[11px] font-bold tracking-wide text-[var(--dc-text-muted)] tabular-nums flex items-center gap-1.5">
            {group.color && (
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: group.color }}
              />
            )}
            <span className="truncate">{group.title}</span>
            <span>— {group.list.length}</span>
          </h3>
          <div className="space-y-0.5">
            {group.list.map((member) => {
              const displayName = member.serverNicknames?.[server.id] || member.displayName;
              const topRole = highestRoles.get(member.id);
              const isOwner = server.ownerId === member.id;
              return (
                <button
                  key={member.id}
                  type="button"
                  onClick={(e) => onSelectUser(member.id, e.currentTarget.getBoundingClientRect())}
                  data-hold-menu="" onContextMenu={(e) => {
                    if (!onContextMenuUser) return;
                    e.preventDefault();
                    onContextMenuUser(member.id, e.clientX, e.clientY);
                  }}
                  className={`w-full px-2 py-1.5 rounded-md flex items-center gap-2.5 text-left hover:bg-[var(--dc-bg-modifier-hover)] transition-colors cursor-pointer ${
                    group.isOffline ? 'opacity-70 hover:opacity-100' : ''
                  }`}
                >
                  <AvatarWithStatus
                    user={member}
                    size={32}
                    statusSize="sm"
                    ringColor="var(--dc-bg-sidebar)"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 min-w-0">
                      <span
                        className="text-[14px] font-medium truncate leading-tight"
                        style={{
                          color: topRole?.color && state.theme === 'light'
                            ? `color-mix(in srgb, ${topRole.color} var(--covo-role-ink), var(--dc-text-primary))`
                            : topRole?.color ?? 'var(--dc-text-primary)',
                        }}
                      >
                        {displayName}
                      </span>
                      {isOwner && (
                        <Crown
                          className="w-3 h-3 text-[#F0B232] shrink-0"
                          aria-label="サーバーオーナー"
                        />
                      )}
                      {member.status === 'offline' && !!member.lastOnlineAt && <LastOnline seconds={member.lastOnlineAt} compact />}
                    </div>
                    {(member.activity || member.customStatus) && (
                      <div className="text-[11px] text-[var(--dc-text-muted)] truncate leading-tight">
                        {member.activity
                          ? `${member.activity.name} を${
                              member.activity.type === 'listening'
                                ? '再生中'
                                : member.activity.type === 'working'
                                  ? '実行中'
                                  : 'プレイ中'
                            }`
                          : member.customStatus}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </aside>
  );
};

