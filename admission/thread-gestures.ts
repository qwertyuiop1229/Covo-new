import {useEffect,useRef,useState,type PointerEvent,type RefObject} from 'react';

const dayFormat=new Intl.DateTimeFormat('ja-JP',{month:'numeric',day:'numeric',weekday:'short'});
const minuteFormat=new Intl.DateTimeFormat('ja-JP',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function date(posted?:number){
 return posted&&Number.isFinite(posted)&&posted<1e12?new Date(posted*1000):undefined;
}
export function messageDay(posted?:number){
 const value=date(posted);
 return value?[value.getFullYear(),value.getMonth()+1,value.getDate()].join('-'):'';
}
export function dayLabel(day:string){
 const [year,month,number]=day.split('-').map(Number);
 const value=new Date(year,month-1,number);
 const today=new Date();
 if(value.toDateString()===today.toDateString())return '今日';
 today.setDate(today.getDate()-1);
 if(value.toDateString()===today.toDateString())return '昨日';
 return dayFormat.format(value);
}
export function messageTime(posted?:number){
 const value=date(posted);
 return value?minuteFormat.format(value):'';
}

export function useThreadDay(scroll:RefObject<HTMLDivElement|null>,room:string){
 const [today,setToday]=useState(()=>new Date().toDateString());
 useEffect(()=>{
  let midnight=0;
  const refresh=()=>{
   window.clearTimeout(midnight);
   if(document.hidden)return;
   const now=new Date(),next=new Date(now);
   next.setHours(24,0,0,0);
   setToday(now.toDateString());
   midnight=window.setTimeout(refresh,next.getTime()-now.getTime());
  };
  refresh();
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('pageshow',refresh);
  return ()=>{
   window.clearTimeout(midnight);
   document.removeEventListener('visibilitychange',refresh);
   window.removeEventListener('pageshow',refresh);
  };
 },[]);
 const chip=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const viewport=scroll.current,header=chip.current;
  const pill=header?.querySelector('span');
  if(!viewport||!header||!pill)return;
  let timer=0;
  let lastScrollTop=Math.max(0,viewport.scrollTop);
  let scrollIntentUntil=0;
  let docked:Element|null=null;
  const dock=(marker:Element|null)=>{
   if(marker===docked)return;
   docked?.removeAttribute('data-day-docked');
   docked=marker;
   docked?.setAttribute('data-day-docked','');
  };
  const hide=()=>{
   if(docked)header.setAttribute('data-day-handoff','');
   header.removeAttribute('data-visible');
   dock(null);
  };
  const update=()=>{
   window.clearTimeout(timer);
   const viewportRect=viewport.getBoundingClientRect();
   const anchor=header.getBoundingClientRect();
   const pinTop=anchor.top;
   const rows=Array.from(viewport.querySelectorAll<HTMLElement>('[data-message-day]'));
   let index=rows.findIndex(el=>el.getBoundingClientRect().bottom>pinTop);
   const marker=(index:number)=>rows[index]?.querySelector('.covo-day-divider span');
   if((marker(index)?.getBoundingClientRect().top??-Infinity)>pinTop)index--;
   const day=rows[index]?.dataset.messageDay;
   if(!day){hide();return}
   let firstOfDay=index;
   while(firstOfDay>0&&rows[firstOfDay-1].dataset.messageDay===day)firstOfDay--;
   const current=marker(firstOfDay);
   const currentBounds=current?.getBoundingClientRect();
   const upcoming=rows.findIndex((row,i)=>i>index&&row.dataset.messageDay!==day);
   const next=marker(upcoming)?.getBoundingClientRect();
   // Align with the actual divider inside the message list and its padding.
   const dividerBounds=next??currentBounds;
   const center=dividerBounds?(dividerBounds.left+dividerBounds.right)/2:
    viewportRect.left+viewport.clientLeft+viewport.clientWidth/2;
   const centerShift=center-(anchor.left+anchor.right)/2;
   // The recording shows a 50px pitch for a 35px pill during the push.
   const pitch=next?next.height*50/35:0;
   const offset=next?Math.min(0,next.top-pinTop-pitch):0;
   header.style.setProperty('--covo-day-center-shift',centerShift+'px');
   header.style.setProperty('--covo-day-offset',offset+'px');
   const label=dayLabel(day);
   if(pill.textContent!==label)pill.textContent=label;
   dock(currentBounds&&currentBounds.bottom>pinTop?current:null);
   header.toggleAttribute('data-day-handoff',!!docked);
   header.setAttribute('data-visible','');
   timer=window.setTimeout(hide,350);
  };
  const markScrollIntent=()=>{scrollIntentUntil=performance.now()+700};
  const scrollKey=(event:KeyboardEvent)=>{
   if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key))markScrollIntent();
  };
  const schedule=()=>{
   const top=Math.max(0,Math.min(viewport.scrollTop,viewport.scrollHeight-viewport.clientHeight));
   if(Math.abs(top-lastScrollTop)<1)return;
   lastScrollTop=top;
   const now=performance.now();
   if(now>scrollIntentUntil)return;
   scrollIntentUntil=Math.max(scrollIntentUntil,now+250);
   // Scroll events run before paint. An extra frame leaves the old date behind.
   update();
  };
  viewport.addEventListener('scroll',schedule,{passive:true});
  for(const event of ['wheel','touchmove','pointerdown'])viewport.addEventListener(event,markScrollIntent,{passive:true});
  viewport.addEventListener('keydown',scrollKey);
  return ()=>{
   hide();
   viewport.removeEventListener('scroll',schedule);
   for(const event of ['wheel','touchmove','pointerdown'])viewport.removeEventListener(event,markScrollIntent);
   viewport.removeEventListener('keydown',scrollKey);
   window.clearTimeout(timer);
  };
 },[scroll,today,room]);
 return chip;
}

