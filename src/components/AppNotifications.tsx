import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Bell,Copy,History,MessageCircle,Minus,Trash2,X} from 'lucide-react';
import type {CovoAction,CovoState} from '../state/covoReducer';

type Entry={id:string;text:string;at:number};
type Notice=Entry&{kind:'system'|'message';detail?:string;previewKey?:string;caption?:string;open?:()=>void};
type Arrival={room:string;seq?:number;server?:string;title?:string;count?:number};
const key=(uid:string)=>'covo-system-notices/'+uid;
const recent=20;
const lifetime=7000;
function read(uid:string):Entry[]{
 try{
  const rows:unknown=JSON.parse(localStorage.getItem(key(uid))??'[]');
  return Array.isArray(rows)?rows.filter(x=>typeof x?.id==='string'&&typeof x.text==='string'&&Number.isFinite(x.at)).slice(0,recent):[];
 }catch{return []}
}
function write(uid:string,entries:Entry[]){
 try{localStorage.setItem(key(uid),JSON.stringify(entries.slice(0,recent)))}catch{}
 window.dispatchEvent(new CustomEvent('covo-notice-history',{detail:uid}));
}
export function NotificationHistory({uid}:{uid:string}){
 const [rows,setRows]=useState(()=>read(uid));
 const [feedback,setFeedback]=useState('');
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const reload=()=>setRows(read(uid));
  reload();
  window.addEventListener('covo-notice-history',reload);window.addEventListener('storage',reload);
  return ()=>{window.removeEventListener('covo-notice-history',reload);window.removeEventListener('storage',reload)};
 },[uid]);
 return <section className="covo-section covo-history-setting" aria-label="システム通知の履歴">
  <div><h3 className="font-semibold">システム通知の履歴</h3>
  <p className="text-sm text-[var(--dc-text-secondary)]">この端末に最新20件を保存します。</p></div>
  <button type="button" className="covo-secondary" onClick={()=>{setFeedback('');dialog.current?.showModal()}}><History size={16}/>履歴を開く</button>
  <dialog ref={dialog} className="covo-history-dialog" aria-labelledby="covo-history-heading" onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation()}}>
   <header><h2 id="covo-history-heading">システム通知の履歴</h2>
   <button type="button" className="covo-icon" aria-label="履歴を最小化" title="最小化" onClick={()=>dialog.current?.close()}><Minus size={18}/></button>
   <button type="button" className="covo-icon" aria-label="履歴を閉じる" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
   <div className="covo-history-body">
  {feedback&&<p role="status" className="text-sm">{feedback}</p>}
  {!rows.length&&<p className="text-sm">通知はまだありません。</p>}
  <ul>{rows.map(row=><li className="covo-notice-history-row" key={row.id}>
   <div><p>{row.text}</p><time>{new Date(row.at).toLocaleString('ja-JP')}</time></div>
   <button type="button" className="covo-icon" aria-label="通知をコピー" onClick={async()=>{
    try{await navigator.clipboard.writeText(row.text);setFeedback('通知をコピーしました。')}catch{setFeedback('コピーできませんでした。')}
   }}><Copy size={16}/></button>
   <button type="button" className="covo-icon" aria-label="通知を削除" onClick={()=>{write(uid,read(uid).filter(item=>item.id!==row.id));setFeedback('通知を削除しました。')}}><Trash2 size={16}/></button>
  </li>)}</ul></div>
  </dialog>
 </section>;
}

function Card({notice,close,expand,count=1,meter=false,ghost=false}:{notice:Notice;close:()=>void;expand?:()=>void;count?:number;meter?:boolean;ghost?:boolean}){
 const Frame=ghost?'div':'article';
 const Icon=notice.kind==='message'?MessageCircle:Bell;
 const content=<><strong>{notice.text}</strong>{notice.detail&&<span>{notice.detail}</span>}</>;
 return <Frame className="covo-notice-card">
  <span className="covo-notice-glyph" aria-hidden="true"><Icon size={17}/></span>
  {expand?<button type="button" className="covo-notice-main covo-notice-expand" aria-expanded={false} onClick={expand}>
   {content}<span className="covo-notice-count">{count}件の通知を表示</span>
  </button>:notice.open?<button type="button" className="covo-notice-main" onClick={()=>{notice.open?.();close()}}>{content}</button>
   :<p className="covo-notice-main">{notice.text}</p>}
  <button type="button" className="covo-icon covo-notice-close" aria-label={expand?'この通知の束を閉じる':'通知を閉じる'} onClick={close}><X size={16}/></button>
  {meter&&notice.kind==='message'&&<span className="covo-notice-meter" aria-hidden="true"/>}
 </Frame>;
}

