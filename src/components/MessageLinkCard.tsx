import {useEffect,useRef,useState} from 'react';
import {ArrowUpRight, Globe, Image as Picture, Play} from 'lucide-react';
import {publicCard,type LinkInfo,type FetchCard} from '../security/linkCard';

export function MessageLinkCard({href,load}:{href:URL;load?:FetchCard}){
 const source=publicCard(href.href);
 const [info,set]=useState<LinkInfo>(),[busy,wait]=useState(false);
 const task=useRef<AbortController|null>(null);
 useEffect(()=>()=>{task.current?.abort()},[]);
 const host=href.host.replace(/^www\./,'');
 const video=!!source?.id;
 async function request(){
  if(!load||!source||task.current)return;
  const controller=new AbortController();
  task.current=controller;wait(true);
  const timeout=setTimeout(()=>controller.abort(),9000);
  try{
   const result=await load(source.url,controller.signal);
   if(!controller.signal.aborted)set(result);
  }catch{set({})}
  finally{clearTimeout(timeout);task.current=null;wait(false)}
 }
 const title=info?.title||(video?(href.pathname.startsWith('/shorts/')?'YouTube Shorts':'YouTube'):host);
 const subtitle=info?.description||(title===host?href.pathname==='/'?'ウェブサイト':href.pathname:host);
 return <div className="covo-link-card" data-video={video||undefined}>
  <a href={href.href} rel="noopener noreferrer" target="_blank" referrerPolicy="no-referrer" dir="ltr">
   <div className="covo-link-art">
    {info?.image?<img alt="" src={info.image} onError={()=>set({...info,image:undefined})}/>:video?<Play size={23} fill="currentColor"/>:<Globe size={24}/>}
   </div>
   <div className="covo-link-copy">
    {title!==host&&<span className="covo-link-domain">{host}</span>}<strong dir="auto">{title}</strong>{subtitle!==host&&<span dir="auto">{subtitle}</span>}
    <ArrowUpRight size={15} aria-hidden="true"/>
   </div>
  </a>
  {source&&load&&!info?.image&&<button type="button" disabled={busy} onClick={request}
    title="Covo経由でリンク先から画像と説明を取得します">
    <Picture size={14}/>{busy?'取得中…':info?'再試行':'サムネイルを取得'}</button>}
  {info&&!info.image&&!busy&&<small>画像を取得できませんでした</small>}
 </div>;
}
