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

export function useThreadDay(scroll:RefObject<HTMLDivElement|null>){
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
 const [label,setLabel]=useState('');
 const [visible,show]=useState(false);
 const chip=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  show(false);
  const viewport=scroll.current;
  if(!viewport)return;
  let frame=0,timer=0;
  let lastScrollTop=Math.max(0,viewport.scrollTop);
  let scrollIntentUntil=0;
  let docked:Element|null=null;
  const undock=()=>{docked?.removeAttribute('data-day-docked');docked=null};
  const update=()=>{
   frame=0;
   undock();
   const pinTop=viewport.getBoundingClientRect().top+6;
   const rows=Array.from(viewport.querySelectorAll<HTMLElement>('[data-message-day]'));
   let index=rows.findIndex(el=>el.getBoundingClientRect().bottom>pinTop);
   const marker=(index:number)=>rows[index]?.querySelector('.covo-day-divider span')?.getBoundingClientRect();
   const divider=marker(index);
   if(divider&&divider.top>pinTop){
    if(index===0){show(false);return}
    index--;
   }
   const day=rows[index]?.dataset.messageDay;
   if(!day){show(false);return}
   const currentMarker=marker(index);
   if(currentMarker&&currentMarker.top<=pinTop&&currentMarker.bottom>pinTop){
    docked=rows[index].querySelector('.covo-day-divider span');
    docked?.setAttribute('data-day-docked','');
   }
   const upcoming=rows.findIndex((row,i)=>i>index&&row.dataset.messageDay!==day);
   const next=marker(upcoming);
   // The in-flow date pushes the previous pill under the header and takes
   // over at the same position, with no independent animation to catch up.
   const offset=next?Math.min(0,next.top-pinTop-next.height*1.6):0;
   chip.current?.style.setProperty('--covo-day-offset',offset+'px');
   setLabel(dayLabel(day));
   show(true);
   window.clearTimeout(timer);
   timer=window.setTimeout(()=>{undock();show(false)},800);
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
   if(!frame)frame=requestAnimationFrame(update);
  };
  viewport.addEventListener('scroll',schedule,{passive:true});
  for(const event of ['wheel','touchmove','pointerdown'])viewport.addEventListener(event,markScrollIntent,{passive:true});
  viewport.addEventListener('keydown',scrollKey);
  return ()=>{
   undock();
   viewport.removeEventListener('scroll',schedule);
   for(const event of ['wheel','touchmove','pointerdown'])viewport.removeEventListener(event,markScrollIntent);
   viewport.removeEventListener('keydown',scrollKey);
   cancelAnimationFrame(frame);
   window.clearTimeout(timer);
  };
 },[scroll,today]);
 return {label,visible,chip};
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
