import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Bell,Copy,History,MessageCircle,Minus,Trash2,X} from 'lucide-react';
import type {CovoAction,CovoState} from '../state/covoReducer';

type Entry={id:string;text:string;at:number};
type Notice=Entry&{kind:'system'|'message';detail?:string;open?:()=>void};
type Arrival={room:string;server?:string;title?:string;count?:number};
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

function Card({notice,remove}:{notice:Notice;remove:(id:string)=>void}){
 const [paused,pause]=useState(false);
 const [leaving,exit]=useState(false);
 const remaining=useRef(lifetime);
 useEffect(()=>{
  if(leaving){
   const timer=setTimeout(()=>remove(notice.id),180);
   return ()=>clearTimeout(timer);
  }
  if(paused)return;
  const started=performance.now();
  const timer=setTimeout(()=>exit(true),remaining.current);
  return ()=>{clearTimeout(timer);remaining.current=Math.max(0,remaining.current-(performance.now()-started));};
 },[paused,leaving,notice.id,remove]);
 const Icon=notice.kind==='message'?MessageCircle:Bell;
 return <article className="covo-notice-card" data-exit={leaving||undefined} data-paused={paused||undefined}
  onPointerEnter={()=>pause(true)} onPointerLeave={event=>pause(event.currentTarget.matches(':focus-within'))}
  onFocus={()=>pause(true)} onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))pause(event.currentTarget.matches(':hover'));}}>
  <span className="covo-notice-glyph" aria-hidden="true"><Icon size={17}/></span>
  {notice.open?<button type="button" className="covo-notice-main" onClick={()=>{notice.open?.();exit(true)}}>
   <strong>{notice.text}</strong><span>{notice.detail}</span>
  </button>:<p className="covo-notice-main">{notice.text}</p>}
  <button type="button" className="covo-icon covo-notice-close" aria-label="通知を閉じる" onClick={()=>exit(true)}><X size={16}/></button>
  {notice.kind==='message'&&<span className="covo-notice-meter" aria-hidden="true"/>}
 </article>;
}

export function AppNotifications({state,dispatch,account,systemMessages,clearSystemMessages}:{state?:CovoState;dispatch?:(action:CovoAction)=>void;account?:string;systemMessages?:string[];clearSystemMessages?:()=>void}){
 const [items,setItems]=useState<Notice[]>([]);
 const [announcement,announce]=useState('');

 const uid=state?.currentUserId??account??'';
 const reduceMotion=state?.appSettings.reduceMotion??false;

 const remove=useCallback((id:string)=>setItems(rows=>rows.filter(row=>row.id!==id)),[]);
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
    return [{kind:'message',text:arrival.server?'サーバーの新着メッセージ':'ダイレクトメッセージ',
     detail:[server?.name??person?.displayName??arrival.title,channel?'#'+channel.name:undefined,arrival.count?arrival.count+'件の新着':undefined].filter(Boolean).join(' · '),
     open:()=>dispatch(arrival.server?{type:'SELECT_CHANNEL',serverId:arrival.server,channelId:arrival.room}:{type:'SELECT_HOME',subView:{threadId:arrival.room}})}];
   });
   if(notices.length)add(notices);
  };
  window.addEventListener('covo-foreground-message',receive);
  return ()=>window.removeEventListener('covo-foreground-message',receive);
 },[state,uid,add,dispatch]);
 return <>
  <div className="covo-notice-announcement" role="status" aria-atomic="true">{announcement}</div>
  <NoticeStack kind="system" items={items} remove={remove} reduceMotion={reduceMotion}/>
  <NoticeStack kind="message" items={items} remove={remove} reduceMotion={reduceMotion}/>
 </>;
}

function NoticeStack({kind,items,remove,reduceMotion}:{kind:Notice['kind'];items:Notice[];remove:(id:string)=>void;reduceMotion:boolean}){
 const bottom=kind==='message';
 const [fade,setFade]=useState(false);
 const region=useRef<HTMLDivElement>(null);
 const pinned=useRef(true);
 const positions=useRef(new Map<string,number>());
 const animations=useRef(new Map<string,Animation>());
 const updateFade=useCallback(()=>{
  const el=region.current;
  setFade(!!el&&(bottom?el.scrollTop:el.scrollHeight-el.scrollTop-el.clientHeight)>1);
 },[bottom]);
 const scroll=()=>{
  const el=region.current;
  if(el)pinned.current=bottom?el.scrollHeight-el.scrollTop-el.clientHeight<4:el.scrollTop<4;
  updateFade();
 };
 const rows=items.filter(item=>item.kind===kind);
 if(bottom)rows.reverse();
 useLayoutEffect(()=>{
  const box=region.current;
  if(!box){positions.current.clear();pinned.current=true;return;}
  if(pinned.current)box.scrollTop=bottom?box.scrollHeight:0;
  const zoom=box.offsetHeight?box.getBoundingClientRect().height/box.offsetHeight:1;
  const origin=box.getBoundingClientRect().top-box.scrollTop*zoom;
  const previous=positions.current,next=new Map<string,number>();
  const motion=!reduceMotion&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
  for(const el of box.querySelectorAll<HTMLElement>('[data-notice-id]')){
   const id=el.dataset.noticeId!,top=origin+el.offsetTop*zoom,from=previous.get(id);
   next.set(id,top);
   if(!pinned.current||!motion||from===undefined||Math.abs(from-top)<1)continue;
   const running=animations.current.get(id);
   const progress=running?.playState==='running'?el.getBoundingClientRect().top-top:0;
   const offset=from-top+progress;
   running?.cancel();
   const animation=el.animate([{transform:'translateY('+offset/zoom+'px)'},{transform:'none'}],{duration:190,easing:'cubic-bezier(.2,.75,.25,1)'});
   animations.current.set(id,animation);
   animation.onfinish=()=>{if(animations.current.get(id)===animation)animations.current.delete(id)};
  }
  for(const [id,animation] of animations.current){if(!next.has(id)||!motion){animation.cancel();animations.current.delete(id)}}
  positions.current=next;
  updateFade();
  const watcher=new ResizeObserver(updateFade);watcher.observe(box);
  return ()=>watcher.disconnect();
 },[bottom,items,reduceMotion,updateFade]);
 return rows.length>0&&<aside className={'covo-notice-stack covo-notice-'+kind} aria-label={bottom?'新着メッセージ通知':'システム通知'}>
   <div ref={region} className='covo-notice-scroll' data-fade={fade||undefined} tabIndex={0} onScroll={scroll}>
    {rows.map(item=><div key={item.id} data-notice-id={item.id}><Card notice={item} remove={remove}/></div>)}
   </div>
  </aside>;
}
