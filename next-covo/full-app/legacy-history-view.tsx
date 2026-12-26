import {useEffect,useRef,useState} from 'react';
import {Archive,X} from 'lucide-react';

export type LegacyRow={
 id:string;at:number;author:string|null;content:string;replyTo:string|null;
 files:{id:string;name:string;status:'ready'|'missing'|'expired'}[];
};
export type LegacyHistorySource={
 read:(signal:AbortSignal)=>Promise<LegacyRow[]>;
 download:(post:string,file:string,signal:AbortSignal)=>Promise<Blob>;
};
export function LegacyHistoryView({source}:{source:LegacyHistorySource}){
 const dialog=useRef<HTMLDialogElement>(null);
 const current=useRef<AbortController>(null);
 const [lines,setLines]=useState<LegacyRow[]>();
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 useEffect(()=>()=>current.current?.abort(),[]);
 function clear(){
  current.current?.abort();current.current=null;
  setLines(undefined);setBusy(false);setError('');
 }
 async function load(){
  clear();
  dialog.current?.showModal();
  const request=current.current=new AbortController();
  try{
   const rows=await source.read(request.signal);
   if(!request.signal.aborted)setLines(rows);
  }catch{if(!request.signal.aborted)setError('移行履歴を読み込めませんでした。')}
 }
 async function download(post:string,file:string,name:string){
  const active=current.current;
  if(!active||busy)return;
  setBusy(true);setError('');
  try{
   const blob=await source.download(post,file,active.signal);
   if(active.signal.aborted)return;
   const url=URL.createObjectURL(new Blob([blob],{type:'application/octet-stream'}));
   const anchor=document.createElement('a');
   anchor.href=url;anchor.download=name;anchor.click();
   window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch{if(!active.signal.aborted)setError('添付を取得できませんでした。期限か閲覧権限を確認してください。')}
  finally{if(!active.signal.aborted)setBusy(false)}
 }
 return <>
  <button type="button" className="covo-icon shrink-0" aria-label="移行した履歴" onClick={()=>void load()}><Archive size={18}/></button>
  <dialog ref={dialog} aria-label="移行した履歴" className="covo-surface m-auto max-h-[85dvh] w-[min(92vw,44rem)] overflow-y-auto rounded-2xl p-4 backdrop:bg-black/60" onClose={clear}>
   <header className="mb-4 flex items-center justify-between gap-3">
    <h2 className="font-semibold">移行した履歴</h2>
    <button type="button" aria-label="閉じる" className="covo-icon" onClick={()=>dialog.current?.close()}><X size={18}/></button>
   </header>
   {error&&<p role="alert">{error}</p>}
   {!lines&&!error&&<p role="status">履歴を読み込んでいます…</p>}
   {lines?.length===0&&<p>閲覧できる移行履歴はありません。</p>}
   <ol className="space-y-3">{lines?.map(row=><li className="covo-section break-words" key={row.id}>
    <div className="flex flex-wrap gap-x-3 text-sm">
     <strong>{row.author??'旧ユーザー'}</strong>
     <time dateTime={new Date(row.at).toISOString()}>{new Date(row.at).toLocaleString('ja-JP')}</time>
    </div>
    {row.replyTo&&<p className="text-sm text-[var(--dc-text-secondary)]">{lines.find(item=>item.id===row.replyTo)?.content.slice(0,120)||'以前の投稿への返信'}</p>}
    <p className="whitespace-pre-wrap">{row.content}</p>
    {row.files.map(file=><div key={file.id} className="mt-2">
     {file.status==='ready'?<button type="button" className="covo-secondary max-w-full break-words" disabled={busy} onClick={()=>void download(row.id,file.id,file.name)}>{file.name} を保存</button>
     :<span className="text-sm text-[var(--dc-text-secondary)]">{file.name}（{file.status==='expired'?'期限切れ':'取得できませんでした'}）</span>}
    </div>)}
   </li>)}</ol>
  </dialog>
 </>;
}
