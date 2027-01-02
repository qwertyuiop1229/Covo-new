import React,{useLayoutEffect,useRef,useState} from 'react';
import {Play,Pause,Volume2,VolumeX,Maximize,Minimize,LoaderCircle} from 'lucide-react';

export function useApplePlayer(){
 return /iPhone|iPad|iPod|Macintosh|Mac OS X/.test(navigator.userAgent)||/^Mac/.test(navigator.platform);
}
function track(fraction:number){
 const fill=Math.min(1,Math.max(0,fraction))*100+'%';
 return {background:`linear-gradient(to right,currentColor ${fill},color-mix(in srgb,currentColor 32%,transparent) ${fill}) center/100% 4px no-repeat`};
}
function clock(seconds:number){
 const n=Number.isFinite(seconds)?Math.floor(seconds):0;
 return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
}
export function MediaPlayer({name,src,cover,seconds,video,loading,playOnLoad,download,load,unsupported,remember,position}:{
 name:string;src:string;cover:string;seconds?:number;video:boolean;loading:boolean;playOnLoad:boolean;
 download:React.ReactNode;load:()=>void;unsupported:()=>void;remember:(n:number)=>void;position:number
}){
 const apple=useApplePlayer(),host=useRef<HTMLDivElement>(null);
 const media=useRef<HTMLMediaElement|null>(null);
 const [playing,setPlaying]=useState(false),[waiting,wait]=useState(false);
 const [time,seek]=useState(position),[duration,length]=useState(Number.isFinite(seconds)&&seconds!>0?seconds!:0);
 const [volume,setVolume]=useState(1),[full,expand]=useState(false),[quiet,hide]=useState(false);
 const [problem,report]=useState('');
 const idle=useRef<number>(0);
 function wake(){
  clearTimeout(idle.current);hide(false);
  if(video)idle.current=window.setTimeout(()=>{if(media.current&&!media.current.paused)hide(true)},2400);
 }
 useLayoutEffect(()=>{
  const node=host.current!,player=media.current;
  if(src&&playOnLoad&&player)void player.play().catch(()=>{setPlaying(false);wait(false)});
  const root=node.getRootNode() as Document|ShadowRoot;
  const sync=()=>{expand(root.fullscreenElement===node);wake()};
  const stop=()=>{if(document.hidden)player?.pause()};
  document.addEventListener('fullscreenchange',sync);
  document.addEventListener('visibilitychange',stop);
  return ()=>{
   document.removeEventListener('fullscreenchange',sync);
   document.removeEventListener('visibilitychange',stop);
   clearTimeout(idle.current);
   if(src&&player){if(player.readyState)remember(player.ended?0:player.currentTime);player.pause()}
   if(root.fullscreenElement===node)void document.exitFullscreen().catch(()=>{});
  };
 },[src]);
 function screen(){
  const node=host.current!;
  const action=(node.getRootNode() as ShadowRoot|Document).fullscreenElement===node?
   document.exitFullscreen():node.requestFullscreen?.();
  if(!action){report('全画面表示を利用できません');return}
  void action.catch(()=>report('全画面表示を利用できません'));
 }
 function toggle(){
  wake();
  const el=media.current;
  if(!src||!el){load();return}
  if(el.paused)void el.play().catch(()=>wait(false));
  else el.pause();
 }
 function jump(value:number){
  if(!media.current||!duration)return;
  media.current.currentTime=Math.min(duration,Math.max(0,value));seek(media.current.currentTime);wake();
 }
 const attrs={
  src:src||undefined,controls:apple,preload:cover?'metadata':'auto',ref:(el:HTMLMediaElement|null)=>{media.current=el},
  onLoadedMetadata:(e:React.SyntheticEvent<HTMLMediaElement>)=>{
   const el=e.currentTarget;
   if(Number.isFinite(el.duration))length(el.duration);
   if(position>0&&position<el.duration)el.currentTime=position;
   el.volume=volume;
  },
  onDurationChange:(e:React.SyntheticEvent<HTMLMediaElement>)=>{if(Number.isFinite(e.currentTarget.duration))length(e.currentTarget.duration)},
  onPlay:()=>setPlaying(true),onPlaying:()=>{wait(false);wake()},
  onPause:()=>{setPlaying(false);wait(false);hide(false)},
  onTimeUpdate:(e:React.SyntheticEvent<HTMLMediaElement>)=>{const n=e.currentTarget.currentTime;if(e.currentTarget.readyState){seek(n);remember(e.currentTarget.ended?0:n)}},
  onWaiting:()=>wait(true),onCanPlay:()=>wait(false),onError:()=>{if(src)unsupported()},
  onEnded:()=>{remember(0);setPlaying(false);hide(false)}
 };
 const label='プレビュー '+name;
 const busy=loading||waiting;
 const focus=video&&!apple;
 return <div className={video?'cf-film':'cf-audio'} ref={host} data-native={apple} data-quiet={quiet&&playing&&!busy}
   tabIndex={focus?0:undefined} onPointerMove={focus?wake:undefined} onFocus={focus?wake:undefined}
   onKeyDown={e=>{
    if(apple||e.target!==e.currentTarget)return;
    if(e.key===' ')toggle();
    else if(e.key==='ArrowLeft')jump(time-5);
    else if(e.key==='ArrowRight')jump(time+5);
    else if(video&&e.key.toLowerCase()==='f')screen();
    else return;
    e.preventDefault();e.stopPropagation();
   }}>
  {video?<video {...attrs} playsInline poster={cover||undefined}
    aria-label={apple?label:name} onClick={apple?undefined:toggle} onDoubleClick={apple?undefined:screen}/>:
    <audio {...attrs} />}
  {!apple&&<>
   {video&&<div className="cf-film-title"><strong dir="auto">{name}</strong>{download}</div>}
   {video&&(!playing||busy)&&<button className="cf-play" type="button" disabled={busy} aria-label={label} onClick={toggle}>
    {busy?<LoaderCircle className="cf-spin"/>:<Play fill="currentColor" strokeWidth={0} size={32}/>}
   </button>}
   {video&&!src&&duration>0&&<span className="cf-duration">{clock(duration)}</span>}
   {src&&<div className="cf-tools" onPointerDown={e=>e.stopPropagation()}>
    {(!video||playing)&&<button type="button" aria-label={playing?'一時停止':'再生'} onClick={toggle}>{playing?<Pause fill="currentColor"/>:<Play fill="currentColor"/>}</button>}
    <span>{clock(time)} / {clock(duration)}</span>
    <input aria-label="再生位置" type="range" style={track(duration?time/duration:0)} step=".1" min="0" max={duration||1} value={Math.min(time,duration)} disabled={!duration}
     onChange={e=>jump(+e.target.value)}/>
    <button type="button" aria-label={volume?'ミュート':'音を出す'} onClick={()=>{
     const el=media.current!;el.muted=!el.muted;if(!el.muted&&!el.volume)el.volume=1;setVolume(el.muted?0:el.volume);
    }}>{volume?<Volume2/>:<VolumeX/>}</button>
    <input aria-label="音量" type="range" style={track(volume)} step=".01" min="0" max="1" value={volume} onChange={e=>{
     const el=media.current!;el.muted=false;el.volume=+e.target.value;setVolume(el.volume);
    }}/>
    {video&&<button type="button" aria-label={full?'全画面を終了':'全画面表示'} onClick={screen}>{full?<Minimize/>:<Maximize/>}</button>}
   </div>}
   {problem&&<span className="cf-duration" role="status">{problem}</span>}
  </>}
 </div>
}
