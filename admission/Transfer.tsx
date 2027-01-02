import React,{useLayoutEffect,useRef,useState} from 'react';

export type Progress=(fraction:number)=>void;
export function useTransfer(name:string){
 const [value,set]=useState<number>();
 const timer=useRef(0),frame=useRef(0),latest=useRef(0);
 function clear(){clearTimeout(timer.current);cancelAnimationFrame(frame.current);frame.current=0}
 useLayoutEffect(()=>{set(undefined);return clear},[]);
 function start(){clear();latest.current=0;set(0)}
 function update(fraction:number){
  latest.current=Math.max(latest.current,Math.min(99,Math.round(fraction*100)));
  if(!frame.current)frame.current=requestAnimationFrame(()=>{frame.current=0;set(latest.current)});
 }
 function finish(success:boolean){
  clear();
  if(!success){set(undefined);return}
  set(100);
  timer.current=window.setTimeout(()=>set(undefined),480);
 }
 const overlay=value===undefined?null:<div role="progressbar" aria-label={'ダウンロード '+name}
  aria-valuenow={value||undefined} className="cf-transfer" data-done={value===100}>
  <svg width="58" height="58" viewBox="0 0 60 60" aria-hidden="true">
   <circle cx="30" cy="30" r="26" opacity=".32"/>
   <circle cx="30" cy="30" r="26" pathLength="100" strokeDasharray="100" strokeDashoffset={100-(value||22)} className={!value?'cf-spin':undefined}/>
   {value===100?<path d="m20 30 7 7 13-14"/>:<path d="M30 19v18m-8-8 8 8 8-8m-18 13h20"/>}
  </svg>
 </div>;
 return {start,update,finish,overlay};
}
export function saveFile(file:Blob,name:string){
 const a=document.createElement('a');
 a.href=URL.createObjectURL(file.slice(0,file.size,'application/octet-stream'));a.download=name;
 document.body.appendChild(a);
 try{a.click()}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000)}
}
