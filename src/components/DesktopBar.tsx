import React, {useEffect, useRef, useState} from 'react';
import {ArrowLeft, ArrowRight, Minus, Plus, Search, Square, X} from 'lucide-react';
import type {CovoAction,CovoState} from '../state/covoReducer';

type Host = {version: number; window:(operation:string)=>Promise<boolean>};
export function desktopHost() {
  const host=(window as Window & {__COVO_DESKTOP__?:Host}).__COVO_DESKTOP__;
  return host?.version===1 ? host : undefined;
}
export function nativeAction(action:string){
  void desktopHost()?.window(action).catch(()=>{ /* Keep browser controls usable during restart. */ });
}
export function CaptionControls(){
  useEffect(()=>{
    nativeAction('custom');
    const leave=()=>nativeAction('standard');
    window.addEventListener('pagehide',leave);
    return ()=>{window.removeEventListener('pagehide',leave);leave()};
  },[]);
  return <div className="covo-caption">
    <button aria-label="最小化" onClick={()=>nativeAction('minimize')}><Minus size={14}/></button>
    <button aria-label="最大化または元に戻す" onClick={()=>nativeAction('maximize')}><Square size={12}/></button>
    <button aria-label="ウィンドウを閉じる" onClick={()=>nativeAction('close')}><X size={16}/></button>
  </div>;
}

export type Destination = {key:string; label:string; action:CovoAction; unread?:number; icon?:string};
export function destinations(s:CovoState):Destination[]{
  const targets:Destination[]=[{key:'home',label:'フレンド',action:{type:'SELECT_HOME',subView:'friends'}},
    {key:'discover',label:'発見',action:{type:'SELECT_DISCOVER'}}];
  for (const t of s.dmThreads) {
    const user=s.users[t.userId];
    if(user)targets.push({key:'dm:'+t.id,label:user.displayName,icon:user.avatarUrl,
      unread:t.unreadCount,action:{type:'OPEN_DM_WITH_USER',userId:user.id}});
  }
  for(const server of s.servers){
    targets.push({key:'s:'+server.id,label:server.name,icon:server.iconUrl,action:{type:'SELECT_SERVER',serverId:server.id}});
    for(const c of server.channels) targets.push({key:'c:'+c.id,label:server.name+' · #'+c.name,
      unread:c.mentionCount || Number(!!c.unread),icon:server.iconUrl,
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
export function DesktopBar({state,dispatch,title,icon}:Props){
  const active=current(state),targets=destinations(state);
  const [history,setHistory]=useState({keys:[active],at:0});
  const [query,setQuery]=useState<string|null>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const results=targets.filter(x=>x.label.toLowerCase().includes((query??'').toLowerCase())).slice(0,40);
  useEffect(()=>{
    setHistory(h=>h.keys[h.at]===active?h:{keys:[...h.keys.slice(Math.max(0,h.at-48),h.at+1),active],at:Math.min(49,h.at+1)});
  },[active]);
  function move(delta:number){
    const at=history.at+delta;
    const target=targets.find(t=>t.key===history.keys[at]);
    if(target){setHistory({...history,at});dispatch(target.action)}
  }
  useEffect(()=>{
    if(query!==null && !dialog.current?.open)dialog.current?.showModal();
    if(query===null)dialog.current?.close();
  },[query]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{
      if(e.isComposing||e.defaultPrevented)return;
      if(e.ctrlKey && e.key.toLowerCase()==='k'){e.preventDefault();setQuery('')}
      if(e.altKey && ['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();move(e.key==='ArrowLeft'?-1:1)}
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  });
  return <>
    <div className="covo-nav">
      <button aria-label="戻る" disabled={history.at===0} onClick={()=>move(-1)}><ArrowLeft size={16}/></button>
      <button aria-label="進む" disabled={history.at===history.keys.length-1} onClick={()=>move(1)}><ArrowRight size={16}/></button>
      <button aria-label="会話を検索" onClick={()=>setQuery('')}><Search size={16}/></button>
    </div>
    <div className="covo-tab-strip">
      <button className="covo-chat-tab" aria-current="page" title={title}>{icon}<span>{title}</span></button>
      <button aria-label="新しいタブ" onClick={()=>setQuery('')}><Plus size={17}/></button>
    </div>
    <div className="covo-drag" onDoubleClick={()=>nativeAction('maximize')}
      onMouseDown={e=>{if(e.button===0 && e.detail===1)nativeAction('drag')}}/>
    <dialog ref={dialog} aria-label="会話を検索" className="covo-desktop-search" onCancel={()=>setQuery(null)}
      onClick={e=>{if(e.target===dialog.current)setQuery(null)}}>
      <div>
        <input autoFocus aria-label="移動先" placeholder="チャンネルやフレンドを検索"
          value={query??''} onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(!e.nativeEvent.isComposing && e.key==='Enter' && results[0]){e.preventDefault();dispatch(results[0].action);setQuery(null)}}}/>
        {results.length===0 && <p>一致する会話がありません</p>}
        {results.map(t=><button key={t.key} onClick={()=>{dispatch(t.action);setQuery(null)}}>{t.label}</button>)}
      </div>
    </dialog>
  </>;
}
