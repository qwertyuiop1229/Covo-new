import {useEffect,useRef,useState,type ReactNode} from 'react';
import type {PlatformDiagnostic as Entry,DiagnosticFilters} from '../types/platformDiagnostics';
import {diagnosticKey} from '../security/diagnosticSchema';
import {diagnosticSourceLabels} from './DiagnosticPreview';
const key=(e:Entry)=>e.uid+':'+e.id;
type Group={title:string;meta:string;count:number;reports:Entry[]};
export function DiagnosticRows({entries,filters,labels,actions,render,busy}:{
 entries:Entry[];filters:DiagnosticFilters;labels:Record<string,string>;actions:(reports:Entry[])=>ReactNode;
 render:(entry:Entry)=>ReactNode;busy:boolean
}){
 const [selecting,dragging]=useState(false);
 const [selected,select]=useState(new Set<string>()),[active,open]=useState('');
 const list=useRef<HTMLDivElement>(null);
 const stop=useRef(()=>{});
 useEffect(()=>()=>stop.current(),[]);
 const groups=new Map<string,Group>();
 for(const entry of entries){
  const errors=entry.report.errors;
  for(const error of errors.length?errors:[undefined]){
   if(filters.source&&filters.source!==error?.source||filters.code&&filters.code!==error?.code)continue;
   const id=error?JSON.stringify([diagnosticKey(error.source,error.code,error.detail),error.detail?.message]):'empty';
   let group=groups.get(id);
   if(!group){
    const d=error?.detail;
    group={title:d?.message||d?.failure||(error?labels[error.code]||error.code:'エラー記録なし'),
      meta:error?[diagnosticSourceLabels[error.source],labels[error.code]||error.code,d?.status&&'HTTP '+d.status].filter(Boolean).join(' · '):'手動送信',count:0,reports:[]};
    groups.set(id,group);
   }
   group.count+=error?.count??0;
   if(!group.reports.includes(entry))group.reports.push(entry);
  }
 }
 const rows=[...groups],detail=groups.get(active),chosen=entries.filter(e=>selected.has(key(e)));
 function range(start:number,end:number,add:boolean){
  const next=new Set(selected);
  for(const [,group] of rows.slice(Math.min(start,end),Math.max(start,end)+1)){
   for(const entry of group.reports){if(add)next.add(key(entry));else next.delete(key(entry))}
  }
  select(next);
 }
 function drag(e:React.PointerEvent<HTMLButtonElement>,start:number,add:boolean){
  if(!e.isPrimary||e.button!==0||busy)return;
  stop.current();dragging(true);
  const btn=e.currentTarget,box=list.current!;
  const nodes=Array.from(box.children);
  btn.setPointerCapture(e.pointerId);
  let y=e.clientY,last=-1,frame=0;
  const parent=(()=>{for(let p=box.parentElement;p;p=p.parentElement)if(/auto|scroll/.test(getComputedStyle(p).overflowY)&&p.scrollHeight>p.clientHeight)return p;return document.scrollingElement!})();
  function paint(){
   if(!box.isConnected||nodes.length!==box.children.length){stop.current();return}
   const i=nodes.findIndex(n=>n.getBoundingClientRect().bottom>y);
   const end=i<0?nodes.length-1:i;
   if(last!==end){range(start,end,add);last=end}
  }
  function tick(){
   const rect=parent.getBoundingClientRect();
   const top=Math.max(0,rect.top),bottom=Math.min(innerHeight,rect.bottom);
   const speed=y<top+44?-10:y>bottom-44?10:0;
   if(speed)parent.scrollBy(0,speed);
   paint();
   frame=requestAnimationFrame(tick);
  }
  const move=(ev:PointerEvent)=>{if(ev.pointerId===e.pointerId){y=ev.clientY;paint()}};
  stop.current=()=>{
   cancelAnimationFrame(frame);dragging(false);
   btn.removeEventListener('pointermove',move);
   btn.removeEventListener('lostpointercapture',stop.current);
   window.removeEventListener('blur',stop.current);
  };
  btn.addEventListener('pointermove',move);
  btn.addEventListener('lostpointercapture',stop.current);
  window.addEventListener('blur',stop.current);
  tick();
 }
 return <>
  <div className="diag-bar">
   <button type="button" disabled={busy} className="covo-secondary" onClick={()=>select(chosen.length?new Set():new Set(entries.map(key)))}>{chosen.length?'選択解除':'ページを全選択'}</button>
   <span>{chosen.length} / {entries.length} 件のレポートを選択</span>
   {!selecting&&!!chosen.length&&actions(chosen)}
  </div>
  <p className="control-help">このページで同じエラーを集計しています。チェック欄をドラッグすると、該当するレポート全体を選択できます。</p>
  <div ref={list}>{rows.map(([id,g],i)=>{
   const checked=g.reports.filter(e=>selected.has(key(e))).length;
   const all=checked===g.reports.length;
   return <div key={id} className="control-diagnostic diag-row" data-selected={checked>0}>
    <button type="button" className="diag-box" disabled={busy} role="checkbox" aria-label={g.title+'を選択'} aria-checked={all?true:checked?'mixed':false}
     onPointerDown={e=>drag(e,i,!all)} onClick={e=>{if(!e.detail)range(i,i,!all)}}><span>{all?'✓':checked?'−':''}</span></button>
    <button className="diag-open" type="button" onClick={()=>open(id)}>
     <span><b>{g.title}</b><small>{g.meta} · {g.reports.some(e=>e.status==='new')?'未確認':'確認済み'}</small></span>
     <span>{g.count} 回<small>{new Set(g.reports.map(e=>e.uid)).size} 人</small></span>›
    </button>
   </div>;
  })}</div>
  {detail&&<dialog className="diag-modal" aria-label="診断の詳細" ref={el=>{if(el&&!el.open)el.showModal()}} onClose={()=>open('')}>
   <header><strong>{detail.title} · {detail.count} 回</strong><button type="button" aria-label="閉じる" onClick={()=>open('')}>×</button></header>
   <ul>{detail.reports.map(render)}</ul>
  </dialog>}
 </>;
}
