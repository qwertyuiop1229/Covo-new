import React from 'react';
import {AvatarWithStatus} from '../src/components/AvatarWithStatus';
import type {AppSettings,User} from '../src/types/covo';
import {getMessageGroupSpacing} from '../src/data/defaultAppSettings';

// Use the timeline's row structure and styles without registering fake messages,
// observers, profile actions, receipts or attachment listeners.
export function DisplayStudio({state,me,peer}:{state:{fontSize:number;appSettings:AppSettings};me:User;peer:User}){
 const bubbles=state.appSettings.bubbleMessageMode,compact=state.appSettings.compactMessageMode;
 const gap=getMessageGroupSpacing(state.appSettings);
 return <div className="covo-settings-chat-preview covo-thread-surface rounded-xl border p-4"
  aria-label="メッセージ表示のプレビュー" data-layout={bubbles?'bubbles':compact?'compact':'standard'}
  data-bubbles={bubbles||undefined} data-compact-messages={compact||undefined} data-server-thread=""
  style={{backgroundColor:'var(--dc-bg-canvas)',borderColor:'var(--dc-border-strong)',
   '--covo-message-font':state.fontSize+'px','--covo-message-gap':gap+'px'} as React.CSSProperties}>
  {[peer,me].map((user,i)=>{
   const time=i?'04:16':'04:15';
   return <article key={i} data-thread-row="" data-mine={!!i}
    className={'covo-message min-w-0'+(i?' covo-settings-preview-own':'')} style={{marginTop:i?gap:0}}>
    <span className="covo-thread-avatar"><AvatarWithStatus user={user} size={Math.round(state.fontSize*32/15)} showStatus={false}/></span>
    <div className="min-w-0 flex-1">
     <header className="covo-message-heading"><span className="covo-message-author text-sm font-semibold">{user.displayName}</span>{!bubbles&&<time>{time}</time>}</header>
     <div className="covo-receipted-content">
      <div><p className="covo-message-body whitespace-pre-wrap break-words">{i?'テーマや文字サイズの変更をここで確認できます ✨':'今日の予定、確認しました！'}</p></div>
      <div className="covo-thread-meta">{bubbles&&<time>{time}</time>}</div>
     </div>
    </div>
   </article>
  })}
 </div>
}
