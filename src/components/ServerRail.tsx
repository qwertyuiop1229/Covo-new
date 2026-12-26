import React, { useState } from 'react';
import { Plus, Compass, FolderOpen } from 'lucide-react';
import type { CovoAction, CovoState } from '../state/covoReducer';
import type { Server } from '../types/covo';
import { Tooltip } from './Tooltip';

interface ServerRailProps {
  state: CovoState;
  dispatch: React.Dispatch<CovoAction>;
  onSelectServer?: (id: string) => void;
  onHome?: () => void;
  onDiscover?: () => void;
}

const ServerPill: React.FC<{ active: boolean; unread?: boolean; hovered?: boolean }> = ({
  active,
  unread,
  hovered,
}) => {
  const height = active ? 36 : hovered ? 20 : unread ? 8 : 0;
  return (
    <span
      className="dc-pill absolute left-0 w-1 rounded-r-full bg-[var(--dc-text-primary)] pointer-events-none"
      style={{
        height: `${height}px`,
        opacity: height > 0 ? 1 : 0,
      }}
      data-unread-marker={Boolean(unread && !active) || undefined}
      aria-hidden="true"
    />
  );
};

const ServerButton: React.FC<{
  server: Server;
  active: boolean;
  muted?: boolean;
  showUnread: boolean;
  onSelect: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}> = ({ server, active, muted = false, showUnread, onSelect, onContextMenu }) => {
  const [hovered, setHovered] = useState(false);
  const [failedImage, setFailedImage] = useState<string>();
  const unread = showUnread && !muted && server.channels.some((c) => c.unread);
  const mentionCount = muted || !showUnread
    ? 0
    : server.channels.reduce((sum, c) => sum + (c.mentionCount ?? 0), 0);

  return (
    <div
      className="dc-server-item relative w-[72px] flex items-center justify-center py-0.5"
      data-active={active ? 'true' : 'false'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <ServerPill active={active} unread={unread} hovered={hovered} />
      <Tooltip label={server.name} side="right">
        <button
          type="button"
          onClick={onSelect}
          data-hold-menu="" onContextMenu={onContextMenu}
          aria-label={server.name}
          aria-current={active ? 'page' : undefined}
          className="dc-server-icon relative w-11 h-11 flex items-center justify-center overflow-hidden cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--dc-brand)]"
          style={{
            backgroundColor: active || hovered ? server.accentColor : 'var(--dc-bg-sidebar)',
            color: active || hovered ? '#FFFFFF' : 'var(--dc-text-primary)',
          }}
        >
          {server.iconUrl && server.iconUrl !== failedImage ? (
            <img
              src={server.iconUrl}
              alt={server.name}
              referrerPolicy="no-referrer"
              onError={() => setFailedImage(server.iconUrl)}
              className="w-full h-full object-cover"
            />
          ) : (
            <span className="covo-server-label font-bold tracking-tight">{server.shortName}</span>
          )}
        </button>
      </Tooltip>

      {mentionCount > 0 && (
        <span
          className="absolute bottom-0 right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F23F42] text-white text-[11px] font-bold flex items-center justify-center border-2 tabular-nums pointer-events-none"
          style={{ borderColor: 'var(--dc-bg-rail)' }}
        >
          {mentionCount}
        </span>
      )}
    </div>
  );
};

export const ServerRail: React.FC<ServerRailProps> = ({ state, dispatch, onSelectServer, onHome, onDiscover }) => {
  const [homeHovered, setHomeHovered] = useState(false);
  const [addHovered, setAddHovered] = useState(false);
  const [discoverHovered, setDiscoverHovered] = useState(false);

  const showUnread = state.appSettings.unreadBadge;
  const totalDmUnread = state.dmThreads.reduce((sum, t) => sum + t.unreadCount, 0);
  const selectServer = onSelectServer ?? ((serverId: string) => dispatch({ type: 'SELECT_SERVER', serverId }));
  const standaloneServers = state.servers.filter((s) => !s.folderId);

  return (
    <nav
      aria-label="サーバー一覧"
      className="dc-theme-surface w-[72px] shrink-0 flex flex-col items-center pt-1.5 pb-[76px] gap-1.5 overflow-y-auto overflow-x-hidden dc-rail-scroll"
      style={{ backgroundColor: 'var(--dc-bg-rail)' }}
    >
      {/* Home / Direct Messages (Covo Speech Bubble Mark) */}
      <div
        className="dc-server-item relative w-[72px] flex items-center justify-center py-0.5"
        data-active={state.activeNav === 'dm' ? 'true' : 'false'}
        onMouseEnter={() => setHomeHovered(true)}
        onMouseLeave={() => setHomeHovered(false)}
      >
        <ServerPill active={state.activeNav === 'dm'} hovered={homeHovered} />
        <Tooltip label="ダイレクトメッセージ" side="right">
          <button
            type="button"
            onClick={onHome ?? (() => dispatch({ type: 'SELECT_HOME' }))}
            aria-label="ダイレクトメッセージ"
            aria-current={state.activeNav === 'dm' ? 'page' : undefined}
            className="dc-server-icon covo-dm-entry"
          >
            <img src="/covo-splash-mark.png" width={25} height={25} alt="" draggable={false} />
          </button>
        </Tooltip>

        {showUnread && totalDmUnread > 0 && (
          <span
            className="absolute bottom-0 right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F23F42] text-white text-[11px] font-bold flex items-center justify-center border-2 tabular-nums pointer-events-none"
            style={{ borderColor: 'var(--dc-bg-rail)' }}
          >
            {totalDmUnread}
          </span>
        )}
      </div>

      {/* Divider */}
      <div
        className="w-8 h-[2px] rounded-full my-0.5"
        style={{ backgroundColor: 'var(--dc-border-strong)' }}
      />

      {/* Top-level Servers */}
      {standaloneServers.slice(0, 2).map((server) => (
        <ServerButton
          key={server.id}
          server={server}
          active={state.activeNav === 'server' && state.activeServerId === server.id}
          showUnread={showUnread}
          muted={state.mutedServerIds.includes(server.id)}
          onSelect={() => selectServer(server.id)}
          data-hold-menu="" onContextMenu={(e) => {
            e.preventDefault();
            dispatch({
              type: 'SET_CONTEXT_MENU',
              menu: { x: e.clientX, y: e.clientY, kind: 'server', targetId: server.id },
            });
          }}
        />
      ))}

      {/* Expandable Server Folders (centered 52px capsule, pill anchored cleanly at rail left-0) */}
      {state.folders.map((folder) => {
        const folderServers = state.servers.filter((s) => s.folderId === folder.id);
        const hasActive =
          state.activeNav === 'server' &&
          folderServers.some((s) => s.id === state.activeServerId);
        const folderUnread = showUnread && folderServers.some(
          (s) => !state.mutedServerIds.includes(s.id) && s.channels.some((c) => c.unread),
        );
        const folderMentions = folderServers.reduce(
          (sum, s) =>
            state.mutedServerIds.includes(s.id)
              ? sum
              : sum + s.channels.reduce((cSum, c) => cSum + (c.mentionCount ?? 0), 0),
          0,
        );

        return (
          <div
            key={folder.id}
            className="w-[52px] rounded-[18px] flex flex-col items-center py-1 transition-colors"
            style={{
              backgroundColor: folder.collapsed ? 'transparent' : 'var(--dc-bg-sidebar)',
            }}
          >
            <div className="relative w-[72px] -mx-[10px] flex items-center justify-center">
              {folder.collapsed && (
                <ServerPill active={hasActive} unread={folderUnread} />
              )}
              <Tooltip label={folder.name} side="right">
                <button
                  type="button"
                  onClick={() => dispatch({ type: 'TOGGLE_FOLDER', folderId: folder.id })}
                  aria-label={`フォルダー ${folder.name}`}
                  aria-expanded={!folder.collapsed}
                  className="w-11 h-11 rounded-[15px] flex items-center justify-center cursor-pointer transition-colors"
                  style={{
                    backgroundColor: folder.collapsed
                      ? 'rgba(88, 101, 242, 0.2)'
                      : 'rgba(88, 101, 242, 0.26)',
                  }}
                >
                  {folder.collapsed ? (
                    <div className="grid grid-cols-2 gap-1 p-1.5">
                      {folderServers.slice(0, 4).map((fs) => (
                        <span
                          key={fs.id}
                          className="w-3.5 h-3.5 rounded-full flex items-center justify-center text-[7px] font-bold text-white"
                          style={{ backgroundColor: fs.accentColor }}
                        >
                          {fs.shortName.slice(0, 1)}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <FolderOpen className="w-5 h-5 text-[var(--dc-text-secondary)]" />
                  )}
                </button>
              </Tooltip>
              {showUnread && folder.collapsed && folderMentions > 0 && (
                <span
                  className="absolute -bottom-0.5 right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F23F42] text-white text-[11px] font-bold flex items-center justify-center border-2 tabular-nums pointer-events-none"
                  style={{ borderColor: 'var(--dc-bg-rail)' }}
                >
                  {folderMentions}
                </span>
              )}
            </div>

            <div className="dc-accordion w-[72px] -mx-[10px]" data-collapsed={folder.collapsed ? 'true' : 'false'}>
              <div className="flex flex-col items-center gap-1 pt-1">
                {folderServers.map((fs) => (
                  <ServerButton
                    key={fs.id}
                    server={fs}
                    active={state.activeNav === 'server' && state.activeServerId === fs.id}
                    showUnread={showUnread}
                    muted={state.mutedServerIds.includes(fs.id)}
                    onSelect={() => selectServer(fs.id)}
                    data-hold-menu="" onContextMenu={(e) => {
                      e.preventDefault();
                      dispatch({
                        type: 'SET_CONTEXT_MENU',
                        menu: { x: e.clientX, y: e.clientY, kind: 'server', targetId: fs.id },
                      });
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        );
      })}

      {/* Remaining standalone servers */}
      {standaloneServers.slice(2).map((server) => (
        <ServerButton
          key={server.id}
          server={server}
          active={state.activeNav === 'server' && state.activeServerId === server.id}
          showUnread={showUnread}
          muted={state.mutedServerIds.includes(server.id)}
          onSelect={() => selectServer(server.id)}
          data-hold-menu="" onContextMenu={(e) => {
            e.preventDefault();
            dispatch({
              type: 'SET_CONTEXT_MENU',
              menu: { x: e.clientX, y: e.clientY, kind: 'server', targetId: server.id },
            });
          }}
        />
      ))}

      {/* Add Server */}
      <div
        className="dc-server-item relative w-[72px] flex items-center justify-center py-0.5"
        onMouseEnter={() => setAddHovered(true)}
        onMouseLeave={() => setAddHovered(false)}
      >
        <Tooltip label="サーバーを追加" side="right">
          <button
            type="button"
            onClick={() => dispatch({ type: 'SET_MODAL', modal: { type: 'create_server' } })}
            aria-label="サーバーを追加"
            className="dc-server-icon w-11 h-11 flex items-center justify-center cursor-pointer transition-colors"
            style={{
              backgroundColor: addHovered ? 'var(--covo-rail-hover)' : 'var(--dc-bg-sidebar)',
              color: addHovered ? '#FFFFFF' : 'var(--dc-text-secondary)',
            }}
          >
            <Plus className="w-5 h-5" />
          </button>
        </Tooltip>
      </div>

      {/* Discover */}
      <div
        className="dc-server-item relative w-[72px] flex items-center justify-center py-0.5"
        data-active={state.activeNav === 'discover' ? 'true' : 'false'}
        onMouseEnter={() => setDiscoverHovered(true)}
        onMouseLeave={() => setDiscoverHovered(false)}
      >
        <ServerPill active={state.activeNav === 'discover'} hovered={discoverHovered} />
        <Tooltip label="発見" side="right">
          <button
            type="button"
            onClick={() => { dispatch({ type: 'SELECT_DISCOVER' }); onDiscover?.(); }}
            aria-label="公開サーバーを発見"
            className="dc-server-icon w-11 h-11 flex items-center justify-center cursor-pointer transition-colors"
            style={{
              backgroundColor:
                state.activeNav === 'discover' || discoverHovered
                  ? 'var(--covo-rail-hover)'
                  : 'var(--dc-bg-sidebar)',
              color:
                state.activeNav === 'discover' || discoverHovered ? '#FFFFFF' : 'var(--dc-text-secondary)',
            }}
          >
            <Compass className="w-5 h-5" />
          </button>
        </Tooltip>
      </div>
    </nav>
  );
};
