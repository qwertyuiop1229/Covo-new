import React,{useLayoutEffect,useRef,useState} from 'react';

export function useApplePlayer(){
 return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(navigator.userAgent)||/^Mac/.test(navigator.platform);
}

export function MediaPlayer({name,src,cover,video,loading,playOnLoad,download,load,unsupported,remember,position,progress}:{
 name:string;src:string;cover:string;video:boolean;loading:boolean;playOnLoad:boolean;
 download:React.ReactNode;load:()=>void;unsupported:()=>void;remember:(n:number)=>void;position:number;progress?:React.ReactNode
}){
 const apple=useApplePlayer(),host=useRef<HTMLDivElement>(null);
 const media=useRef<HTMLMediaElement|null>(null),layer=useRef<HTMLDivElement>(null);
 const [quiet,hide]=useState(false);
 const idle=useRef<number>(0);
 const point=useRef<{x:number;y:number}|null>(null);
 const [fade,setFade]=useState<{left:number;top:number}|null>(null);
 function wake(){
  if(apple||!video)return;
  clearTimeout(idle.current);
  hide(false);
  setFade(null);
  idle.current=window.setTimeout(()=>{
   const p=point.current,rect=layer.current?.getBoundingClientRect();
   if(p&&rect&&p.x>=rect.left&&p.x<rect.right&&p.y>=rect.top&&p.y<rect.bottom-60){
    setFade({left:p.x-rect.left,top:p.y-rect.top});
   }
   hide(true);
  },2600);
 }
 useLayoutEffect(()=>{
  const node=host.current!,player=media.current!,top=layer.current;
  const root=node.getRootNode() as Document|ShadowRoot;
  // Native fullscreen places only the video in the top layer.
  const sync=()=>{
   if(!top||!top.showPopover)return;
   if(root.fullscreenElement===player){
    top.setAttribute('popover','manual');
    if(!top.matches(':popover-open'))top.showPopover();
   }else{
    if(top.matches(':popover-open'))top.hidePopover();
    top.removeAttribute('popover');
   }
   wake();
  };
  sync();
  if(src&&playOnLoad)void player.play().catch(()=>{});
  const stop=()=>{if(document.hidden)player.pause()};
  // Some engines paint the popover above native fullscreen but hit-test the video.
  const routeSave=(event:MouseEvent)=>{
   if(!top||root.fullscreenElement!==player||event.target!==player)return;
   const button=top.querySelector<HTMLButtonElement>('button');
   if(!button||getComputedStyle(button).visibility!=='visible')return;
   const rect=button.getBoundingClientRect();
   if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)return;
   event.preventDefault();event.stopPropagation();wake();
   if(event.type==='click')button.click();
  };
  const events=['mousedown','mouseup','click','dblclick'] as const;
  for(const type of events)node.addEventListener(type,routeSave,true);
  document.addEventListener('fullscreenchange',sync);
  document.addEventListener('visibilitychange',stop);
  return ()=>{
   for(const type of events)node.removeEventListener(type,routeSave,true);
   document.removeEventListener('fullscreenchange',sync);
   document.removeEventListener('visibilitychange',stop);
   clearTimeout(idle.current);
   if(src&&player.readyState)remember(player.ended?0:player.currentTime);
   player.pause();
   if(top?.hasAttribute('popover'))top.removeAttribute('popover');
   if(root.fullscreenElement===player)void document.exitFullscreen().catch(()=>{});
  };
 },[src]);
 const attrs={
  src:src||undefined,controls:true,preload:cover?'metadata':'auto',ref:(el:HTMLMediaElement|null)=>{media.current=el},
  onLoadedMetadata:(e:React.SyntheticEvent<HTMLMediaElement>)=>{
   const el=e.currentTarget;
   if(position>0&&position<el.duration)el.currentTime=position;
  },
  onTimeUpdate:(e:React.SyntheticEvent<HTMLMediaElement>)=>{
   const el=e.currentTarget;if(el.readyState)remember(el.ended?0:el.currentTime);
  },
  onError:()=>{if(src)unsupported()}
 };
 const label='プレビュー '+name;
 return <div className={video?'cf-film':'cf-audio'} ref={host} data-native={apple} data-quiet={quiet}
   onPointerMove={e=>{
    point.current=e.pointerType==='mouse'?{x:e.clientX,y:e.clientY}:null;
    wake();
   }} onPointerLeave={()=>{point.current=null;setFade(null)}} onPointerDown={wake} onFocus={wake}>
  {video?<video {...attrs} playsInline poster={cover||undefined} aria-label={label}/>:<audio {...attrs} aria-label={name}/>}
  {video&&!apple&&<>
   {!src&&<button className="cf-fetch" type="button" aria-label={label} disabled={loading} onClick={load}/>}
   <div ref={layer} className="cf-layer">
    <div className="cf-film-title"><strong dir="auto" title={name}>{name}</strong>{download}</div>
    {fade&&<svg className="cf-cursor" style={fade} width="16" height="22" viewBox="0 0 16 22" aria-hidden="true">
     <path d="M1 1v16l4-4 3 8 3-1.4L8 12h6Z" fill="white" stroke="black" strokeLinejoin="round"/>
    </svg>}
    {progress}
   </div>
  </>}
  {video&&apple&&progress}
 </div>
}
