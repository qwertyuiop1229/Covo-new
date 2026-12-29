import {useState} from 'react';
import type {Channel,Server} from '../src/types/covo';
import type {CovoAction} from '../src/state/covoReducer';

type Props={
 server:Server;
 channel:Channel;
 canPost:boolean;
 onBack?:()=>void;
 dispatch:(a:CovoAction)=>void;
 create:(name:string,done:(ok:boolean)=>void)=>void;
};
export function ForumView({server,channel,canPost,onBack,dispatch,create}:Props){
 const [title,setTitle]=useState('');
 const [filter,setFilter]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const topics=server.channels.filter(item=>item.parentId===channel.id);
 const matching=topics.filter(topic=>topic.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
 return <main className="flex min-w-0 flex-1 flex-col overflow-y-auto px-4 py-5">
  <div className="mx-auto w-full max-w-3xl space-y-4">
   {onBack&&<button type="button" className="covo-secondary" onClick={onBack}>一覧に戻る</button>}
   <header className="space-y-1">
    <h1 className="break-words text-xl font-bold">{channel.name}</h1>
    {channel.topic&&<section className="covo-section"><h2 className="font-semibold">投稿ガイド</h2><p className="whitespace-pre-wrap break-words text-sm text-[var(--dc-text-secondary)]">{channel.topic}</p></section>}
   </header>
   {canPost&&<form className="covo-section grid gap-2" onSubmit={event=>{
    event.preventDefault();
    if(busy||!title.trim())return;
    setBusy(true);setError('');
    create(title.trim(),ok=>{setBusy(false);if(!ok)setError('トピックを作成できませんでした。参加状況とチャンネルの上限を確認してください。')});
   }}>
    <label htmlFor="forum-topic-name" className="font-semibold">トピック名</label>
    <input className="covo-field" id="forum-topic-name" value={title} onChange={event=>setTitle(event.target.value)} maxLength={40} required disabled={busy}/>
    <button type="submit" className="covo-primary justify-self-start" disabled={busy||!title.trim()}>トピックを作成</button>
    {error&&<p role="alert">{error}</p>}
   </form>}
   <section aria-label="トピック一覧" className="grid gap-2">
    <label className="covo-channel-form-field">トピックを検索<input className="covo-field" type="search" value={filter} onChange={event=>setFilter(event.target.value)} placeholder="トピック名で絞り込む"/></label>
    {topics.length===0&&<p className="text-sm text-[var(--dc-text-secondary)]">トピックはまだありません。</p>}
    {!!topics.length&&!matching.length&&<p role="status">該当するトピックはありません。</p>}
    {matching.map(topic=><button type="button" key={topic.id} className="covo-section w-full break-words text-start font-semibold" onClick={()=>dispatch({type:'SELECT_CHANNEL',serverId:server.id,channelId:topic.id})}>{topic.name}</button>)}
   </section>
  </div>
 </main>;
}
