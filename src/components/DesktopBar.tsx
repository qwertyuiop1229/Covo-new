import {settleNavigation,pendingNavigation,previewTab,activateTab,clearDesktopSession,keepTabs} from '../utils/desktopSession';
import {ChatDraftRooms} from './ChatDraftRooms';
import React, {useEffect, useRef, useState} from 'react';
import {AvatarWithStatus} from './AvatarWithStatus';
import {CornerDownLeft, Compass, Hash, Users, ArrowLeft, ArrowRight, Pin, MessageCircle, Minus, Plus, RefreshCw, Search, Copy, Check, Monitor, Square, X} from 'lucide-react';
import type {CovoAction,CovoState} from '../state/covoReducer';

type Host = {captionState?:boolean; desktopShortcut?:boolean; version: number; appVersion?:string; betaVersion?:string; checkUpdate?:()=>Promise<boolean>; window:(operation:string)=>Promise<boolean>};
export function desktopHost() {
  const host=(window as Window & {__COVO_DESKTOP__?:Host}).__COVO_DESKTOP__;
  return host?.version===1 ? host : undefined;
}
export function nativeAction(action:string){
  void desktopHost()?.window(action).catch(()=>{ /* Keep browser controls usable during restart. */ });
}
export function DesktopShortcut({dispatch}:{dispatch:React.Dispatch<CovoAction>}){
  const host=desktopHost();
  const [status,setStatus]=useState<'idle'|'creating'|'done'|'error'>('idle');
  if(!host?.desktopShortcut)return null;
  return <div className="grid gap-2">
    <button type="button" className="covo-secondary min-h-11" disabled={status==='creating'} onClick={async()=>{
      setStatus('creating');
      const ok=await host.window('desktop-shortcut').catch(()=>false);
      setStatus(ok?'done':'error');
      if(ok)dispatch({type:'SHOW_TOAST',message:'デスクトップにショートカットを作成しました。'});
    }}>
      {status==='done'?<Check size={17} aria-hidden="true"/>:<Monitor size={17} aria-hidden="true"/>}
      {status==='creating'?'作成中…':'デスクトップにショートカットを作成'}
    </button>
    <div role="status" className="text-xs text-[var(--dc-text-secondary)] empty:hidden">
      {status==='error'?'作成できませんでした。同名のファイルやデスクトップの書き込み権限を確認してください。':''}
    </div>
  </div>;
}
export function CaptionControls(){
  const [maximized,setMaximized]=useState(false);
  useEffect(()=>{
    nativeAction('custom');
    const host=desktopHost();
    let seq=0, frame=0;
    const sync=()=>{
      if(!host?.captionState || frame)return;
      frame=requestAnimationFrame(()=>{
        frame=0;
        const request=++seq;
        void host.window('is-maximized').then(value=>{
          if(request===seq)setMaximized(value);
        }).catch(()=>{});
      });
    };
    sync();
    window.addEventListener('resize',sync);
    window.addEventListener('focus',sync);
    window.addEventListener('pageshow',sync);
    const leave=()=>nativeAction('standard');
    window.addEventListener('pagehide',leave);
    return ()=>{
      ++seq;
      cancelAnimationFrame(frame);
      window.removeEventListener('resize',sync);
      window.removeEventListener('focus',sync);
      window.removeEventListener('pageshow',sync);
      window.removeEventListener('pagehide',leave);
      leave();
    };
  },[]);
  return <div className="covo-caption">
    <button aria-label="最小化" onClick={()=>nativeAction('minimize')}><Minus size={14}/></button>
    <button aria-label={maximized?'元に戻す':'最大化'} title={maximized?'元に戻す':'最大化'} onClick={()=>nativeAction('maximize')}>{maximized?<Copy size={14}/>:<Square size={12}/>}</button>
    <button aria-label="ウィンドウを閉じる" onClick={()=>nativeAction('close')}><X size={16}/></button>
  </div>;
}

