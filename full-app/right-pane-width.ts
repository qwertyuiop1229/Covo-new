import {useRef,useState, type KeyboardEvent, type PointerEvent} from 'react';

export function useRightPaneWidth(key:string, initial:number, min:number, max:number){
 const limit=(width:number)=>Math.min(max,Math.max(min,Math.round(width)));
 const [width,setWidth]=useState(()=>{
  try{
   const saved=Number(localStorage.getItem(key));
   return Number.isFinite(saved)&&saved>0?limit(saved):initial;
  }catch{return initial}
 });
 const latest=useRef(width);
 const drag=useRef<{id:number;x:number;width:number;scale:number}>(null);
 const [dragging,setDragging]=useState(false);
 const save=()=>{
  try{localStorage.setItem(key,String(latest.current))}catch{}
 };
 const change=(next:number)=>{
  latest.current=limit(next);
  setWidth(latest.current);
 };
 const separator={
  role:'separator' as const,
  tabIndex:0,
  'aria-orientation':'vertical' as const,
  'aria-valuemin':min,
  'aria-valuemax':max,
  'aria-valuenow':width,
  'data-dragging':dragging||undefined,
  onKeyDown(event:KeyboardEvent<HTMLDivElement>){
   const next=event.key==='Home'?min:event.key==='End'?max:
    event.key==='ArrowLeft'?latest.current+12:event.key==='ArrowRight'?latest.current-12:undefined;
   if(next===undefined)return;
   event.preventDefault();
   change(next);
   save();
  },
  onPointerDown(event:PointerEvent<HTMLDivElement>){
   if(!event.isPrimary||event.button!==0||drag.current)return;
   const handle=event.currentTarget;
   const scale=handle.getBoundingClientRect().width/handle.offsetWidth||1;
   handle.setPointerCapture(event.pointerId);
   drag.current={id:event.pointerId,x:event.clientX,width:latest.current,scale};
   setDragging(true);
  },
  onPointerMove(event:PointerEvent<HTMLDivElement>){
   const start=drag.current;
   if(start?.id===event.pointerId)change(start.width+(start.x-event.clientX)/start.scale);
  },
  onLostPointerCapture(event:PointerEvent<HTMLDivElement>){
   if(drag.current?.id!==event.pointerId)return;
   drag.current=null;
   setDragging(false);
   save();
  }
 };
 return {width,separator};
}
