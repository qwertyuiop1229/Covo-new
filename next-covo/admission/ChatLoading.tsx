import {SkeletonBlock} from "../../src/components/LoadingSkeleton";

export function ChatLoading({bubbles=false,compact=false,readOnly=false}:{bubbles?:boolean;compact?:boolean;readOnly?:boolean}={}) {
  return (
    <section role="status" aria-label="メッセージを読み込んでいます" data-chat-skeleton=""
      data-bubbles={bubbles||undefined} data-compact={compact||undefined} className="covo-chat-skeleton covo-chat-loading-rows">
      <div aria-hidden="true" className="covo-chat-header covo-chat-skeleton-header flex h-12 items-center gap-2 px-3 md:px-4">
        <SkeletonBlock width={18} height={18}/><SkeletonBlock width={108} height={14}/>
        <div className="min-w-0 flex-1"/>
        {[1,2,3].map(n=><SkeletonBlock key={n} width={20} height={20}/>)}
      </div>
      <div aria-hidden="true" className="covo-chat-skeleton-history">
        {[56,36,71,28,46].map((width,i)=><div key={width} className="covo-chat-skeleton-message" data-own={i===1||i===4||undefined}>
          {!compact&&<SkeletonBlock width={32} height={32} round/>}
          <div className="covo-skeleton-copy">
            {!compact&&!bubbles&&<SkeletonBlock width={i%2?74:104} height={12}/>}
            <SkeletonBlock width={width+"%"} height={bubbles?33:14}/>
          </div>
        </div>)}
      </div>
      {!readOnly&&<div aria-hidden="true" className="covo-composer covo-chat-skeleton-composer mx-4 my-4 sm:mx-6">
        <SkeletonBlock width={20} height={20}/><div className="min-w-0 flex-1"><SkeletonBlock width="100%" height={32}/></div>
        <SkeletonBlock width={20} height={20}/><SkeletonBlock width={36} height={34}/>
      </div>}
    </section>
  );
}