export type Destination = {key:string; label:string; action:CovoAction; unread?:number; mentions?:number; subtitle?:string; name?:string; icon?:string};
export function destinations(s:CovoState):Destination[]{
  const targets:Destination[]=[{key:'home',label:'フレンド',action:{type:'SELECT_HOME',subView:'friends'}},
    {key:'discover',label:'発見',action:{type:'SELECT_DISCOVER'}}];
  for (const t of s.dmThreads) {
    const user=s.users[t.userId];
    if(user)targets.push({key:'dm:'+t.id,label:user.displayName,subtitle:user.username,icon:user.avatarUrl,
      unread:t.unreadCount,action:{type:'OPEN_DM_WITH_USER',userId:user.id}});
  }
  for(const server of s.servers){
    targets.push({key:'s:'+server.id,label:server.name,icon:server.iconUrl,action:{type:'SELECT_SERVER',serverId:server.id}});
    for(const c of server.channels) targets.push({key:'c:'+c.id,label:server.name+' · #'+c.name,name:c.name,subtitle:server.name,
      mentions:c.mentionCount,unread:Number(!!c.unread),icon:server.iconUrl,
      action:{type:'SELECT_CHANNEL',serverId:server.id,channelId:c.id}});
  }
  return targets;
}
function current(s:CovoState){
  if(s.activeNav==='discover')return 'discover';
  if(s.activeNav==='dm')return s.dmSubView==='friends'?'home':'dm:'+s.dmSubView.threadId;
  return s.activeChannelId ? 'c:'+s.activeChannelId : 's:'+s.activeServerId;
}
type Props={state:CovoState;dispatch:React.Dispatch<CovoAction>;title:string;icon:React.ReactNode};
type NoticeRoute={uid:string;key:string;server:string;newTab:boolean;valid:()=>boolean;check:()=>Promise<boolean>;hold?:()=>()=>void};
type Tab = {id:string;keys:string[];at:number;pinned:boolean};
const latest=(t:Tab)=>t.keys[t.at];
const fresh=(key:string):Tab=>({id:crypto.randomUUID(),keys:[key],at:0,pinned:false});
function visit(t:Tab,key:string):Tab{
  if(latest(t)===key)return t;
  const keys=t.keys.slice(Math.max(0,t.at-48),t.at+1).concat(key);
  return {...t,keys,at:keys.length-1};
}
function loadTabs(storage:string,key:string){
  const first=fresh(key);
  try{
    const saved=JSON.parse(localStorage.getItem(storage)??'null');
    if(Array.isArray(saved)&&saved.length>0&&saved.length<=9&&saved.every(t=>
      typeof t?.key==='string' && t.key.length<=256 && typeof t.pinned==='boolean')){
      const tabs:Tab[]=saved.map(t=>({...fresh(t.key),pinned:t.pinned}));
      const remembered=saved.findIndex(t=>t.active===true);
      const selected=remembered>=0&&(key==='home'||latest(tabs[remembered])===key)
        ? remembered : tabs.findIndex(t=>latest(t)===key);
      if(selected>=0)return {tabs,selected};
      if(tabs.length<9)return {tabs:[first,...tabs],selected:0};
      // While the web shell restores a conversation it can briefly report home.
      return {tabs,selected:Math.max(0,saved.findIndex(t=>t.active===true))};
    }
  }catch{}
  return {tabs:[first],selected:0};
}
export function DesktopBar({state,dispatch,title,icon}:Props){
  useEffect(()=>()=>clearDesktopSession(),[]);
  const active=current(state);
  const targets=React.useMemo(()=>destinations(state),[state.users,state.dmThreads,state.servers]);
  const storage='covo.desktop.tabs.1/'+state.currentUserId;
  const [model,setModel]=useState(()=>loadTabs(storage,active));
  const {tabs,selected}=model;
  const tab=tabs[selected];
  useEffect(()=>keepTabs(tabs.map(t=>t.id)),[tabs]);
  React.useLayoutEffect(()=>activateTab(tab.id),[tab.id]);
  const restoring=useRef(true);
  const [consoleTab,setConsoleTab]=useState<'open'|'parked'>();
  const [consolePosition,setConsolePosition]=useState<number>(Infinity);
  const order=[...tabs];
  if(consoleTab)order.splice(Math.min(consolePosition,tabs.length),0,{id:'operator',keys:['operator'],at:0,pinned:false});
  const [generation,reloadConsole]=useState(0);
  const panel=useRef<HTMLDivElement>(null);
  const inConsole=consoleTab==='open';
  const hasConsole=!!consoleTab;
  useEffect(()=>{
    const open=(e:Event)=>{
      e.preventDefault();
      dispatch({type:'SET_MODAL',modal:null});
      setMenu(undefined);setConsoleTab('open');
    };
    const back=()=>setConsoleTab(value=>value?'parked':undefined);
    window.addEventListener('covo-console-tab',open);
    window.addEventListener('covo-console-back',back);
    return ()=>{
      window.removeEventListener('covo-console-tab',open);
      window.removeEventListener('covo-console-back',back);
    };
  },[dispatch]);
  useEffect(()=>{
    const el=panel.current;
    if(!el)return;
    window.dispatchEvent(new CustomEvent('covo-console-mount',{detail:el}));
    return ()=>{queueMicrotask(()=>el.dispatchEvent(new Event('dispose')))};
  },[hasConsole,generation]);
  const [menu,setMenu]=useState<string>();
  const [query,setQuery]=useState<string|null>(null);
  const [firstPage,setFirstPage]=useState(()=>{try{return localStorage.getItem(storage+'/initial-v2')==='friends'}catch{return false}});
  const dialog=useRef<HTMLDialogElement>(null);
  const drafts=React.useContext(ChatDraftRooms);
  useEffect(()=>{
    const idle=()=>{
      const root=dialog.current?.getRootNode() as ShadowRoot|undefined;
      if(!root||!drafts||drafts.size)return;
      const timeline=document.querySelector('[data-timeline]')?.shadowRoot;
      for(const surface of [root,timeline]){
        if(!surface)continue;
        if(surface.querySelector('.covo-draft-attachments,dialog[open],[role="dialog"],[aria-busy="true"],[contenteditable="true"]:not(:empty)'))return;
        const inputs=surface.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('textarea,input');
        if(Array.from(inputs).some(el=>el.value&&!['checkbox','radio','range','hidden','color'].includes(el.type)))return;
      }
      nativeAction('idle-update');
    };
    window.addEventListener('covo-idle-update',idle);
    return ()=>window.removeEventListener('covo-idle-update',idle);
  },[drafts]);
  const plus=useRef<HTMLButtonElement>(null);
  const [compact,setCompact]=useState(false);
  const [cursor,setCursor]=useState(0);
  const [filter,setFilter]=useState('');
  const [recent,setRecent]=useState<string[]>([]);
  useEffect(()=>{setRecent(prev=>[active,...prev.filter(k=>k!==active)].slice(0,40))},[active]);
  const [height,setHeight]=useState(window.innerHeight);
  const [left,setLeft]=useState(0);
  const showSearch=(small=false)=>{
    setMenu(undefined);setFilter('');setCompact(small);setCursor(0);setQuery('');
  };
  const closeSearch=()=>{
    const el=dialog.current;
    if(!el||matchMedia('(prefers-reduced-motion: reduce)').matches){setQuery(null);return}
    if(el.dataset.closing)return;
    el.dataset.closing='true';
    const done=()=>{el.close();delete el.dataset.closing;setQuery(null)};
    el.animate([{opacity:1},{opacity:0,transform:'translateY(-4px) scale(.985)'}],{duration:110,easing:'ease-in',fill:'forwards'}).finished.then(()=>done(),done);
  };
  const visibleCount=Math.max(1,Math.min(compact?4:8,Math.floor((height*.88-(compact?104:180))/50)));
  const indexed=React.useMemo(()=>new Map(targets.map(t=>[t.key,t])),[targets]);
  const lookup=(key:string)=>indexed.get(key);
  const results=React.useMemo(()=>{
    if(query===null)return [];
    const q=query.trim().toLowerCase(),prefix=q.startsWith('@')?'dm:':q.startsWith('#')?'c:':filter;
    const term=/^[@#]/.test(q)?q.slice(1).trim():q;
    const list=[...new Set([...recent,...targets.map(t=>t.key)])];
    const matches=list.flatMap(k=>{
      const t=indexed.get(k);
      return t&&k.startsWith(prefix)&&(t.label+' '+(t.subtitle??'')).toLowerCase().includes(term)?[t]:[];
    });
    if(!prefix&&document.querySelector<HTMLElement>('section[data-reviewer]')?.dataset.reviewer===state.currentUserId&&'運営コンソール'.includes(term))
      matches.push({key:'operator',label:'運営コンソール',subtitle:'管理者',action:{type:'SELECT_HOME',subView:'friends'}});
    return matches;
  },[indexed,targets,query,recent,filter,state.currentUserId]);
  const update=(next:Tab[],at=selected)=>setModel({tabs:next,selected:at});
  const change=(t:Tab)=>update(tabs.map(item=>item.id===t.id?t:item));
  useEffect(()=>{
    try{localStorage.setItem(storage,JSON.stringify(tabs.map((t,i)=>({key:latest(t),pinned:t.pinned,active:i===selected}))))}catch{}
  },[tabs,storage,selected]);
  useEffect(()=>{
    if(restoring.current){
      restoring.current=false;
      if(latest(tab)!==active){
        const previous=lookup(latest(tab));
        if(previous){dispatch(previous.action);return}
      }
    }
    const pending=pendingNavigation();
    if(pending&&pending.key!==active&&pending.key!=='s:'+state.activeServerId)return;
    if(pending)settleNavigation(pending);
    setModel(old=>{
      const t=old.tabs[old.selected];
      if(latest(t)===active)return old;
      if(t.pinned&&old.tabs.length<9){
        const next=visit({...t,id:crypto.randomUUID(),pinned:false},active);
        return {tabs:[...old.tabs,next],selected:old.tabs.length};
      }
      return {...old,tabs:old.tabs.map(item=>item===t?visit({...t,pinned:false},active):item)};
    });
  },[active]);
  const [choice,setChoice]=useState<NoticeRoute>();
  const picker=useRef<HTMLDialogElement>(null);
  const awaiting=useRef<NoticeRoute|undefined>(undefined);
  const choosing=useRef(false);
  const pendingOpen=useRef<NoticeRoute|undefined>(undefined);
  const releaseChoice=useRef<(()=>void)|undefined>(undefined);
  useEffect(()=>()=>releaseChoice.current?.(),[]);
  function dismissChoice(){
    releaseChoice.current?.();
    releaseChoice.current=undefined;
    awaiting.current=undefined;
    choosing.current=false;
    setChoice(undefined);
  }
  function routeNotice(route:NoticeRoute,index?:number){
    if(route.uid!==state.currentUserId||!route.valid())return;
    const {key}=route;
    const destination=lookup(key);
    const channel=key.startsWith('c:')&&state.servers.some(s=>s.id===route.server);
    if(!destination&&!channel)return;
    setMenu(undefined);
    setQuery(null);
    const existing=latest(tab)===key?selected:tabs.findIndex(t=>latest(t)===key);
    if(existing<0&&tabs.length===9&&index===undefined){
      releaseChoice.current?.();
      releaseChoice.current=route.hold?.();
      awaiting.current=route;
      choosing.current=false;
      setChoice(route);
      return;
    }
    dismissChoice();
    const at=existing>=0?existing:index??(route.newTab?tabs.length:selected);
    const next=[...tabs];
    if(existing<0){
      const slot=next[at]??{...tab,id:crypto.randomUUID()};
      next[at]=visit({...slot,pinned:false},key);
    }
    activateTab(next[at].id,key===active);
    update(next,at);
    if(key===active)nativeAction('restore');
    else{
      pendingOpen.current=route;
      dispatch(destination?.action??{type:'SELECT_CHANNEL',serverId:route.server,channelId:key.slice(2)});
    }
  }
  useEffect(()=>{
    const route=pendingOpen.current;
    if(!route)return;
    pendingOpen.current=undefined;
    if(route.valid()&&active===route.key)nativeAction('restore');
  },[active]);
  useEffect(()=>{
    const receive=(e:Event)=>routeNotice((e as CustomEvent<NoticeRoute>).detail);
    window.addEventListener('covo-desktop-destination',receive);
    window.dispatchEvent(new Event('covo-desktop-mounted'));
    return ()=>window.removeEventListener('covo-desktop-destination',receive);
  });
  useEffect(()=>{
    if(choice){
      if(!picker.current?.open)picker.current?.showModal();
      nativeAction('restore');
    }else picker.current?.close();
  },[choice]);
  async function choose(index:number){
    if(!choice||choosing.current)return;
    choosing.current=true;
    const ok=await choice.check();
    if(awaiting.current!==choice)return;
    if(ok&&choice.valid())routeNotice(choice,index);
    else{
      dismissChoice();
      dispatch({type:'SHOW_TOAST',message:'この通知のメッセージは現在開けません。'});
    }
  }
  function move(delta:number){
    const at=tab.at+delta,target=lookup(tab.keys[at]);
    if(!target)return;
    change({...tab,at});
    dispatch(target.action);
  }
  function select(next:Tab[],i:number){
    if(inConsole)setConsoleTab('parked');
    const visible=next[i];
    if(!visible)return;
    const target=lookup(latest(visible));
    if(!target){
      dispatch({type:'SHOW_TOAST',message:'この会話は現在開けません。'});
      if(!next.includes(tab)){
        const fallback=next.findIndex(t=>lookup(latest(t)));
        if(fallback>=0)select(next,fallback);
        else {update([fresh('home')],0);dispatch({type:'SELECT_HOME',subView:'friends'})}
      }
      return;
    }
    const switching=target.key!==active||!!pendingNavigation()&&latest(tab)!==target.key;
    if(switching){
      const action=target.action;
      previewTab(dialog.current?.getRootNode() as ShadowRoot,state.currentUserId,visible.id,target.key,
        action.type==='SELECT_CHANNEL'||action.type==='SELECT_SERVER'?action.serverId:undefined);
    }
    activateTab(visible.id,!switching);
    update(next,i);
    if(switching)dispatch(target.action);
  }
  function open(key=active,background=false){
    if(tabs.length===9)return;
    const child=visit({...tab,id:crypto.randomUUID(),pinned:false},key);
    const next=[...tabs,child];
    if(background)update(next);
    else select(next,next.length-1);
  }
  function add(){
    if(tabs.length===9)return;
    if(firstPage)open('home');else showSearch(true);
  }
  function close(i:number,mode='one'){
    setMenu(undefined);
    const next=tabs.filter((t,n)=>mode==='one'?n!==i:t.pinned||n===i||mode==='right'&&n<i);
    if(!next.length){nativeAction('close');return}
    const keep=next.indexOf(tab);
    if(keep>=0)update(next,keep);
    else select(next,Math.min(i,next.length-1));
  }
  const [refreshing,setRefreshing]=useState<string>();
  const refreshTimer=useRef<number|undefined>(undefined);
  useEffect(()=>()=>clearTimeout(refreshTimer.current),[]);
  function reloadTab(i:number){
    if(inConsole&&i===selected){reloadConsole(n=>n+1);return}
    setMenu(undefined);
    const target=tabs[i];
    if(!target||refreshing===target.id)return;
    const key=latest(target);
    if(!lookup(key)){dispatch({type:'SHOW_TOAST',message:'この会話は現在開けません。'});return}
    if(i!==selected)select(tabs,i);
    // Navigating to a different room already loads its data.
    if(key===active)window.dispatchEvent(new CustomEvent('covo-tab-refresh',{detail:{uid:state.currentUserId,key,tab:target.id}}));
    clearTimeout(refreshTimer.current);
    setRefreshing(target.id);
    refreshTimer.current=window.setTimeout(()=>setRefreshing(undefined),750);
  }
  async function repair(){
    setMenu(undefined);
    try{
      if(await desktopHost()?.window('update'))return;
    }catch{}
    dispatch({type:'SHOW_TOAST',message:'更新と修復を開けませんでした。スタートメニューから「Covo の更新と修復」を開いてください。'});
  }
  function reloadAll(){
    setMenu(undefined);
    window.location.reload();
  }
  function pin(t:Tab){
    change({...t,pinned:!t.pinned});
    setMenu(undefined);
  }
  useEffect(()=>{
    if(query===null){dialog.current?.close();return}
    const resize=()=>{
      setHeight(innerHeight);
      setLeft(Math.max(8,Math.min(innerWidth-364,(plus.current?.getBoundingClientRect().left??16))));
    };
    resize();
    if(!dialog.current?.open){
      dialog.current?.getAnimations().forEach(a=>a.cancel());
      dialog.current?.showModal();
    }
    window.addEventListener('resize',resize);
    return ()=>window.removeEventListener('resize',resize);
  },[query===null]);
  useEffect(()=>{
    const block=(e:MouseEvent)=>e.preventDefault();
    window.addEventListener('contextmenu',block);
    return ()=>window.removeEventListener('contextmenu',block);
  },[]);
  function go(t:Destination,background=false){
    if(t.key==='operator'){setConsoleTab('open');closeSearch();return}
    if(inConsole&&!background)setConsoleTab('parked');
    if(compact||background)open(t.key,background);
    else dispatch(t.action);
    closeSearch();
  }
  const slide=useRef<{id:string;x:number;to:number;moving:boolean} | null>(null);
  function finishSlide(el:HTMLElement,commit:boolean){
    const state=slide.current;
    slide.current=null;
    if(!state?.moving)return;
    for(const node of el.parentElement!.querySelectorAll<HTMLElement>('.covo-tab-slot')){
      node.style.transform='';node.style.zIndex='';node.style.transition='';
    }
    const from=order.findIndex(t=>t.id===state.id);
    if(commit&&from>=0&&from!==state.to){
      const next=[...order];next.splice(state.to,0,...next.splice(from,1));
      if(hasConsole){const at=next.findIndex(t=>t.id==="operator");setConsolePosition(at);next.splice(at,1)}
      update(next,next.indexOf(tab));
    }
  }
  useEffect(()=>{
    const openTab=(event:Event)=>{
      const e=event as CustomEvent<{key:string}>;
      if(!lookup(e.detail.key))return;
      e.preventDefault();
      open(e.detail.key,true);
    };
    const outside=(e:MouseEvent)=>{
      if(!e.composedPath().some(t=>t instanceof Element&&t.classList.contains('covo-tab-menu')))setMenu(undefined);
    };
    const key=(e:KeyboardEvent)=>{
      if(e.defaultPrevented)return;
      const reload=e.key==='F5'||(e.ctrlKey&&!e.altKey&&e.key.toLowerCase()==='r');
      if(reload)e.preventDefault();
      if(choice||e.isComposing||e.repeat||state.activeModal)return;
      if(e.key==='Escape'){setMenu(undefined);return}
      if(query!==null)return;
      if(inConsole&&e.ctrlKey&&e.key.toLowerCase()==='w'){e.preventDefault();setConsoleTab(undefined);return}
      if(reload){
        if(e.shiftKey)reloadAll();else reloadTab(selected);return;
      }
      if(e.altKey && ['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();move(e.key==='ArrowLeft'?-1:1);return}
      if(!e.ctrlKey||e.altKey)return;
      const k=e.key.toLowerCase();
      if(k==='k'){e.preventDefault();showSearch()}
      else if(k==='t'){e.preventDefault();add()}
      else if(k==='w'){e.preventDefault();close(selected)}
      else if(k==='p'&&e.shiftKey){e.preventDefault();pin(tab)}
      else if(k==='tab'||(e.shiftKey&&/^Digit[1-9]$/.test(e.code))){
        e.preventDefault();
        const here=order.findIndex(item=>item.id===(inConsole?'operator':tab.id));
        const next=order[k==='tab'?(here+(e.shiftKey?-1:1)+order.length)%order.length:Number(e.code.at(-1))-1];
        if(next?.id==='operator')setConsoleTab('open');
        else if(next)select(tabs,tabs.indexOf(next));
      }
    };
    window.addEventListener('covo-background-tab',openTab);
    window.addEventListener('mousedown',outside);
    window.addEventListener('keydown',key,true);
    return ()=>{
      window.removeEventListener('covo-background-tab',openTab);
      window.removeEventListener('mousedown',outside);
      window.removeEventListener('keydown',key,true);
    };
  });
  return <>
    <div className="covo-nav">
      <button aria-label="戻る" disabled={!inConsole&&tab.at===0} onClick={()=>inConsole?setConsoleTab("parked"):move(-1)}><ArrowLeft size={16}/></button>
      <button aria-label="進む" disabled={inConsole||tab.at===tab.keys.length-1} onClick={()=>move(1)}><ArrowRight size={16}/></button>
      <button aria-label="このタブを再読み込み" title="このタブを再読み込み (Ctrl+R)" disabled={refreshing===tab.id} onContextMenu={e=>{e.preventDefault();setMenu("reload")}} onClick={()=>reloadTab(selected)}><RefreshCw size={15}/></button>
      <button aria-label="会話を検索" onClick={()=>showSearch()}><Search size={16}/></button>
      {menu==='reload'&&<div className="covo-tab-menu" role="menu" style={{left:72,top:36}}>
        <button disabled={refreshing===tab.id} onClick={()=>reloadTab(selected)}>このタブを再読み込み</button>
        <button onClick={reloadAll}>全体を再読み込み</button>
        <button onClick={()=>{setMenu(undefined);window.dispatchEvent(new Event('covo-desktop-manual',{cancelable:true}))}}>更新を確認する</button>
        <hr/><button onClick={()=>void repair()}>アプリの更新と修復</button>
      </div>}
    </div>
    <div className="covo-tab-strip">
      <div role="tablist" aria-label="会話タブ" style={{'--tab-count':order.length} as React.CSSProperties}>
        {order.map((t,i)=>{
          const operator=t.id==='operator',chatIndex=tabs.indexOf(t);
          const target=lookup(latest(t)),name=operator?"運営コンソール":!inConsole&&chatIndex===selected&&active===latest(t)?title:target?.label??'利用できない会話';
          return <div key={t.id} className="covo-tab-slot" data-active={operator?inConsole:!inConsole&&chatIndex===selected}
            onAuxClick={e=>{if(e.button===1){if(operator)setConsoleTab(undefined);else close(chatIndex)}}}
            onPointerDown={e=>{
              if(e.button!==0||!(e.target as Element).closest('.covo-chat-tab'))return;
              slide.current={id:t.id,x:e.clientX,to:i,moving:false};
              (e.currentTarget.firstElementChild as HTMLElement).setPointerCapture(e.pointerId);
            }}
            onPointerMove={e=>{
              const drag=slide.current,el=e.currentTarget;
              if(!drag||drag.id!==t.id||!(e.buttons&1))return;
              const dx=e.clientX-drag.x,step=el.getBoundingClientRect().width+3;
              if(!drag.moving&&Math.abs(dx)<5)return;
              drag.moving=true;
              drag.to=Math.max(0,Math.min(order.length-1,i+Math.round(dx/step)));
              el.parentElement!.querySelectorAll<HTMLElement>('.covo-tab-slot').forEach((node,n)=>{
                const offset=n===i?Math.max(-i*step,Math.min((order.length-1-i)*step,dx)):
                  n>i&&n<=drag.to?-step:n<i&&n>=drag.to?step:0;
                if(n===i){node.style.transition='none';node.style.zIndex='3'}
                node.style.transform='translateX('+offset+'px)';
              });
            }}
            onPointerCancel={e=>finishSlide(e.currentTarget,false)}
            onPointerUp={e=>{
              if(slide.current?.moving){
                const slot=e.currentTarget,block=(ev:MouseEvent)=>ev.stopPropagation();
                slot.addEventListener('click',block,{capture:true,once:true});
                setTimeout(()=>slot.removeEventListener('click',block,true),0);
              }
              finishSlide(e.currentTarget,true);
            }}
            onContextMenu={e=>{e.preventDefault();if(!operator)setMenu(t.id)}}>
            <button role="tab" aria-selected={operator?inConsole:!inConsole&&chatIndex===selected} className="covo-chat-tab" title={name}
              onClick={()=>operator?setConsoleTab('open'):select(tabs,chatIndex)}>
              {t.pinned?<Pin size={13}/>:target?.action.type==='OPEN_DM_WITH_USER'?<AvatarWithStatus user={state.users[target.action.userId]} size={18} showStatus={false}/>:target?.icon?<img draggable={false} src={target.icon} alt=""/>:chatIndex===selected&&active===latest(t)?icon:<MessageCircle size={14}/>}
              <span>{name}</span>
              {chatIndex!==selected && !!(target?.mentions||target?.unread) &&
                <b aria-label={target?.mentions?'メンション':'未読'}>{target?.mentions?'@'+target.mentions:target?.unread}</b>}
            </button>
            <button aria-label={operator?'運営コンソールを閉じる':name+' のタブを閉じる'} onClick={()=>operator?setConsoleTab(undefined):close(chatIndex)}><X size={13}/></button>
            {menu===t.id&&<div className="covo-tab-menu" role="menu" ref={el=>{
              if(!el)return;
              el.style.left='0px';
              const rect=el.getBoundingClientRect();
              el.style.left=Math.min(0,window.innerWidth-rect.right-8)+'px';
            }}>
              <button disabled={refreshing===t.id} onClick={()=>reloadTab(chatIndex)}>このタブを再読み込み</button>
              <button onClick={reloadAll}>全体を再読み込み</button>
        <button onClick={()=>{setMenu(undefined);window.dispatchEvent(new Event('covo-desktop-manual',{cancelable:true}))}}>更新を確認する</button>
              <button onClick={()=>void repair()}>アプリの更新と修復</button>
              <hr/>
              <button onClick={()=>pin(t)}>{t.pinned?'固定を解除':'タブを固定'}</button>
              <button onClick={()=>close(chatIndex,'others')}>ほかのタブを閉じる</button>
              <button onClick={()=>close(chatIndex,'right')}>右側のタブを閉じる</button>
              <button onClick={()=>close(chatIndex)}>タブを閉じる</button>
            </div>}
          </div>
        })}
      </div>
      {hasConsole&&<div ref={panel} key={generation} className="covo-console-panel" hidden={!inConsole}/>}
      <button ref={plus} aria-label="新しいタブ" disabled={tabs.length>=9} onClick={add}><Plus size={17}/></button>
    </div>
    <div className="covo-drag" onDoubleClick={()=>nativeAction('maximize')}
      onMouseDown={e=>{if(e.button===0 && e.detail===1)nativeAction('drag')}}/>
    <dialog ref={picker} aria-label="通知を開くタブを選択" className="covo-desktop-search" onCancel={dismissChoice}>
      <div>
        <h3 className="font-semibold">通知を開くタブを選択</h3>
        <p className="text-sm">9枚のタブが開いています。選んだタブで会話を開きます。</p>
        {choice&&tabs.map((t,i)=><button key={t.id} onClick={()=>void choose(i)}>
          {i+1}. {t.pinned?'固定 · ':''}{lookup(latest(t))?.label??'利用できない会話'}
        </button>)}
        <button onClick={dismissChoice}>キャンセル</button>
      </div>
    </dialog>
    <dialog ref={dialog} aria-label="会話を検索" className="covo-desktop-search covo-destination-picker" data-small={compact}
      style={compact?{left}:undefined} onCancel={e=>{e.preventDefault();closeSearch()}}
      onClick={e=>{if(e.target===dialog.current)closeSearch()}}>
      {query!==null&&<section>
        <div className="covo-destination-picker-field"><Search size={compact?16:20}/>
          <input autoFocus aria-label="移動先" placeholder={compact?'新しいタブで開く…':'ユーザーやチャンネルを検索'}
            value={query} onChange={e=>{setQuery(e.target.value);setCursor(0);dialog.current?.querySelector('nav')?.scrollTo(0,0)}}
            onKeyDown={e=>{
              if(e.nativeEvent.isComposing||!results.length)return;
              if(e.key==='Enter'){e.preventDefault();go(results[cursor]??results[0],e.ctrlKey)}
              if(e.key==='ArrowDown'||e.key==='ArrowUp'){
                e.preventDefault();
                const next=(cursor+(e.key==='ArrowDown'?1:-1)+results.length)%results.length;
                setCursor(next);
                dialog.current?.querySelectorAll('nav button')[next]?.scrollIntoView({block:'nearest'});
              }
            }}/>
          {!compact&&<button type="button" aria-label="検索を閉じる" onClick={closeSearch}>Esc</button>}
        </div>
        {compact?<p>{query?'検索結果 '+results.length:'最近の会話と移動先'}</p>:
          <div className="covo-search-kinds">
            {['','dm:','c:','s:'].map((value,i)=><button key={value} aria-pressed={filter===value} onClick={()=>{
              setFilter(value);setQuery(query.replace(/^[@#]\s*/,''));setCursor(0);
              dialog.current?.querySelector('nav')?.scrollTo(0,0);
              dialog.current?.querySelector('input')?.focus();
            }}>{['すべて','ユーザー','チャンネル','サーバー'][i]}</button>)}
          </div>}
        <nav style={{maxHeight:visibleCount*50}}>
          {!results.length&&<p>一致する会話がありません</p>}
          {results.map((t,i)=><button key={t.key} aria-label={t.label} data-current={cursor===i}
            onPointerMove={()=>setCursor(i)} onClick={e=>go(t,e.ctrlKey)}>
            {t.action.type==='OPEN_DM_WITH_USER'?<AvatarWithStatus user={state.users[t.action.userId]} size={32} ringColor="var(--dc-bg-floating)"/>:<i data-kind={t.key.split(':')[0]}>{t.icon?<img alt="" loading="lazy" src={t.icon}/>:
              t.key==='home'?<Users size={18}/>:t.key==='discover'?<Compass size={18}/>:Array.from(t.label)[0]}</i>}
            <span><strong>{t.name&&<Hash size={15}/>}{t.name??t.label}</strong>
              {t.subtitle&&<small>{t.subtitle}</small>}</span>
              {t.key===active?<small className="covo-here">表示中</small>:cursor===i?<CornerDownLeft size={16}/>:null}
          </button>)}
        </nav>
        {!compact&&<footer><span>↑ ↓　選択　　 ↵　開く</span>
          <label className="covo-search-pref"><input type="checkbox" checked={firstPage} onChange={e=>{
            setFirstPage(e.target.checked);
            try{localStorage.setItem(storage+'/initial-v2',e.target.checked?'friends':'search')}catch{}
          }}/><span aria-hidden="true"/> ＋ でフレンドを開く</label>
        </footer>}
      </section>}
    </dialog>
  </>;
}