type Swipe={id:number;row:HTMLElement;x:number;y:number;accepted:boolean;distance:number};
export function useSwipeReply(reply:(id:string)=>void,enabled:boolean){
 const gesture=useRef<Swipe|null>(null);
 const mouseRow=useRef<HTMLElement|null>(null);
 const replyRow=(target:EventTarget|null)=>target instanceof Element&&!target.closest('button,a,input,textarea,video,audio,dialog,[role="button"]')
  ?target.closest<HTMLElement>('[data-reply-id]'):null;
 const release=(event:PointerEvent<HTMLDivElement>,commit:boolean)=>{
  const g=gesture.current;
  if(!g||g.id!==event.pointerId)return;
  gesture.current=null;
  g.row.removeAttribute('data-swiping');
  g.row.removeAttribute('data-swipe-right');
  g.row.style.removeProperty('--covo-swipe-x');
  g.row.style.removeProperty('--covo-swipe-travel');
  if(g.accepted&&commit&&Math.abs(g.distance)>=58&&enabled&&g.row.dataset.replyId)reply(g.row.dataset.replyId);
 };
 return {
  onDoubleClick:(event:React.MouseEvent<HTMLDivElement>)=>{
   const row=replyRow(event.target);
   if(enabled&&row===mouseRow.current&&row?.dataset.replyId)reply(row.dataset.replyId);
  },
  onPointerDown:(event:PointerEvent<HTMLDivElement>)=>{
   const row=replyRow(event.target);
   mouseRow.current=event.pointerType==='mouse'&&event.button===0?row:null;
   if(!enabled||!event.isPrimary||event.pointerType!=='touch'||event.clientX<48||event.clientX>window.innerWidth-32)return;
   if(row)gesture.current={id:event.pointerId,row,x:event.clientX,y:event.clientY,accepted:false,distance:0};
  },
  onPointerMove:(event:PointerEvent<HTMLDivElement>)=>{
   const g=gesture.current;
   if(!g||event.pointerId!==g.id)return;
   const dx=event.clientX-g.x,dy=event.clientY-g.y;
   if(!g.accepted){
    if(Math.abs(dy)>9&&Math.abs(dy)>=Math.abs(dx)){release(event,false);return}
    if(Math.abs(dx)<12||Math.abs(dx)<Math.abs(dy)*1.25)return;
    g.accepted=true;
    event.currentTarget.setPointerCapture?.(g.id);
   }
   g.distance=dx;
   g.row.dataset.swiping=Math.abs(dx)>=58?'ready':'moving';
   g.row.toggleAttribute('data-swipe-right',dx>0);
   const travel=Math.min(84,Math.abs(dx)*.86);
   g.row.style.setProperty('--covo-swipe-x',Math.sign(dx)*travel+'px');
   g.row.style.setProperty('--covo-swipe-travel',travel+'px');
  },
  onPointerUp:(event:PointerEvent<HTMLDivElement>)=>release(event,true),
  onPointerCancel:(event:PointerEvent<HTMLDivElement>)=>release(event,false),
  onLostPointerCapture:(event:PointerEvent<HTMLDivElement>)=>{
   // The touch target loses its implicit capture when the scroller takes it.
   if(event.target===event.currentTarget)release(event,false);
  },
 };
}
