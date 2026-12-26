import {createContext} from "react";

export const FriendsLoadingContext=createContext(false);

export function SkeletonBlock({width,height=12,round=false}:{width:string|number;height?:number;round?:boolean}) {
  return <span className="covo-skeleton-block" aria-hidden="true" style={{display:"block",width,height,maxWidth:"100%",flexShrink:0,borderRadius:round?"50%":6,background:"var(--dc-bg-elevated, #383b42)"}}/>;
}

export function LoadingRows({label,count=4,avatar=false}:{label:string;count?:number;avatar?:boolean}) {
  return <div role="status" aria-label={label} className="covo-chat-loading-rows">
    {Array.from({length:count},(_,row)=><div className="covo-skeleton-list-row" key={row}>
      {avatar&&<SkeletonBlock width={36} height={36} round/>}
      <div className="covo-skeleton-copy"><SkeletonBlock width={row%2?82:110}/><SkeletonBlock width={row%2?56:68} height={9}/></div>
      {avatar&&[1,2,3].map(n=><SkeletonBlock key={n} width={32} height={32} round/>)}
    </div>)}
  </div>;
}
