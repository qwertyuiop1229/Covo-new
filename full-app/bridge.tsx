import {previewTab,subscribeNavigation,pendingNavigation,inDesktop,clearDesktopSession} from '../src/utils/desktopSession';
import {checkRemoval} from './windows-removal';
import {LoadingRows} from '../src/components/LoadingSkeleton';
import {ChatLoading} from '../admission/ChatLoading';
import {ServerSettingsModal} from '../src/components/ServerSettingsModal';
import {MemberList} from '../src/components/MemberList';
import './chat-lock';
import {useUnread,withUnread} from './unread';
import * as mentions from './mentions';
import {extractInviteCode} from '../src/utils/covoModel';
import {ForumView} from './forum';
import {ChatDraftRoomsProvider} from '../src/components/ChatDraftRooms';
import {nextAction} from './actions';
import {PairPage,PairPrompt} from './pairing';
import {PushOffer} from './push-offer';
import {useEffect,useState} from 'react';
import type {CSSProperties} from 'react';
import type {User} from '../src/types/covo';
import {DmProfile,FullProfile,ProfileMenu} from './profile';
import {useRightPaneWidth} from './right-pane-width';

import {createContext,useContext,useReducer,useRef,useCallback,useLayoutEffect,useMemo,useSyncExternalStore} from 'react';
import App from '../src/App';
import {covoReducer,type CovoAction} from '../src/state/covoReducer';
import {mountDirectory,type WorkspaceProps as Props} from '../admission/workspace';
import {rememberProfile} from '../admission/account-slots';
import {load,useDisplay} from '../admission/display';
import {hydrate} from './directory';
export const Session=createContext<Props|null>(null);
export function directory(...args:[HTMLElement,string,Props['perform'],HTMLElement,Props['presence']?]){
 const [box,uid,perform,hint,presence]=args;
 const url=new URL(location.href);
 if(!inDesktop()&&url.searchParams.get('pairWindows')==='1'){
  const channel=url.searchParams.get('pairChannel');
  if(channel==='stable'||channel==='beta')sessionStorage.setItem('covo.pair.channel',channel);
  return mountDirectory(box,uid,perform,hint,presence,()=> <PairPage uid={uid} theme={load(uid).theme}/>);
 }
 return mountDirectory(box,uid,perform,hint,presence,p=><Session.Provider value={p}><ChatDraftRoomsProvider key={p.uid} uid={p.uid}><App key={p.uid} preview serverDirectory={p.serverDirectory} pushOffer={<><PushOffer key={p.uid} uid={p.uid}/><PairPrompt key={'pair'+p.uid} uid={p.uid}/></>} FullProfile={FullProfile} ProfileMenu={ProfileMenu}/></ChatDraftRoomsProvider></Session.Provider>);
}
export function ChatArea({onOpenMobileMenu,state,dispatch,onSelectProfilePopout}:{onOpenMobileMenu?:()=>void,state:Parameters<typeof MemberList>[0]['state'],dispatch:(a:CovoAction)=>void,onSelectProfilePopout:(uid:string,rect:DOMRect)=>void}){
 const [compactList,setList]=useState(false);
 const [wide,setWide]=useState(()=>matchMedia('(min-width:1024px)').matches);
 const [openedMemberServer,setOpenedMemberServer]=useState<string|null>(null);
 const memberTrack=useRef<HTMLDivElement>(null);
 const memberSearch=useRef<HTMLDivElement>(null);
 const memberToggle=useRef<HTMLElement|null>(null);
 const {width:memberWidth,separator:memberResize}=useRightPaneWidth('covo-member-width',240,184,380);
 const settings=state.activeModal?.type==='server_settings'?state.activeModal:undefined;
 const target=state.servers.find(server=>server.id===settings?.serverId);

 useLayoutEffect(()=>{setList(false)},[state.activeChannelId,state.activeServerId]);
 useLayoutEffect(()=>{
  const media=matchMedia('(min-width:1024px)');
  const update=()=>{setWide(media.matches);setList(false)};
  media.addEventListener('change',update);
  return ()=>media.removeEventListener('change',update);
 },[]);
 const p=useContext(Session);
 const nav=useSyncExternalStore(subscribeNavigation,pendingNavigation,()=>undefined);
 const pending=nav?.uid===state.currentUserId?nav?.key:undefined;
 const dmTarget=pending?.startsWith('dm:')?pending.slice(3):pending?.startsWith('c:')?undefined:state.activeNav==='dm'&&state.dmSubView!=='friends'?p?.room:undefined;
 const serverThread=pending?.startsWith('c:')?pending.slice(2):pending?.startsWith('dm:')?undefined:state.activeNav==='server'?p?.data.guilds.find(g=>g.room===p.room)?.selected:undefined;
 // Only reuse the visible roster while the same authorized timeline is being restored.
 const rosters=useRef(new Map<string,typeof state.users>());
 useLayoutEffect(()=>{
  if(pending||!serverThread||!state.activeServerId||p?.room!==state.activeServerId)return;
  const server=state.servers.find(s=>s.id===state.activeServerId);
  if(!server?.memberIds.length)return;
  const key=JSON.stringify([state.currentUserId,server.id]);
  const map=rosters.current;
  map.delete(key);
  map.set(key,Object.fromEntries(server.memberIds.filter(id=>state.users[id]).map(id=>[id,state.users[id]])));
  if(map.size>9)map.delete(map.keys().next().value!);
 },[state.users,state.servers,state.activeServerId,state.currentUserId,pending,serverThread,p?.room]);
 const recent=pending&&nav?.preview&&nav.server?rosters.current.get(JSON.stringify([state.currentUserId,nav.server])):undefined;
 const memberDrawer=!!onOpenMobileMenu||!wide;
 const membersShown=memberDrawer?compactList:state.showMemberList;
 useLayoutEffect(()=>{
  if(membersShown&&serverThread){setOpenedMemberServer(state.activeServerId);return}
  if(!openedMemberServer)return;
  const closing=serverThread&&state.activeServerId===openedMemberServer
   ?memberTrack.current?.getAnimations().filter(animation=>
    animation instanceof CSSTransition&&animation.transitionProperty==='visibility')??[]:[];
  if(!closing.length){setOpenedMemberServer(null);return}
  let current=true;
  void Promise.allSettled(closing.map(animation=>animation.finished)).then(()=>{
   if(current)setOpenedMemberServer(null);
  });
  return ()=>{current=false};
 },[membersShown,serverThread,state.activeServerId,openedMemberServer]);
 const closeMembers=()=>{
  setList(false);
  memberToggle.current?.focus({preventScroll:true});
 };
 useLayoutEffect(()=>{
  if(!serverThread)return;
  const publish=()=>window.dispatchEvent(new CustomEvent('covo-dm-profile-state',{detail:{room:serverThread,shown:membersShown,dock:membersShown&&!memberDrawer?memberSearch.current:null}}));
  const query=(event:Event)=>{if((event as CustomEvent<string>).detail===serverThread)publish()};
  window.addEventListener('covo-dm-profile-query',query);
  publish();
  return ()=>window.removeEventListener('covo-dm-profile-query',query);
 },[serverThread,membersShown,memberDrawer]);
 useLayoutEffect(()=>{
  if(!p)return;
  const node=p.container;
  const back=(e:Event)=>{
   e.preventDefault();
   if(onOpenMobileMenu)onOpenMobileMenu();
   else p.perform({type:'SELECT_HOME',subView:'friends'});
  };
  const toggle=(event:Event)=>{
   const trigger=event.composedPath()[0];
   memberToggle.current=trigger instanceof HTMLElement?trigger:null;
   if(memberDrawer)setList(x=>!x);else dispatch({type:'TOGGLE_MEMBER_LIST'});
  };
  const profile=(event:Event)=>{
   const {uid,rect}=(event as CustomEvent<{uid:string;rect:DOMRect}>).detail;
   if(state.users[uid])onSelectProfilePopout(uid,rect);
  };
  node.addEventListener('covo-thread-profile',profile);
  node.addEventListener('covo-members',toggle);
  node.addEventListener('covo-back',back);
  return ()=>{node.removeEventListener('covo-thread-profile',profile);node.removeEventListener('covo-members',toggle);node.removeEventListener('covo-back',back)};
 },[p,onOpenMobileMenu,dispatch,onSelectProfilePopout,state.users,memberDrawer]);
 const loading=useSyncExternalStore(useCallback((notify:()=>void)=>{
  if(!p?.room)return ()=>{};
  const o=new MutationObserver(notify);
  o.observe(p.container,{subtree:true,attributes:true,childList:true,attributeFilter:['data-next-loading','data-timeline-pending']});
  return ()=>o.disconnect();
 },[p?.room,p?.container]),()=>!!p?.container.querySelector('[data-next-loading],[data-timeline-pending]'));
 if(p&&target&&settings&&p.room===target.id){
  const onReturn=()=>{
   dispatch({type:'SET_MODAL',modal:null});
   if(!p.data.guilds.some(g=>g.room===target.id&&g.selected))dispatch({type:'SELECT_CHANNEL',serverId:target.id,channelId:target.id});
  };
  return <ServerSettingsModal key={target.id+":"+settings.tab+":"+!!settings.confirmDelete} embedded confirmDelete={settings.confirmDelete} state={state} server={target} initialTab={settings.tab} dispatch={dispatch} onReturn={onReturn}/>;
 }
 const activeServer=state.servers.find(server=>server.id===state.activeServerId);
 const activeChannel=activeServer?.channels.find(channel=>channel.id===state.activeChannelId);
 if(p?.room&&activeServer&&activeChannel?.type==='forum')return <ForumView key={activeChannel.id} server={activeServer} channel={activeChannel} canPost={(activeServer.memberTimeouts?.[p.uid]??0)<=Date.now()&&p.data.guilds.find(g=>g.room===activeServer.id)?.channels?.find(c=>c.id===activeChannel.id)?.role!=='reader'} onBack={onOpenMobileMenu} dispatch={dispatch}
  create={(name,done)=>p.perform({type:'TEAM_CHANGE',serverId:activeServer.id,rev:p.data.guilds.find(g=>g.room===activeServer.id)?.rev,change:{cmd:'channelAdd',parent:activeChannel.id,title:name,gate:p.data.guilds.find(g=>g.room===activeServer.id)?.channels?.find(c=>c.id===activeChannel.id)?.gate??null,forumTopic:true},done} as unknown as CovoAction)}/>;
 if(p?.room&&activeChannel?.type==='voice')return <main className="flex-1 min-w-0 overflow-y-auto p-5"><button type="button" className="covo-secondary" onClick={onOpenMobileMenu??(()=>dispatch({type:'SELECT_CHANNEL',serverId:state.activeServerId,channelId:state.activeServerId}))}>一覧に戻る</button><h1 className="mt-4 text-lg font-bold">{activeChannel.name}</h1><p className="mt-2 text-[var(--dc-text-secondary)]">ボイスチャンネルの設定を保存できます。音声接続は準備中です。</p></main>;
 const dmProfile=dmTarget?state.dmThreads.find(thread=>thread.id===dmTarget):undefined;
 const peer=dmProfile&&state.users[dmProfile.userId];
 return p?.room||dmTarget||serverThread?<>{loading?<ChatLoading bubbles={state.appSettings.bubbleMessageMode} compact={state.appSettings.compactMessageMode}/>:<slot name="thread"/>}
 {dmProfile&&peer&&p&&<DmProfile key={dmProfile.id} user={peer} state={state} dispatch={dispatch} container={p.container} room={dmProfile.id}/> }
 {serverThread&&<>
  {memberDrawer&&membersShown&&<button type="button" aria-label="メンバー一覧を閉じる" className="covo-member-drawer-scrim" onClick={closeMembers}/>}
  <div ref={memberTrack} className="covo-server-members-track" data-open={membersShown||undefined} data-drawer={memberDrawer||undefined}
   data-resizing={memberResize['data-dragging']} aria-hidden={!membersShown} inert={!membersShown}
   style={memberDrawer?undefined:{'--covo-member-width':memberWidth+'px'} as CSSProperties}
   onKeyDown={event=>{if(memberDrawer&&event.key==='Escape'){event.stopPropagation();closeMembers()}}}>
   <div className="covo-server-members-pane">
    {!memberDrawer&&<>
     <div ref={memberSearch} className="covo-dm-search-dock covo-channel-head"/>
     <div {...memberResize} aria-label="メンバー一覧の幅" className="covo-right-pane-resizer"/>
    </>}
    {(membersShown||openedMemberServer===state.activeServerId)&&(loading&&!state.servers.find(s=>s.id===(nav?.server??state.activeServerId))?.memberIds?.length?
     <aside className="covo-member-list border-l px-2 py-4"><LoadingRows label="メンバーを読み込んでいます" count={4}/></aside>:
     <MemberList state={pending&&nav?.server?{...state,users:recent?{...state.users,...recent}:state.users,activeNav:'server',activeServerId:nav.server,activeChannelId:serverThread}:state} onSelectUser={onSelectProfilePopout}
      onContextMenuUser={(targetId,x,y)=>dispatch({type:'SET_CONTEXT_MENU',menu:{x,y,kind:'user',targetId}})}/>)}
   </div>
  </div>
 </>}</>:null;
}
const remote=new Set(['BLOCK_USER','ADD_SERVER','ADD_FRIEND_REQUEST','ACCEPT_FRIEND','REMOVE_FRIEND_RELATION','OPEN_DM_WITH_USER','SELECT_SERVER','SELECT_CHANNEL']);
const display=new Set(['SET_THEME','SET_DENSITY','SET_FONT_SIZE','UPDATE_APP_SETTINGS']);
const local=new Set(['TOGGLE_MEMBER_LIST','TOGGLE_MUTE','TOGGLE_DEAFEN','TOGGLE_SCREENSHARE','TOGGLE_CAMERA','DISCONNECT_VOICE','SET_VOICE_VIEW_OPEN','SET_MODAL','SET_CONTEXT_MENU','SET_FRIENDS_TAB','TOGGLE_CATEGORY','SET_SIDEBAR_WIDTH','SHOW_TOAST','CLEAR_HIGHLIGHT_MESSAGE']);
function subscribeMute(fn:()=>void){
 window.addEventListener('storage',fn);
 window.addEventListener('next-mute',fn);
 return ()=>{window.removeEventListener('storage',fn);window.removeEventListener('next-mute',fn)};
}
function parseMutes(value:string|null){
 const ids=(v:unknown)=>Array.isArray(v)?v.filter(id=>typeof id==='string') as string[]:[];
 try{
  const m=JSON.parse(value||'{}');
  return {mutedChannelIds:ids(m.mutedChannelIds),mutedServerIds:ids(m.mutedServerIds)};
 }catch{return {mutedChannelIds:[],mutedServerIds:[]}}
}
export function useCovoSession(){
 const p=useContext(Session)!;
 const {uid,data,room,container,perform}=p;
 useLayoutEffect(()=>()=>{if(!inDesktop())clearDesktopSession()},[uid]);
 useEffect(()=>{void checkRemoval(uid)},[uid]);
 const [discover,explore]=useState(false);
 const [online,present]=useState(()=>new Map(p.presence().online));
 const [lastSeen,setLastSeen]=useState(()=>new Map(p.presence().lastSeen));
 const [localPresence,setLocalPresence]=useState<'online'|'idle'|'offline'>(()=>!document.hidden&&document.hasFocus()?'online':'offline');
 const [saved,save]=useState<{version:number,value:Partial<User>}>();
 const directoryProfiles=(data as typeof data & {profiles?:Record<string,{version:number,value:Partial<User>}>}).profiles;
 const profiles=directoryProfiles??{};
 const own=(saved?.version??0)>(profiles[uid]?.version??0)?saved:profiles[uid];
 useLayoutEffect(()=>{
  const signal=(e:Event)=>{
   const x=(e as CustomEvent).detail;
   if(x.account!==uid||!x.presence)return;
   if(x.lastSeen!==undefined)setLastSeen(new Map(p.presence().lastSeen));
   present(prev=>{
    if(!x.uid)return new Map<string,'online'|'idle'>(x.presence.map((id:string)=>[id,x.away?.includes(id)?'idle':'online']));
    const next=new Map(prev);if(x.connected)next.set(x.uid,x.status==='idle'?'idle':'online');else next.delete(x.uid);return next;
   });
  };
  const local=(e:Event)=>{const value=(e as CustomEvent).detail;if(value?.uid===uid)setLocalPresence(value.status)};
  window.addEventListener('next-signal',signal);
  window.addEventListener('next-local-presence',local);
  present(new Map(p.presence().online));
  setLastSeen(new Map(p.presence().lastSeen));
  return ()=>{window.removeEventListener('next-signal',signal);window.removeEventListener('next-local-presence',local)};
 },[uid]);
 const muteKey='next-mute/'+uid;
 const snapshot=useSyncExternalStore(subscribeMute,()=>{try{return localStorage.getItem(muteKey)}catch{return null}});
 const index=useMemo(()=>hydrate(uid,data),[uid,data]);
 const [pendingOrder,setPendingOrder]=useState<string[]>();
 const savingOrder=useRef(false);
 const [orderSaving,setOrderSaving]=useState(false);
 const [orderFailed,setOrderFailed]=useState(false);
 const sortedServers=(order:string[]=[]):typeof index.servers=>{
  const rank=new Map(order.map((id,i)=>[id,i]));
  return [...index.servers].sort((a,b)=>(rank.get(a.id)??rank.size)-(rank.get(b.id)??rank.size));
 };
 const savedServers=sortedServers(data.serverOrder);
 const servers=pendingOrder?sortedServers(pendingOrder):savedServers;
 const orderChanged=servers.some((server,i)=>server.id!==savedServers[i].id);
 const serverOrderEdit=orderSaving?'saving' as const:orderChanged?(orderFailed?'failed' as const:'draft' as const):undefined;
 useLayoutEffect(()=>{if(pendingOrder&&!orderChanged&&!orderSaving)setPendingOrder(undefined)},[pendingOrder,orderChanged,orderSaving]);
 const [ui,raw]=useReducer(covoReducer,index,s=>{
  const prefs=load(uid);
  let folders: (typeof s.folders[number]&{servers:string[]})[]=[];
  try{
   const records=JSON.parse(localStorage.getItem('next-folders/'+uid)??'[]');
   if(Array.isArray(records))folders=records.filter(f=>f&&typeof f.id==='string'&&typeof f.name==='string'&&/^#[0-9a-f]{6}$/i.test(f.color)&&Array.isArray(f.servers));
  }catch{}
  return {...s,folders,theme:prefs.theme,density:prefs.density,fontSize:prefs.fontSize,appSettings:{...s.appSettings,...prefs.appSettings}};
 });
 const handle=index.users[uid]?.username;
 useLayoutEffect(()=>{if(handle)rememberProfile(uid,handle,own?.value)},[uid,handle,own?.version,own?.value]);
 const displayPrefs=useDisplay(uid);
 const [folded,toggle]=useReducer((ids:Set<string>,id:string)=>{
  const next=new Set(ids);
  if(!next.delete(id))next.add(id);
  return next;
 },new Set<string>());
 const [closed,hide]=useReducer((ids:Set<string>,a:{id:string;closed:boolean})=>{
  const next=new Set(ids);
  if(a.closed)next.add(a.id);else next.delete(a.id);
  return next;
 },new Set<string>());
 useLayoutEffect(()=>{for(const id of closed)if(!data.hiddenItems?.some(x=>x.room===id&&!x.id))hide({id,closed:false})},[data.hiddenItems]);
 const [folders,setFolders]=useState(ui.folders as NonNullable<typeof data.groups>);
 useLayoutEffect(()=>{
  if(data.groups){
   setFolders(data.groups);
   try{localStorage.setItem('next-folders/'+uid,JSON.stringify(data.groups))}catch{}
  }
 },[data.folds,data.groups]);
 const guild=index.servers.find(g=>g.id===room);
 const nicknames=useMemo(()=>{
  const map:Record<string,Record<string,string>>={[uid]:{...(data as {aliases?:Record<string,string>}).aliases}};
  for(const g of data.guilds)for(const p of g.people??[])if(p.nickname!==undefined)(map[p.uid]??={})[g.room]=p.nickname??'';
  return map;
 },[data,uid]);
 const serverProfiles=data.guilds.find(g=>g.room===room)?.profiles;
 const users=Object.fromEntries(Object.entries(index.users).map(([id,user])=>{
  const serverProfile=serverProfiles?.[id];
  const value=id===uid?own?.value:(serverProfile&&(serverProfile.version>(profiles[id]?.version??0))?serverProfile:profiles[id])?.value;
  const presence=id===uid?localPresence:online.get(id)??'offline';
  const status=presence;
  return [id,{...user,...value,profileBannerPending:!directoryProfiles&&!value,serverNicknames:nicknames[id],status,lastOnlineAt:lastSeen.get(id)}];
 }));
 const inbox=useSyncExternalStore(mentions.subscribe,mentions.current);
 useLayoutEffect(()=>{
  const url=new URL(location.href);
  const code=extractInviteCode(url.searchParams.get('invite')??'');
  if(!code)return;
  url.searchParams.delete('invite');
  history.replaceState(history.state,'',url);
  raw({type:'SET_MODAL',modal:{type:'invite_preview',code}});
 },[uid,raw]);
 const active=data.guilds.find(g=>g.room===room)?.selected??room;
 const summary=useUnread(uid,data.name,active);
 const dmUnread=new Map(summary.dms.map(item=>[item.room,item]));
 const messages={...summary.messages};
 if(inbox?.uid===uid&&inbox.room===active&&!messages[inbox.room])messages[inbox.room]=inbox.messages;
 const hiddenItems=data.hiddenItems??[];
 const serverInvites=data.guilds.flatMap(g=>g.ticket?[{ticket:g.ticket,room:g.room,title:g.title,
  sender:(g.senderId&&index.users[g.senderId]?.displayName)||g.sender||'フレンド',icon:g.icon,accent:g.accent}]:[]);
 const state={...ui,serverInvites,...displayPrefs,serverOrderEdit,folders:folders.filter(f=>index.servers.some(g=>f.servers.includes(g.id))),messages,dismissedMentionIds:[...ui.dismissedMentionIds,...hiddenItems.map(h=>h.id).filter(Boolean)],...parseMutes(snapshot),users,friends:index.friends,dmThreads:index.dmThreads.filter(t=>(!closed.has(t.id)&&!hiddenItems.some(h=>!h.id&&h.room===t.id))||room===t.id||dmUnread.has(t.id)).map(t=>{
   const unread=dmUnread.get(t.id);
   return {...t,unreadCount:t.id===active&&!unread?.unreadSeq?0:unread?.unread??0};
  }),servers:servers.map(g=>withUnread({...g,folderId:folders.find(f=>(f as typeof f&{servers:string[]}).servers?.includes(g.id))?.id},summary,active)).map(g=>({...g,categories:g.categories.map(c=>({...c,collapsed:folded.has(g.id+'|'+c.id)}))})),
  activeNav:discover?'discover':guild?'server':'dm',activeServerId:guild?.id,activeChannelId:data.guilds.find(g=>g.room===room)?.selected??guild?.id,
  dmReadOnViewOnly:true,dmSubView:!guild&&room?{threadId:room}:'friends'} as typeof ui;
 useLayoutEffect(()=>{
  const host=container.parentElement!;
  host.dataset.theme=state.theme;
  host.dataset.density=state.density;
  host.dataset.reduceMotion=String(state.appSettings.reduceMotion);
  container.dataset.layout=state.appSettings.bubbleMessageMode?'bubbles':state.appSettings.compactMessageMode?'compact':'standard';
 },[container,state.appSettings,state.theme,state.density]);
 useLayoutEffect(()=>{
  if(room)explore(false);
  const modal=ui.activeModal;
  if((room&&modal?.type==='create_server')||(modal?.type==='server_settings'&&modal.serverId!==room)){
   raw({type:'SET_MODAL',modal:null});
  }
 },[room]);
 useLayoutEffect(()=>{
  const failed=(event:Event)=>{
   const notice=(event as CustomEvent<{uid:string,message:string}>).detail;
   if(notice?.uid===uid){event.preventDefault();raw({type:'SHOW_TOAST',message:notice.message})}
  };
  const events=['next-send-failed','next-system-notice'];
  for(const event of events)window.addEventListener(event,failed);
  return ()=>{for(const event of events)window.removeEventListener(event,failed)};
 },[uid,raw]);
 const dispatch=useCallback((a:CovoAction)=>{
  if(a.type==='REORDER_SERVERS'){
   if(!savingOrder.current){
    setOrderFailed(false);
    setPendingOrder(a.order.every((id,i)=>id===savedServers[i]?.id)?undefined:a.order);
   }
   return;
  }
  if(a.type==='DISCARD_SERVER_ORDER'){
   if(!savingOrder.current){setPendingOrder(undefined);setOrderFailed(false)}
   return;
  }
  if(a.type==='SAVE_SERVER_ORDER'){
   if(savingOrder.current||!orderChanged)return;
   savingOrder.current=true;
   setOrderFailed(false);
   setOrderSaving(true);
   void nextAction('serverOrder',{order:servers.map(server=>server.id)})
    .then(()=>{setPendingOrder(undefined)})
    .catch(()=>setOrderFailed(true))
    .finally(()=>{savingOrder.current=false;setOrderSaving(false)});
   return;
  }
  if(orderChanged||savingOrder.current){
   if(a.type==='MARK_SERVER_READ')a.done?.(false);
   return;
  }
  if(a.type==='INVITE_USER_TO_SERVER'){
   const guild=data.guilds.find(item=>item.room===a.serverId&&!item.ticket);
   if(!guild?.rev)return a.done(false);
   void nextAction('profileInvite',{room:guild.room,rev:guild.rev,peer:a.userId}).then(result=>a.done(!!result&&!result.error),()=>a.done(false));
   return;
  }
  if(a.type==='SELECT_DISCOVER'){explore(true);perform({type:'SELECT_HOME',subView:'friends'});return}
  if(a.type==='BLOCK_USER'||a.type==='REMOVE_FRIEND_RELATION')raw({type:'SET_CONTEXT_MENU',menu:null});
  if(remote.has(a.type)||a.type==='SELECT_HOME'||a.type==='RESTORE_CHAT')explore(false);
  if(a.type==='RESTORE_CHAT'){
   const t=a.location;
   if(t.kind==='dm')return perform({type:'SELECT_HOME',subView:{threadId:t.thread}});
   return perform({type:'SELECT_CHANNEL',serverId:t.server,channelId:t.channel});
  }
  if((a.type as string)==='ORDER_FOLDER'){
   const {id,to,step}=a as unknown as {id:string;to?:string;step:number};
   const order=folders.map(f=>f.id),from=order.indexOf(id),dest=to?order.indexOf(to):from+step;
   if(from<0||!Number.isInteger(dest)||dest<0||dest===from||dest>=order.length)return;
   order.splice(dest,0,...order.splice(from,1));
   void nextAction('moveFolder',{order}).catch(()=>raw({type:'SHOW_TOAST',message:'並べ替えに失敗しました。'}));return;
  }
  if((a.type as string)==='MOVE_FOLDER'){
   const {serverId:room,id,name}=a as unknown as {serverId:string,id:string|null,name?:string};
   const previous=folders.find(f=>f.servers.includes(room))?.id??null;
   raw({type:'SET_CONTEXT_MENU',menu:null});
   if(previous!==id)void nextAction('moveFolder',{room,id,previous,name}).catch(()=>raw({type:'SHOW_TOAST',message:'フォルダーを変更できませんでした。参加状況をご確認ください。'}));
   return;
  }
  if(a.type==='TOGGLE_FOLDER'){
   const next=folders.map(f=>f.id===a.folderId?{...f,collapsed:!f.collapsed}:f);
   const folder=next.find(f=>f.id===a.folderId);
   if(!folder)return;
   setFolders(next);
   void nextAction('folder',{id:folder.id,on:folder.collapsed}).catch(()=>raw({type:'SHOW_TOAST',message:'フォルダーの状態を同期できませんでした。'}));
   try{localStorage.setItem('next-folders/'+uid,JSON.stringify(next))}catch{}
   return;
  }
  if(a.type==='ADD_SERVER_EVENT'||a.type==='DELETE_SERVER_EVENT'||a.type==='TOGGLE_EVENT_RSVP'||a.type==='DELETE_SERVER'){
   const item=data.guilds.find(g=>g.room===a.serverId);
   if(!item?.rev)return;
   const change=a.type==='ADD_SERVER_EVENT'?{...a,cmd:'eventAdd',id:crypto.randomUUID()}:
    a.type==='DELETE_SERVER'?{cmd:'destroy',rev:item.rev}:
    a.type==='DELETE_SERVER_EVENT'?{cmd:'eventDrop',id:a.eventId}:
    {cmd:'answer',id:a.eventId,on:!item.events?.find(e=>e.id===a.eventId)?.rsvpIds.includes(uid)};
   const done=(ok:boolean)=>{
    if(!ok)return raw({type:'SHOW_TOAST',message:'変更できませんでした。権限と最新の状態をご確認ください。'});
    if(a.type==='DELETE_SERVER')raw({type:'SET_MODAL',modal:null});
    if(a.type==='ADD_SERVER_EVENT')raw({type:'SHOW_TOAST',message:'イベントを作成しました'});
   };
   return perform({type:'COMMUNITY',serverId:a.serverId,change,done} as unknown as CovoAction);
  }
  if(a.type==='UPDATE_MY_ACCOUNT')return;
  if(a.type==='SET_SERVER_NICKNAME'||a.type==='UPDATE_MY_PROFILE_FULL'&&a.payload.serverId){
   const room=a.type==='SET_SERVER_NICKNAME'?a.serverId:a.payload.serverId;
   const nickname=a.type==='SET_SERVER_NICKNAME'?a.nickname:a.payload.serverNickname;
   void nextAction('nickname',{room,nickname:nickname??''}).then(result=>{
    if(!result||result.error)throw Error('nickname');
    raw({type:'SET_SERVER_NICKNAME',serverId:room!,nickname:nickname??''});
    a.done?.(true);
   }).catch(()=>{a.done?.(false);raw({type:'SHOW_TOAST',message:'ニックネームを保存できませんでした。'})});
   return;
  }
  if(a.type==='UPDATE_MY_PROFILE_FULL'||a.type==='UPDATE_MY_PROFILE'||a.type==='SET_CUSTOM_STATUS'){
   const version=own?.version??0;
   const profile={...own?.value};
   if(a.type==='UPDATE_MY_PROFILE_FULL'){
    const {serverId,serverNickname,...rest}=a.payload;
    Object.assign(profile,rest,{defaultBannerColor:users[uid]?.defaultBannerColor});
   }else if(a.type==='UPDATE_MY_PROFILE')Object.assign(profile,{displayName:a.displayName,bio:a.bio});
   else if(a.type==='SET_CUSTOM_STATUS')profile.customStatus=a.text;
   void nextAction('profile',{version,profile}).then(r=>{
    if(!r?.profile||!Number.isSafeInteger(r.version))throw Error('profile');
    save({version:r.version,value:r.profile});
    if(a.type==='UPDATE_MY_PROFILE_FULL')a.done?.(true);
    raw({type:'SHOW_TOAST',message:'プロフィールの変更を保存しました'});
   }).catch(()=>{if(a.type==='UPDATE_MY_PROFILE_FULL')a.done?.(false);raw({type:'SHOW_TOAST',message:'保存できませんでした。最新のプロフィールと入力内容を確認してください。'})});
   return;
  }
  if(a.type==='MARK_SERVER_READ'||a.type==='MARK_CHANNEL_READ'){
   const done=a.type==='MARK_SERVER_READ'?a.done:undefined;
   void nextAction('readServer',a.type==='MARK_CHANNEL_READ'?{room:a.channelId,single:true}:{room:a.serverId}).then(result=>{
    if(!Array.isArray(result?.rows))throw Error('readServer');
    raw(a);window.dispatchEvent(new Event('next-invalid'));
   }).then(()=>done?.(true),()=>{
    done?.(false);
    raw({type:'SHOW_TOAST',message:'既読にできませんでした。'});
   });return;
  }
  const visibility=(room:string,on:boolean,id='')=>void nextAction('visibility',{room,on,id}).catch(()=>raw({type:'SHOW_TOAST',message:'非表示の設定を同期できませんでした。'}));
  if(a.type==='DISMISS_MENTION'){
   const target=Object.keys(messages).find(k=>messages[k].some(m=>m.id===a.messageId));
   if(target)visibility(target,true,a.messageId);
   return raw(a);
  }
  if(a.type==='CLOSE_DM_THREAD'){
   visibility(a.threadId,true);
   hide({id:a.threadId,closed:true});
   if(room===a.threadId)perform({type:'SELECT_HOME',subView:'friends'});
   return;
  }
  if(a.type==='OPEN_DM_WITH_USER'){
   const thread=index.dmThreads.find(t=>t.userId===a.userId);
   if(thread&&hiddenItems.some(h=>!h.id&&h.room===thread.id))visibility(thread.id,false);
   if(thread)hide({id:thread.id,closed:false});
  }
  if(a.type==='TOGGLE_CATEGORY')return toggle(a.serverId+'|'+a.categoryId);
  if(a.type==='SELECT_HOME'&&a.subView==='friends'&&!room)return raw({type:'SET_FRIENDS_TAB',tab:'all'});

  if(a.type==='SET_MODAL'&&a.modal?.type==='create_server'&&!data.guilds.some(g=>g.ticket))return raw(a);
  if(a.type==='UPSERT_SERVER_ROLE'||a.type==='DELETE_SERVER_ROLE'||a.type==='SET_MEMBER_ROLES'||a.type==='KICK_MEMBER'){
   const g=data.guilds.find(g=>g.room===a.serverId&&room===g.room);
   const done=(ok:boolean)=>{
    (a as {done?:(ok:boolean)=>void}).done?.(ok);
    raw({type:'SHOW_TOAST',message:ok?(a.type==='UPSERT_SERVER_ROLE'?'ロールを保存しました。':a.type==='DELETE_SERVER_ROLE'?'ロールを削除しました。':'メンバー設定を更新しました。'):'保存できません。権限、重複した名前、使用中のロールを確認してください。'});
   };
   if(!g||g.role!=='owner'&&!(a.type==='KICK_MEMBER'?g.power?.kick:g.power?.manageRoles))return done(false);
   let change;
   if(a.type==='UPSERT_SERVER_ROLE'){
    const r=a.role;
    change={cmd:'roleSave',...(g.roles?.some(t=>t.id===r.id)?{id:r.id}:{newId:r.id}),title:r.name,color:r.color,
     administrator:!!r.permissions.administrator,createInvites:!!r.permissions.createInvites,manageRoles:!!r.permissions.manageRoles,manageServer:!!r.permissions.manageServer,kick:!!r.permissions.kickMembers,events:!!r.permissions.manageChannels,createArt:!!r.permissions.createExpressions,manageArt:!!r.permissions.manageExpressions,writable:r.permissions.sendMessages,moderate:r.permissions.manageMessages,hoist:r.hoist,position:r.position};
   }else if(a.type==='DELETE_SERVER_ROLE')change={cmd:'roleDrop',id:a.roleId};
   else if(a.type==='KICK_MEMBER')change={cmd:'kick',target:a.userId};
   else {
    change={cmd:'grantBatch',target:a.userId,roles:a.roleIds};
   }
   return perform({type:'TEAM_CHANGE',serverId:g.room,rev:g.rev,change,done} as unknown as CovoAction);
  }
  if(a.type==='ADD_CHANNEL'||a.type==='UPDATE_CHANNEL'||a.type==='DELETE_CHANNEL'){
   const g=data.guilds.find(g=>g.room===a.serverId&&room===g.room);
   const id='channelId' in a?a.channelId:undefined;
   const done=(ok:boolean)=>{
    if(ok){raw({type:'SET_MODAL',modal:null});raw({type:'SHOW_TOAST',message:a.type==='ADD_CHANNEL'?'チャンネルを作成しました。':a.type==='DELETE_CHANNEL'?'チャンネルを削除しました。':'チャンネルを更新しました。'});}
    else {raw({type:'SET_MODAL',modal:null});raw({type:'SHOW_TOAST',message:'変更できませんでした。チャンネル名・権限・上限を確認してください。'})}
   };
   if(!g||g.role!=='owner'&&!g.power?.events||id===room)return done(false);
   const layout=a as unknown as {category?:string;kind?:string};
   const change=a.type==='DELETE_CHANNEL'?{cmd:'channelDrop',id}:
    {cmd:a.type==='ADD_CHANNEL'?'channelAdd':'channelEdit',id,title:a.name.trim(),topic:'topic' in a&&typeof a.topic==='string'?a.topic:'',
     ...(typeof layout.category==='string'?{category:layout.category.trim(),kind:a.type==='ADD_CHANNEL'?a.channelType:layout.kind??'text'}:{}),
     gate:(a as typeof a&{gate?:string}).gate||null};
   return perform({type:'TEAM_CHANGE',serverId:g.room,rev:g.rev,change,done} as unknown as CovoAction);
  }
  if(a.type==='UPDATE_SERVER_OVERVIEW'){
   const item=data.guilds.find(g=>g.room===room&&g.room===a.serverId);
   if(item?.role!=='owner'&&!item?.power?.manageServer||!item?.rev){a.done?.(false);return raw({type:'SHOW_TOAST',message:'サーバーの権限を確認してください。'})}
   if(a.name.length>40){a.done?.(false);return raw({type:'SHOW_TOAST',message:'サーバー名は40文字以内で入力してください。'})}
   perform(Object.assign({},a,{rev:item.rev}));
   return;
  }
  if(a.type==='SET_MODAL'&&a.modal&&'serverId' in a.modal&&['server_settings','server_events','create_channel'].includes(a.modal.type)){
   if(room===a.modal.serverId)return raw(a);
   const done=(ok:boolean)=>{
    if(ok)raw(a);
    else raw({type:'SHOW_TOAST',message:'サーバーを開けませんでした。参加状況を確認してください。'});
   };
   return perform({type:'OPEN_SERVER_TOOLS',serverId:a.modal.serverId,done} as unknown as CovoAction);
  }
  if(!inDesktop()){
   const dm=a.type==='OPEN_DM_WITH_USER'?index.dmThreads.find(t=>t.userId===a.userId)?.id:
     a.type==='SELECT_HOME'&&a.subView&&typeof a.subView==='object'?a.subView.threadId:undefined;
   const server=a.type==='SELECT_CHANNEL'||a.type==='SELECT_SERVER'?a.serverId:undefined;
   const dest=dm?'dm:'+dm:server?'c:'+(a.type==='SELECT_CHANNEL'?a.channelId:server):undefined;
   const root=container.parentElement?.shadowRoot;
   if(dest&&root&&dest!==(room===server?'c:':'dm:')+active)previewTab(root,uid,'web:'+dest,dest,server);
  }
  if(remote.has(a.type)||a.type==='SELECT_HOME'||a.type==='SET_MODAL'&&['invite','create_server'].includes(a.modal?.type??''))return perform(a);
  if(a.type==='TOGGLE_MUTE_CHANNEL'||a.type==='TOGGLE_MUTE_SERVER'){
   try{
    const {mutedServerIds,mutedChannelIds}=covoReducer({...ui,...parseMutes(localStorage.getItem(muteKey))},a);
    localStorage.setItem(muteKey,JSON.stringify({mutedServerIds,mutedChannelIds}));
    window.dispatchEvent(new Event('next-mute'));
    const target=a.type==='TOGGLE_MUTE_CHANNEL'?a.channelId:a.serverId;
    const server=a.type==='TOGGLE_MUTE_SERVER';
    void nextAction('mute',{room:target,server,on:(server?mutedServerIds:mutedChannelIds).includes(target)}).catch(()=>raw({type:'SHOW_TOAST',message:'プッシュ通知のミュートを同期できませんでした。'}));
    raw({type:'SET_CONTEXT_MENU',menu:null});
   }catch{raw({type:'SHOW_TOAST',message:'通知設定を保存できませんでした。'})}
   return;
  }
  if(display.has(a.type)){
   const next=covoReducer({...ui,...load(uid)},a);
   const {theme,density,fontSize,appSettings}=next;
   try{
    localStorage.setItem('next-display/'+uid,JSON.stringify({theme,density,fontSize,appSettings,chatWidth:load(uid).chatWidth,selectedTint:a.type==='SET_THEME'?undefined:load(uid).selectedTint}));
    window.dispatchEvent(new Event('next-display'));
   }catch{return raw({type:'SHOW_TOAST',message:'設定を保存できませんでした。'})}
   return raw(a);
  }
  if(local.has(a.type))return raw(a);
  raw({type:'SHOW_TOAST',message:'この機能は移行中です。'});
 },[ui,folders,data,uid,perform,room,index,guild,muteKey,own,summary,inbox,pendingOrder,orderChanged]);
 const logout=async()=>{Array.from(document.querySelectorAll<HTMLButtonElement>('details[data-devices] button')).find(b=>b.textContent==='ログアウト')?.click()};
 const leaveServer=(serverId:string)=>{
  const item=data.guilds.find(x=>x.room===serverId);
  if(!item?.rev||item.role==='owner')return raw({type:'SHOW_TOAST',message:'サーバーを退出できません。参加状況を確認してください。'});
  perform({type:'COMMUNITY',serverId,change:{cmd:'leave',target:uid,rev:item.rev},
   done:(ok:boolean)=>raw({type:'SHOW_TOAST',message:ok?'サーバーから脱退しました':'サーバーの脱退に失敗しました'})} as unknown as CovoAction);
 };
 const unavailable=async()=>raw({type:'SHOW_TOAST',message:'この機能は移行中です。'});
 return {state,dispatch,restoredChat:room||null,serviceStatus:(data as any).serviceStatus,authReady:true,demoMode:true,firebaseUser:null,logout,leaveServer,notifyTyping:()=>{},ensureUsersCached:unavailable};
}
