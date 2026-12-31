import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Plus, Compass, FolderOpen, Check, X } from 'lucide-react';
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
      className="dc-pill absolute left-0 w-1 rounded-r-full bg-[var(--dc-pill,var(--dc-text-primary))] pointer-events-none"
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
      data-rail-server={server.id}
      data-rail-group={server.folderId??''}
      data-active={active ? 'true' : 'false'}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <ServerPill active={active} unread={unread || mentionCount > 0} hovered={hovered} />
      <Tooltip label={server.name} side="right">
        <button
          type="button"
          onClick={event=>{
            if(event.ctrlKey && !window.dispatchEvent(new CustomEvent('covo-background-tab',{cancelable:true,detail:{key:'s:'+server.id}})))return;
            onSelect();
          }}
          onContextMenu={onContextMenu}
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
              draggable={false}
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
    </div>
  );
};

export const ServerRail: React.FC<ServerRailProps> = ({ state, dispatch, onSelectServer, onHome, onDiscover }) => {
  const [homeHovered, setHomeHovered] = useState(false);
  const [addHovered, setAddHovered] = useState(false);
  const [discoverHovered, setDiscoverHovered] = useState(false);
  const sorting=Boolean(state.serverOrderEdit);
  const saving=state.serverOrderEdit==='saving';
  const list=useRef<HTMLDivElement>(null);
  const positions=useRef<Map<string,number>>(null);
  const gesture=useRef<{row:HTMLElement;id:number;start:number;initialScroll:number;target?:HTMLElement;active:boolean;touchAt?:number;panning?:boolean}|null>(null);
  const suppressClick=useRef(false);
  const autoScroll=useRef(0);
  useEffect(()=>()=>cancelAnimationFrame(autoScroll.current),[]);

  function pointerDown(event:React.PointerEvent<HTMLElement>){
    suppressClick.current=false;
    if(saving||!event.isPrimary||event.button!==0)return;
    const row=(event.target as Element).closest<HTMLElement>('[data-rail-server]');
    if(row&&list.current)gesture.current={row,id:event.pointerId,start:event.clientY,initialScroll:list.current.scrollTop,active:false,touchAt:event.pointerType==='touch'?performance.now():undefined};
  }
  function pointerMove(event:React.PointerEvent<HTMLElement>){
    const drag=gesture.current;
    if(!drag||drag.id!==event.pointerId)return;
    const rail=list.current;
    if(!rail)return;
    const delta=event.clientY-drag.start;
    if(drag.panning){rail.scrollTop=drag.initialScroll-delta/(rail.currentCSSZoom||1);return}
    if(!drag.active){
      if(Math.abs(delta)<6)return;
      suppressClick.current=true;
      event.currentTarget.setPointerCapture(event.pointerId);
      if(drag.touchAt!==undefined&&performance.now()-drag.touchAt<230&&rail.scrollHeight>rail.clientHeight){
        drag.panning=true;
        rail.scrollTop=drag.initialScroll-delta/(rail.currentCSSZoom||1);
        return;
      }
      drag.active=true;
      drag.row.dataset.railDragging='';
    }
    cancelAnimationFrame(autoScroll.current);
    const y=event.clientY;
    const bounds=rail.getBoundingClientRect();
    const speed=y<bounds.top+30?-8:y>bounds.bottom-30?8:0;
    updateDrag(rail,drag,y);
    if(speed){
      const scroll=()=>{
        if(gesture.current!==drag)return;
        const before=rail.scrollTop;
        rail.scrollTop+=speed;
        if(rail.scrollTop===before)return;
        updateDrag(rail,drag,y);
        autoScroll.current=requestAnimationFrame(scroll);
      };
      autoScroll.current=requestAnimationFrame(scroll);
    }
  }
  function updateDrag(rail:HTMLDivElement,drag:NonNullable<typeof gesture.current>,y:number){
    const zoom=rail.currentCSSZoom||1;
    const delta=(y-drag.start)/zoom+rail.scrollTop-drag.initialScroll;
    const siblings=Array.from(rail.querySelectorAll<HTMLElement>('[data-rail-server]'))
      .filter(row=>row!==drag.row&&row.dataset.railGroup===drag.row.dataset.railGroup);
    const previous=drag.target;
    drag.target=(delta<0?siblings:siblings.reverse()).find(row=>{
      const rect=row.getBoundingClientRect();
      const midpoint=(rect.top+rect.bottom)/2;
      const initial=drag.start+(drag.initialScroll-rail.scrollTop)*zoom;
      return delta<0?midpoint<initial&&y<=midpoint:midpoint>initial&&y>=midpoint;
    });
    if(previous!==drag.target)previous?.removeAttribute('data-rail-drop');
    if(drag.target)drag.target.dataset.railDrop=delta<0?'before':'after';
    drag.row.style.translate='0 '+delta+'px';
  }
  function finish(event:React.PointerEvent<HTMLElement>,save:boolean){
    const drag=gesture.current;
    if(!drag||drag.id!==event.pointerId)return;
    gesture.current=null;
    cancelAnimationFrame(autoScroll.current);
    const target=drag.target;
    const destination=target?.dataset.railDrop;
    target?.removeAttribute('data-rail-drop');
    if(!drag.active)return;
    const before=drag.row.getBoundingClientRect().top;
    drag.row.removeAttribute('data-rail-dragging');
    drag.row.style.removeProperty('translate');
    const id=drag.row.dataset.railServer!;
    if(save&&target){
      const order=state.servers.map(server=>server.id).filter(server=>server!==id);
      const index=order.indexOf(target.dataset.railServer!);
      if(index>=0){order.splice(index+(destination==='after'?1:0),0,id);dispatch({type:'REORDER_SERVERS',order});}
    }
    if(!state.appSettings.reduceMotion&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
      const rail=event.currentTarget;
      requestAnimationFrame(()=>{
        const row=Array.from(rail.querySelectorAll<HTMLElement>('[data-rail-server]')).find(item=>item.dataset.railServer===id);
        if(!row||row.dataset.railDragging!==undefined)return;
        const distance=(before-row.getBoundingClientRect().top)/(rail.currentCSSZoom||1);
        row.animate([distance,-Math.sign(distance)*5,Math.sign(distance)*2,0].map(y=>({translate:'0 '+y+'px'})),
          {duration:330,easing:'cubic-bezier(.2,.75,.4,1)'});
      });
    }
  }

  useLayoutEffect(()=>{
    const old=positions.current;
    positions.current=null;
    if(!old||state.appSettings.reduceMotion||matchMedia('(prefers-reduced-motion:reduce)').matches)return;
    for(const row of list.current?.querySelectorAll<HTMLElement>('[data-rail-server]')??[]){
      const from=old.get(row.dataset.railServer!);
      if(from===undefined)continue;
      const distance=(from-row.getBoundingClientRect().top)/(row.currentCSSZoom||1);
      if(distance)row.animate([{translate:`0 ${distance}px`},{translate:'0 0'}],
        {duration:290,easing:'cubic-bezier(.2,.75,.32,1)'});
    }
  },[state.servers,state.appSettings.reduceMotion]);

  const showUnread = state.appSettings.unreadBadge;
  const totalDmUnread = state.dmThreads.reduce((sum, t) => sum + t.unreadCount, 0);
  const selectServer = onSelectServer ?? ((serverId: string) => dispatch({ type: 'SELECT_SERVER', serverId }));
  const standaloneServers = state.servers.filter((s) => !s.folderId);

  return (
    <nav
      aria-label="サーバー一覧"
      data-server-rail=""
      data-rail-sorting={sorting||undefined}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={event=>finish(event,true)}
      onPointerCancel={event=>finish(event,false)}
      onLostPointerCapture={event=>finish(event,false)}
      onClickCapture={event=>{
        const control=(event.target as Element).closest('[data-server-order-controls]');
        if(!control&&(suppressClick.current||sorting)){
          suppressClick.current=false;
          event.preventDefault();event.stopPropagation();
        }
      }}
      onContextMenuCapture={event=>{if(sorting||gesture.current?.active){event.preventDefault();event.stopPropagation()}}}
      onKeyDown={event=>{
        if(saving||!event.altKey||!['ArrowUp','ArrowDown'].includes(event.key))return;
        const row=(event.target as Element).closest<HTMLElement>('[data-rail-server]');
        if(!row)return;
        const group=state.servers.filter(server=>(server.folderId??'')===row.dataset.railGroup);
        const id=row.dataset.railServer!;
        const target=group[group.findIndex(server=>server.id===id)+(event.key==='ArrowUp'?-1:1)];
        if(!target)return;
        event.preventDefault();
        const order=state.servers.map(server=>server.id).filter(server=>server!==id);
        order.splice(order.indexOf(target.id)+(event.key==='ArrowDown'?1:0),0,id);
        dispatch({type:'REORDER_SERVERS',order});
      }}
      className="dc-theme-surface w-[72px] shrink-0 flex flex-col min-h-0 covo-rail-shell"
      style={{ backgroundColor: 'var(--dc-bg-rail)' }}
    >
      <div ref={list} className="covo-rail-list dc-rail-scroll">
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
            disabled={sorting}
            onClick={onHome ?? (() => dispatch({ type: 'SELECT_HOME' }))}
            aria-label="ダイレクトメッセージ"
            aria-current={state.activeNav === 'dm' ? 'page' : undefined}
            className="dc-server-icon covo-dm-entry"
          >
            <img src="/covo-splash-mark.png" width={25} height={25} alt="" draggable={false} />
          </button>
        </Tooltip>

        {showUnread && totalDmUnread > 0 && (
          <span className="covo-dm-unread covo-rail-dm-unread" role="img" aria-label="未読メッセージ" />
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
                <ServerPill active={hasActive} unread={folderUnread || (showUnread && folderMentions > 0)} />
              )}
              <Tooltip label={folder.name} side="right">
                <button
                  type="button"
                  disabled={sorting}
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
            disabled={sorting}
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
            disabled={sorting}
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
      </div>
      {sorting&&<div className="covo-rail-order-controls" data-server-order-controls="" aria-busy={saving}>
        <button type="button" className="dc-server-icon covo-rail-order-save" disabled={saving} aria-label={saving?'保存中':'並び順を保存'} title="並び順を保存"
          onClick={()=>dispatch({type:'SAVE_SERVER_ORDER'})}>
          <Check size={20} aria-hidden="true"/>
        </button>
        {state.serverOrderEdit==='failed'&&<span role="status">保存失敗</span>}
        <button type="button" className="dc-server-icon covo-rail-order-cancel" disabled={saving} aria-label="並べ替えを取り消す"
          title="並べ替えを取り消す" onClick={()=>{
            positions.current=new Map(Array.from(list.current?.querySelectorAll<HTMLElement>('[data-rail-server]')??[],row=>[row.dataset.railServer!,row.getBoundingClientRect().top]));
            dispatch({type:'DISCARD_SERVER_ORDER'});
          }}><X size={20} aria-hidden="true"/></button>
      </div>}
    </nav>
  );
};
