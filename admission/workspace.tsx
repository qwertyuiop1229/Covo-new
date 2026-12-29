import {advanceSplash,releaseSplash} from './splash';
import {releaseAsset} from '../src/utils/appRelease';
import {profileColors} from '../full-app/profile-colors';
import {renderThread} from './thread';
import {attributes,useDisplay} from './display';
import {useLayoutEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {TitleBar} from '../src/components/TitleBar';
import {ServerRail} from '../src/components/ServerRail';
import {ChannelSidebar} from '../src/components/ChannelSidebar';
import {UserDock} from '../src/components/UserDock';
import {FriendsLoadingContext} from '../src/components/LoadingSkeleton';
import {FriendsView} from '../src/components/FriendsView';
import {MobileWorkspace,type MobileSection} from '../src/components/MobileWorkspace';
import {styleDeviceDialog} from "./device-dialog";
import {useCompactWorkspace,useMobileViewport,useWorkspaceZoom} from '../src/hooks/useMobileViewport';
import type {CovoAction,CovoState} from '../src/state/covoReducer';

type Row={uid:string,name:string,accepted:number,outgoing:number,room:string};
type Directory={joinedAt?:number;serverOrder?:string[];blocked?:{uid:string;name:string}[];groups?:{id:string;name:string;color:string;servers:string[];collapsed:boolean}[];folds?:Record<string,boolean>;hiddenItems?:{room:string;id:string}[];name:string,rows:Row[],guilds:import('../full-app/directory').Guild[]};
export type WorkspaceProps={serverDirectory?:boolean,friendsLoading?:boolean,presence:()=>{online:ReadonlyMap<string,'online'|'idle'>;lastSeen:ReadonlyMap<string,number>},container:HTMLElement,room?:string,uid:string,data:Directory,perform:(action:CovoAction)=>void,settings:()=>void};
function DirectoryView({container,room,serverDirectory,uid,data,perform,settings}:WorkspaceProps){
 const prefs=useDisplay(uid);
 useWorkspaceZoom(prefs.appSettings.zoomLevel);
 useLayoutEffect(()=>{
  container.dataset.layout=prefs.appSettings.bubbleMessageMode?'bubbles':prefs.appSettings.compactMessageMode?'compact':'standard';
 },[container,prefs]);
 const compact=useCompactWorkspace();
 useMobileViewport();
 const [tab,setTab]=useState<CovoState['friendsTab']>('all');
 const [section,setSection]=useState<MobileSection>('talks');
 const [width,setWidth]=useState(248);
 const [closed,hide]=useState<string[]>([]);
 const [notice,setNotice]=useState('');
 const users=Object.fromEntries([{uid,name:data.name},...data.rows].map(({uid:id,name})=>
   [id,{id,username:name,displayName:name,status:id===uid?'online':'offline',...profileColors(id)}]));
 const guild=data.guilds.find(g=>g.room===room&&!g.ticket);
 const [collapsed,toggle]=useState(false);
 const state={
  currentUserId:uid,users,friendsTab:tab,dmSubView:room?{threadId:room}:'friends',activeNav:guild?'server':'dm',activeServerId:guild?.room,activeChannelId:guild?.room,sidebarWidth:width,
  friends:data.rows.map(p=>({userId:p.uid,type:p.accepted?'friend':p.outgoing?'pending_out':'pending_in'})),
  dmThreads:data.rows.filter(p=>p.accepted&&!closed.includes(p.room)).map(p=>({id:p.room,userId:p.uid,unreadCount:0})),
  appSettings:{unreadBadge:true},folders:[],mutedServerIds:[],mutedChannelIds:[],dismissedMentionIds:[],messages:{},
  servers:data.guilds.filter(g=>!g.ticket).map(g=>({id:g.room,name:g.title,shortName:Array.from(g.title).slice(0,2).join(''),accentColor:g.accent??'#5865f2',
   ownerId:g.role==='owner'?uid:'',memberIds:[uid],memberPermissions:{[uid]:{createInvites:g.role!=='reader'}},
   channels:[{id:g.room,name:'一般',type:'text',categoryId:'text'}],categories:[{id:'text',name:'テキストチャンネル',collapsed}],roles:[]}))
 } as unknown as CovoState;
 const unavailable=()=>setNotice('この操作は新環境ではまだ使えません。');
 function dispatch(a:CovoAction){
  setNotice('');
  switch(a.type){
   case 'SELECT_CHANNEL':break;
   case 'TOGGLE_CATEGORY':return toggle(!collapsed);
   case 'SET_FRIENDS_TAB':return setTab(a.tab);
   case 'SET_SIDEBAR_WIDTH':return setWidth(Math.min(420,Math.max(200,a.width)));
   case 'CLOSE_DM_THREAD':return hide(prev=>[...prev,a.threadId]);
   case 'SELECT_HOME':if(!a.subView||a.subView==='friends'){if(room)perform(a);setSection('friends');return setTab('all')}break;
   case 'SET_MODAL':
    if(!a.modal)return;
    if(a.modal.type==='settings')return settings();
    if(!['create_server','invite','server_settings'].includes(a.modal.type))return unavailable();
    break;
   case 'ACCEPT_FRIEND': case 'REMOVE_FRIEND_RELATION': case 'ADD_FRIEND_REQUEST':
   case 'OPEN_DM_WITH_USER':case 'SELECT_SERVER':break;
   default:return unavailable();
  }
  perform(a);
 }
 return <div {...attributes(prefs)} className="covo-app-shell flex flex-col overflow-hidden" data-bubbles={prefs.appSettings.bubbleMessageMode||undefined} data-compact-messages={prefs.appSettings.compactMessageMode||undefined} data-directory={compact&&!room||undefined}>
  {!compact&&<TitleBar state={state} dispatch={dispatch}/>}
  <button type="button" className="covo-secondary self-end m-2" onClick={()=>window.dispatchEvent(new Event("covo-open-device-tools"))}>端末の操作を開く</button>
  {notice&&<button role="status" onClick={()=>setNotice('')}>{notice}</button>}
  {!room&&data.guilds.some(g=>g.ticket)&&<button className="covo-secondary" onClick={()=>dispatch({type:'SET_MODAL',modal:{type:'create_server'}})}>サーバーへの招待を見る</button>}
  <div className="flex min-h-0 flex-1 overflow-hidden">
   {compact&&(room||serverDirectory)?<slot name="thread"/>:compact?<MobileWorkspace state={state} dispatch={dispatch} section={section} canReturn={false}
    onSection={setSection}
    onClose={()=>{}} onProfile={unavailable} onLeaveServer={unavailable}/>:<>
    <div className="covo-wide-navigation relative flex min-h-0 shrink-0">
     <ServerRail state={state} dispatch={dispatch}/>
     <ChannelSidebar state={state} dispatch={dispatch} onSelectProfilePopout={unavailable} onLeaveServer={unavailable}/>
     <UserDock state={state} dispatch={dispatch}/>
    </div>
    {room||serverDirectory?<slot name="thread"/>:<FriendsView state={state} dispatch={dispatch}/>}
   </>}
  </div>
 </div>
}
export function directory(...args:[HTMLElement,string,WorkspaceProps['perform'],HTMLElement,WorkspaceProps['presence']?]){
 return mountDirectory(...args);
}
export function mountDirectory(box:HTMLElement,uid:string,perform:WorkspaceProps['perform'],hint:HTMLElement,presence:WorkspaceProps['presence']=()=>({online:new Map(),lastSeen:new Map()}),render?:(props:WorkspaceProps)=>React.ReactNode){
 const host=document.createElement('div');
 host.dataset.nextWorkspace='';
 host.style.cssText='position:fixed;inset:0;z-index:10;background:var(--dc-bg-canvas,#1b1c20)';
 const shadow=host.attachShadow({mode:'open'});
 const css=document.createElement('link');css.rel='stylesheet';css.href=releaseAsset(render?'/shell.css':'/account.css');
 const view=document.createElement("div"),slot=document.createElement("slot");
 const startup=document.createElement("div"),mark=new Image(124,124);
 startup.style.cssText="position:absolute;inset:0;display:grid;place-content:center;z-index:101;background:var(--dc-bg-canvas,#1b1c20)";
 startup.setAttribute("role","status");startup.setAttribute("aria-label","Covoを開いています");
 mark.src="/covo-splash-mark.png";mark.alt="";mark.style.cssText="display:block;width:clamp(90px,14vw,124px);height:auto";startup.append(mark);
 const documentRoot=document.documentElement;
 let startupOwner:string|undefined;
 const finishStartup=(ready=false)=>{
  startupObserver.disconnect();
  if(startupOwner&&documentRoot.getAttribute('data-covo-workspace-starting')===startupOwner)
   releaseSplash('data-covo-workspace-starting',ready);
 };
 let styled=false,committed=false,needsThread=false;
 const reveal=()=>{
  if(!styled||!committed||!startup.isConnected)return;
  if(startupOwner)advanceSplash(92);
  // The full shell replaces the slot with its placeholder until the thread
  // stylesheet and first render are ready. Wait for the slot to return.
  if(needsThread&&(wrap.querySelector('[data-next-loading],[data-timeline-pending]')||
   !view.querySelector('slot[name="thread"]')||!wrap.querySelector('[data-timeline]')&&!hint.textContent?.trim()))return;
  view.style.visibility="";startup.remove();finishStartup(true);
 };
 const startupObserver=new MutationObserver(reveal);
 css.onload=()=>{styled=true;reveal()};
 css.onerror=()=>{
  finishStartup();
  startup.textContent="画面を読み込めませんでした。";
  const retry=document.createElement("button");retry.type="button";retry.textContent="再読み込み";
  retry.onclick=()=>location.reload();startup.append(retry);
 };
 function Ready({children}:{children:React.ReactNode}){
  useLayoutEffect(()=>{committed=true;reveal()});
  return children;
 }
 slot.style.cssText='position:absolute;bottom:12px;left:50%;transform:translateX(-50%);background:var(--dc-bg-floating);z-index:100';
 view.style.visibility="hidden";shadow.append(css,view,slot,startup);
 const root=createRoot(view);
 const panel=hint.parentElement!;
 Object.assign(panel,{renderThread});
 const options=box.querySelector<HTMLDetailsElement>("details[data-devices]")!;
 const tools=document.createElement("dialog");
 tools.className="covo-utility-dialog covo-device-dialog";
 tools.setAttribute("aria-labelledby","covo-device-title");
 const title=document.createElement("h2"); title.id="covo-device-title"; title.textContent="この端末";
 const close=document.createElement("button"); close.type="button";close.textContent="閉じる";
 close.className="covo-utility-close";close.onclick=()=>tools.close();
 const description=document.createElement("p");description.textContent="端末追加の申請を確認したり、この端末からログアウトしたりできます。";
 const feedback=document.createElement('p');feedback.dataset.deviceFeedback='';feedback.setAttribute('role','status');
 const toolsHeader=document.createElement('header');toolsHeader.className='covo-device-tools-header';
 tools.dataset.deviceTools='';toolsHeader.append(title,close);
 tools.append(toolsHeader,description,feedback);box.append(tools);
 tools.addEventListener('keydown',event=>{if(event.key==='Escape')event.stopPropagation()});
 const summary=options.querySelector("summary")!;
 function placeDevices(inDialog:boolean){
  summary.hidden=inDialog;
  if(inDialog)options.open=true;
  options.classList.toggle('covo-device-tool-options',inDialog);
  (inDialog?tools:box).append(options);
 }
 const open=()=>{
  if(!host.isConnected||tools.open)return;
  feedback.textContent='';
  styleDeviceDialog(tools,host);
  tools.showModal();
 };
 window.addEventListener("covo-open-device-tools",open);
 const wrap=document.createElement('div');
 wrap.slot='thread';wrap.style.cssText='flex:1;min-width:0;overflow:hidden auto;padding:16px;color:var(--dc-text-primary);background:var(--dc-bg-canvas);text-align:left';
 startupObserver.observe(view,{childList:true,subtree:true});
 startupObserver.observe(wrap,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['data-next-loading','data-timeline-pending']});
 const settings=()=>box.querySelector<HTMLButtonElement>('[data-account]')?.click();
 return {
  supportsServerDirectory:true,
  holdStartup(){
   if(!startup.isConnected&&host.isConnected||startupOwner||!documentRoot.hasAttribute('data-covo-starting'))return;
   advanceSplash(86);
   startupOwner=crypto.randomUUID();
   documentRoot.setAttribute('data-covo-workspace-starting',startupOwner);
  },
  show(data:Directory,room?:string,friendsLoading=false,serverDirectory=false){
   box.dataset.handle=data.name;
   if(!host.isConnected){box.append(host);host.append(wrap);wrap.append(panel);placeDevices(true)}
   const showThread=!!room||serverDirectory;
   const guild=data.guilds.find(entry=>entry.room===room);
   const channel=guild?.channels?.find(entry=>entry.id===guild.selected);
   needsThread=!!room&&(!guild||!!guild.selected&&channel?.kind!=='voice'&&channel?.kind!=='forum');
   if(showThread){if(!panel.contains(hint))panel.append(hint)}
   else if(!host.contains(hint)||panel.contains(hint))host.append(hint);
   const leavingThread=!showThread&&!panel.hidden&&wrap.contains(panel);
   panel.hidden=!showThread;
   if(showThread)panel.style.removeProperty("display");else panel.style.setProperty("display","none","important");
   const props={serverDirectory,friendsLoading,data,uid,perform,settings,room,container:wrap,presence};
   const update=()=>root.render(<Ready><FriendsLoadingContext.Provider value={friendsLoading}>{render?render(props):<DirectoryView {...props}/>}</FriendsLoadingContext.Provider></Ready>);
   if(leavingThread)flushSync(update);else update();
  },
  cancelStartup(){startup.remove();finishStartup();if(styled)view.style.visibility="";},
  hide(){finishStartup();if(host.isConnected){panel.append(hint);panel.hidden=false;panel.style.removeProperty("display");box.prepend(panel);tools.close();options.open=false;placeDevices(false);host.remove();root.render(null)}},
  dispose(){finishStartup();window.removeEventListener("covo-open-device-tools",open);tools.remove();root.unmount();host.remove()}
 }
}