export function AppNotifications({state,dispatch,account,systemMessages,clearSystemMessages}:{state?:CovoState;dispatch?:(action:CovoAction)=>void;account?:string;systemMessages?:string[];clearSystemMessages?:()=>void}){
 const [items,setItems]=useState<Notice[]>([]);
 const [announcement,announce]=useState('');
 const previews=useRef(new Map<string,{text:string;at:number}>());

 const uid=state?.currentUserId??account??'';
 const reduceMotion=state?.appSettings.reduceMotion??false;
 useEffect(()=>{
  const pending=previews.current;
  const clear=()=>pending.clear();
  document.addEventListener('visibilitychange',clear);
  return ()=>{clear();document.removeEventListener('visibilitychange',clear)};
 },[uid]);

 const remove=useCallback((ids:string[])=>setItems(rows=>rows.filter(row=>!ids.includes(row.id))),[]);
 const add=useCallback((notices:Omit<Notice,'id'|'at'>[])=>{
  const rows=notices.map(notice=>({...notice,id:crypto.randomUUID(),at:Date.now()})).reverse();
  const logs=rows.filter(row=>row.kind==='system').map(({id,text,at})=>({id,text,at}));
  if(logs.length)write(uid,[...logs,...read(uid)]);
  announce(rows.map(row=>row.text).join('　'));
  setItems(current=>{
   const count={system:0,message:0};
   return [...rows,...current].filter(item=>++count[item.kind]<=recent);
  });
 },[uid]);
 const inviteHistory=useRef<{uid:string;ids:Set<string>}|null>(null);
 useEffect(()=>{
  if(!state?.serverInvites||!dispatch)return;
  const prior=inviteHistory.current;
  inviteHistory.current={uid,ids:new Set(state.serverInvites.map(item=>item.ticket))};
  if(prior?.uid!==uid||document.hidden)return;
  const incoming=state.serverInvites.filter(item=>!prior.ids.has(item.ticket)&&!state.mutedServerIds?.includes(item.room));
  if(incoming.length)add(incoming.map(item=>({kind:'message',text:item.title,detail:item.sender+'さんからサーバーへの招待が届きました',
    open:()=>dispatch({type:'SET_MODAL',modal:{type:'create_server'}})})));
 },[uid,state?.serverInvites,dispatch,add]);
 const handled=useRef<string|string[]|null>(null);
 useEffect(()=>{
  const messages=systemMessages??(state?.toastQueue?.length?state.toastQueue:state?.toastMessage?[state.toastMessage]:[]);
  if(!messages.length){handled.current=null;return;}
  const batch=systemMessages??(state?.toastQueue?.length?state.toastQueue:state?.toastMessage??null);
  if(handled.current===batch)return;
  handled.current=batch;
  add(messages.map(text=>({text,kind:'system'})));
  if(clearSystemMessages)clearSystemMessages();
  else dispatch?.({type:'SHOW_TOAST',message:null});
 },[state?.toastMessage,state?.toastQueue,systemMessages,clearSystemMessages,add,dispatch]);
 useEffect(()=>{
  if(!state||!dispatch)return;
  const preview=(event:Event)=>{
   const {account,room,seq,text,sender}=(event as CustomEvent).detail;
   if(account!==uid||document.hidden||!document.hasFocus()||!Number.isSafeInteger(seq)||typeof text!=='string')return;
   const key=JSON.stringify([uid,room,seq]);
   const chars=Array.from((room.startsWith('dm/')||!sender?'':sender+' · ')+text.replace(/\s+/g,' ').trim());
   const detail=chars.slice(0,90).join('')+(chars.length>90?'…':'');
   const pending=previews.current;
   pending.set(key,{text:detail,at:Date.now()});
   if(pending.size>20)pending.delete(pending.keys().next().value!);
   setItems(rows=>rows.map(row=>row.previewKey===key?{...row,text:row.caption||row.text,detail}:row));
  };
  const receive=(event:Event)=>{
   const {account,arrivals}=(event as CustomEvent<{account:string;arrivals:Arrival[]}>).detail;
   if(account!==uid||document.hidden||!document.hasFocus())return;
   const muted=state.mutedChannelIds;
   const notices=arrivals.flatMap< Omit<Notice,'id'|'at'> >(arrival=>{
    if(muted.includes(arrival.room)||arrival.server&&state.mutedServerIds.includes(arrival.server))return [];
    const thread=state.dmThreads.find(item=>item.id===arrival.room);
    const server=state.servers.find(item=>item.id===arrival.server);
    const channel=server?.channels.find(item=>item.id===arrival.room);
    const person=thread&&state.users[thread.userId];
    if(state.activeNav==='dm'&&typeof state.dmSubView==='object'&&state.dmSubView.threadId===arrival.room||state.activeNav==='server'&&state.activeChannelId===arrival.room)return [];
    const previewKey=JSON.stringify([uid,arrival.room,arrival.seq]);
    const cached=previews.current.get(previewKey);
    const location=[server?.name??person?.displayName??arrival.title,channel?'#'+channel.name:undefined,arrival.count?arrival.count+'件の新着':undefined].filter(Boolean).join(' · ');
    const body=cached&&Date.now()-cached.at<lifetime?cached.text:undefined;
    return [{kind:'message',previewKey,caption:location,text:body&&location?location:(arrival.server?'サーバーの新着メッセージ':'ダイレクトメッセージ'),
     detail:body||location,
     open:()=>dispatch(arrival.server?{type:'SELECT_CHANNEL',serverId:arrival.server,channelId:arrival.room}:{type:'SELECT_HOME',subView:{threadId:arrival.room}})}];
   });
   if(notices.length)add(notices);
  };
  window.addEventListener('covo-foreground-message',receive);
  window.addEventListener('covo-foreground-preview',preview);
  return ()=>{
   window.removeEventListener('covo-foreground-message',receive);
   window.removeEventListener('covo-foreground-preview',preview);
  };
 },[state,uid,add,dispatch]);
 return <>
  <div className="covo-notice-announcement" role="status" aria-atomic="true">{announcement}</div>
  <NoticeStack kind="system" items={items} remove={remove} reduceMotion={reduceMotion}/>
  <NoticeStack kind="message" items={items} remove={remove} reduceMotion={reduceMotion}/>
 </>;
}

