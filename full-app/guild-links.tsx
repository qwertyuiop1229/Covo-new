import {useState,useEffect} from 'react';
import {Copy,RefreshCw,Link2} from 'lucide-react';
import type {CovoState,CovoAction} from '../src/state/covoReducer';
import {nextAction} from './actions';

type Link={sender:string;code:string;remaining:number;expires:number};
export function GuildLinks({room,uid,users,dispatch}:{room:string;uid:string;users:CovoState['users'];dispatch:(action:CovoAction)=>void}){
 const [rows,set]=useState<Link[]>(),[error,fail]=useState(false),[version,reload]=useState(0);
 useEffect(()=>{
  const controller=new AbortController();
  fail(false);set(undefined);
  void nextAction('guildLinks',{room},controller.signal,uid).then(data=>{
   if(!Array.isArray(data.rows))throw Error('links');
   if(!controller.signal.aborted)set(data.rows.filter((r:Link)=>r.expires>Date.now()));
  }).catch(()=>{if(!controller.signal.aborted)fail(true)});
  return ()=>controller.abort();
 },[room,uid,version]);
 useEffect(()=>{
  if(!rows?.length)return;
  const timer=setTimeout(()=>set(rows.filter(r=>r.expires>Date.now())),Math.min(...rows.map(r=>r.expires))-Date.now()+1);
  return ()=>clearTimeout(timer);
 },[rows]);
 return <section className="space-y-4">
  <header className="flex items-center justify-between"><h2 className="text-xl font-bold">招待リンク</h2>
   <button className="covo-secondary flex gap-2 items-center" disabled={!rows&&!error} onClick={()=>reload(n=>n+1)}><RefreshCw size={15}/>更新</button></header>
  <p className="text-sm text-[var(--dc-text-secondary)]">メンバーが作成した有効な共有リンクです。リンクを知っている人が参加できます。</p>
  {error?<p role="alert">招待を取得できませんでした。権限と接続を確認してください。</p>:!rows?<p role="status">読み込み中…</p>:!rows.length?<p>有効な招待リンクはありません。</p>:rows.map(r=>{
   const url=location.origin+'/?invite='+r.code+'#talk';
   const name=users[r.sender]?.displayName||r.sender;
   return <article key={r.code} className="space-y-2 rounded-xl border border-[var(--dc-border)] p-4">
    <div className="flex items-center gap-2 font-semibold"><Link2 size={16}/>作成者　{name}{r.sender===uid?'（自分）':''}</div>
    <div className="flex items-center gap-2"><input className="min-w-0 flex-1 rounded-lg bg-[var(--dc-bg-canvas)] p-2" aria-label={name+'の招待URL'} readOnly value={url} onFocus={e=>e.currentTarget.select()}/>
     <button className="covo-secondary flex items-center gap-2" onClick={async()=>{
      try{await navigator.clipboard.writeText(url);dispatch({type:'SHOW_TOAST',message:'招待リンクをコピーしました。'})}
      catch{dispatch({type:'SHOW_TOAST',message:'URLを選択してコピーしてください。'})}
     }}><Copy size={16}/>コピー</button></div>
    <p className="text-xs text-[var(--dc-text-secondary)]">残り{r.remaining}回 ・ {new Date(r.expires).toLocaleString('ja-JP')}まで</p>
   </article>;
  })}
 </section>;
}