function NoticeStack({kind,items,remove,reduceMotion}:{kind:Notice['kind'];items:Notice[];remove:(ids:string[])=>void;reduceMotion:boolean}){
 const bottom=kind==='message';
 const [expanded,setExpanded]=useState(false);
 const [closing,setClosing]=useState<string[]>([]);
 const [fade,setFade]=useState(false);
 const [folding,setFolding]=useState<Notice>();
 const front=useRef<Notice|undefined>(undefined);
 const stack=useRef<HTMLElement>(null);
 const region=useRef<HTMLDivElement>(null);
 const returnFocus=useRef<HTMLElement|null>(null);
 const pinned=useRef(true);
 const rows=items.filter(item=>item.kind===kind&&!closing.includes(item.id));
 const latest=rows[0];
 const leaving=!latest&&closing.length>0;
 const visible=leaving?items.filter(item=>closing.includes(item.id)):rows;
 const first=visible[0];
 useLayoutEffect(()=>{
  const previous=front.current;
  front.current=latest;
  if(expanded||reduceMotion||!latest||!previous||previous.id===latest.id||!items.includes(previous))return;
  if(!matchMedia('(prefers-reduced-motion: reduce)').matches)setFolding(previous);
 },[expanded,latest,items,reduceMotion]);
 useEffect(()=>{
  if(!folding)return;
  const timer=setTimeout(()=>setFolding(undefined),270);
  return ()=>clearTimeout(timer);
 },[folding]);
 const currentIds=useRef<string[]>([]);
 const beginClose=useCallback(()=>{
  setClosing(prior=>[...new Set([...prior,...currentIds.current])]);
  setExpanded(false);
 },[]);
 useLayoutEffect(()=>{currentIds.current=rows.map(row=>row.id)},[items,closing,kind]);
 useEffect(()=>{
  if(!latest&&expanded)setExpanded(false);
 },[latest,expanded]);
 useEffect(()=>{
  if(expanded||!latest)return;
  const timer=setTimeout(beginClose,Math.max(0,lifetime-(Date.now()-latest.at)));
  return ()=>clearTimeout(timer);
 },[expanded,latest,beginClose]);
 useEffect(()=>{
  if(!closing.length)return;
  const timer=setTimeout(()=>{remove(closing);setClosing([])},reduceMotion?0:180);
  return ()=>clearTimeout(timer);
 },[closing,remove,reduceMotion]);
 useEffect(()=>{
  if(!expanded||!latest)return;
  const onOutside=(event:PointerEvent)=>{
   if(event.target instanceof Node&&!stack.current?.contains(event.target))beginClose();
  };
  const onEscape=(event:KeyboardEvent)=>{
   if(event.key!=='Escape'||!stack.current?.contains(document.activeElement))return;
   event.preventDefault();
   event.stopPropagation();
   beginClose();
   returnFocus.current?.focus({preventScroll:true});
  };
  document.addEventListener('pointerdown',onOutside,true);
  document.addEventListener('keydown',onEscape,true);
  return ()=>{document.removeEventListener('pointerdown',onOutside,true);document.removeEventListener('keydown',onEscape,true)};
 },[expanded,latest,beginClose]);
 const updateFade=useCallback(()=>{
  const el=region.current;
  setFade(!!el&&(bottom?el.scrollTop:el.scrollHeight-el.scrollTop-el.clientHeight)>1);
 },[bottom]);
 useLayoutEffect(()=>{
  const box=region.current;
  if(!expanded||!box)return;
  if(pinned.current)box.scrollTop=bottom?box.scrollHeight:0;
  updateFade();
  const watcher=new ResizeObserver(updateFade);
  watcher.observe(box);
  return ()=>watcher.disconnect();
 },[bottom,expanded,latest,updateFade]);
 useLayoutEffect(()=>{
  if(expanded)region.current?.focus({preventScroll:true});
 },[expanded]);
 if(!first)return null;
 const expand=()=>{
  pinned.current=true;
  setExpanded(true);
 };
 return <aside ref={stack} className={'covo-notice-stack covo-notice-'+kind} aria-label={bottom?'新着メッセージ通知':'システム通知'}
  data-leaving={leaving||undefined} inert={leaving||undefined} onFocusCapture={event=>{
   const previous=event.relatedTarget;
   if(previous instanceof HTMLElement&&!stack.current?.contains(previous))returnFocus.current=previous;
  }}>
  {expanded?<div ref={region} className="covo-notice-scroll" data-fade={fade||undefined} tabIndex={0} onScroll={()=>{
    const box=region.current;
    if(box)pinned.current=bottom?box.scrollHeight-box.scrollTop-box.clientHeight<4:box.scrollTop<4;
    updateFade();
   }}>
    {(bottom?[...visible].reverse():visible).map(item=><div key={item.id}><Card notice={item} close={()=>remove([item.id])}/></div>)}
   </div>:<div className="covo-notice-deck" data-multiple={visible.length>1||undefined} data-deep={visible.length>2||undefined}>
    {!leaving&&folding&&<div key={folding.id} className="covo-notice-folding" aria-hidden="true" inert>
      <Card notice={folding} close={()=>{}} ghost/>
    </div>}
    <Card key={first.id} notice={first} close={beginClose} expand={visible.length>1?expand:undefined} count={visible.length} meter={!leaving}/>
   </div>}
 </aside>;
}
