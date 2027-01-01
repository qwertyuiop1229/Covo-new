import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Palette,ChevronDown,Check,Plus} from 'lucide-react';
import {nextAction} from '../../full-app/actions';
import {themes,names,colors,hues,book,paint,label,base,tone,preview,receive} from './palette';
import type {ThemeId} from '../types/covo';

export function HistorySync({uid}:{uid:string}){
 const [busy,setBusy]=useState(false),[info,setInfo]=useState('');
 async function sync(){
  setBusy(true);
  try{
   const result=await nextAction('syncHistory',{},undefined,uid);
   if(!result.targets)throw Error();
   setInfo(result.pending?'履歴を読める端末に同期を依頼しました。その端末でCovoを開くと、順次反映されます。':
    result.peers?'ほかの端末から追加できる履歴はありません。':'同じサーバーの履歴を共有できる端末が見つかりません。');
  }catch{setInfo('同期できませんでした。接続を確認して再試行してください。')}
  finally{setBusy(false)}
 }
 return <section className="color-box"><b>サーバーの履歴</b>
 <p>ログイン時に自動で確認します。過去の投稿が見えない場合は、読める端末でもCovoを開いてください。</p>
 <button disabled={busy} onClick={sync}>{busy?'確認中…':'サーバー履歴を同期'}</button>
 <p role="status">{info}</p></section>;
}

export function ThemeStudio({uid,theme,slot}:{uid:string;theme:ThemeId;slot?:number}){
 const host=useRef<HTMLDivElement>(null);
 const [draft,set]=useState<number>(),[index,edit]=useState(0),[share,publish]=useState(false);
 const [hidden,hide]=useState(false),[busy,wait]=useState(false),[error,warn]=useState('');
 const [gallery,list]=useState<number[]>(),[page,more]=useState<number|null>(0);
 const rev=useRef(0),lock=useRef(false);
 const saved=book(uid),items=saved.items;
 const settings=host.current?.closest<HTMLElement>('.settings-shade');
 const open=draft!==undefined;
 useLayoutEffect(()=>{
  if(!open||!settings)return;
  settings.style.display='none';
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!lock.current)set(undefined)}};
  window.addEventListener('keydown',key,true);
  return ()=>{settings.style.removeProperty('display');preview(uid);window.removeEventListener('keydown',key,true)};
 },[open,settings,uid]);
 useEffect(()=>()=>{preview(uid)},[uid]);
 function start(id:number,i=items.length){
  if(lock.current)return;
  rev.current=saved.revision;warn('');edit(i);publish(items[i]?.share??false);hide(false);set(id);preview(uid,id);
 }
 function change(id:number){set(id);preview(uid,id);warn('')}
 function activate(i?:number){
  const k='next-display/'+uid;
  const prefs=JSON.parse(localStorage.getItem(k)||'null')??{density:'default',fontSize:15,appSettings:{zoomLevel:100,messageGroupSpacing:8}};
  localStorage.setItem(k,JSON.stringify({...prefs,theme:i===undefined?theme:themes[base(book(uid).items[i].id)],selectedTint:i===undefined?undefined:book(uid).items[i].id}));
  window.dispatchEvent(new Event('next-display'));set(undefined);
 }
 async function save(remove=false){
  if(lock.current||draft===undefined)return;
  if(saved.revision!==rev.current)return warn('別の端末で変更されました。いったん閉じて選び直してください。');
  const updated=items.slice();
  if(remove)updated.splice(index,1);
  else updated[index]={id:draft,share};
  if(updated.length>5)return warn('保存は5件までです。編集するテーマを選んでください。');
  if(new Set(updated.map(x=>x.id)).size!==updated.length)return warn('同じ配色が保存されています。');
  lock.current=true;wait(true);
  try{
   if(JSON.stringify(updated)!==JSON.stringify(items)){
    const result=await nextAction('palette',{revision:rev.current,items:updated},undefined,uid);
    if(result.conflict){receive(uid,result.conflict);return warn('別の端末で変更されました。選び直してください。')}
    if(!result.book)throw Error();
    receive(uid,result.book);
   }
   activate(!remove?index:slot===undefined||slot===index?undefined:slot>index?slot-1:slot);
  }catch{warn('保存できませんでした。接続を確認してください。')}
  finally{lock.current=false;wait(false)}
 }
 async function loadPage(){
  if(lock.current||page===null)return;
  lock.current=true;wait(true);warn('');
  try{
   const data=await nextAction('palette',{page},undefined,uid);
   if(!data.colors)throw Error();
   list(old=>Array.from(new Set([...(old??[]),...data.colors])));more(data.next);
  }catch{warn('テーマを取得できませんでした。')}
  finally{wait(false);lock.current=false}
 }
 const card=(id:number,i?:number)=><button key={id} style={paint(id)} aria-pressed={i!==undefined&&slot===i} onClick={()=>start(id,i)}>
  <span className="color-scene"><i/><i/><i/></span>{label(id)}{i!==undefined&&items[i].share?' · 公開':''}</button>;
 return <div className="color-box" ref={host}>
  <div className="color-row"><b>マイテーマ　{items.length} / 5</b><button disabled={items.length>=5} onClick={()=>start(themes.indexOf(theme)*30+1)}><Plus size={15}/>テーマを作る</button></div>
  <div className="color-cards">{items.map((x,i)=>card(x.id,i))}</div>
  <button aria-expanded={!!gallery} disabled={busy} onClick={()=>{if(gallery){list(undefined);more(0)}else void loadPage()}}>{gallery?'みんなのテーマを閉じる':'ほかのユーザーが作ったテーマを見る'}</button>
  {gallery&&<div className="color-cards" onScroll={e=>{const el=e.currentTarget;if(el.scrollTop+el.clientHeight>el.scrollHeight-48)void loadPage()}}>
   {gallery.map(id=>card(id))}{!gallery.length&&<p>まだ公開されたテーマはありません。</p>}
   {page!==null&&<button onClick={loadPage}>続きを表示</button>}
  </div>}
  {!open&&error&&<p role="alert">{error}</p>}
  {open&&settings?.parentElement&&createPortal(<section className={'color-box color-studio'+(hidden?' minimized':'')} data-theme={themes[base(draft)]} style={paint(draft)} aria-label="テーマを試す" onClick={e=>e.stopPropagation()}>
   {hidden?<button aria-label="パレットを表示" onClick={()=>hide(false)}><Palette size={21}/></button>:<>
    <div className="color-row"><b><Palette size={17}/> {label(draft)}</b><button onClick={()=>hide(true)}><ChevronDown size={16}/>隠す</button></div>
    <div className="color-row">{names.map((n,i)=><button key={n} aria-pressed={base(draft)===i} onClick={()=>change(i*30+draft%30)}>{n}</button>)}</div>
    <div className="color-hues">{colors.map((c,i)=><button key={c} aria-label={hues[i]} title={hues[i]} aria-pressed={tone(draft)===i} style={{background:c}} onClick={()=>change(base(draft)*30+i*3+draft%3)}>{tone(draft)===i&&<Check size={16}/>}</button>)}</div>
    <div className="color-row">{['淡く','標準','深く'].map((n,i)=><button key={n} aria-pressed={draft%3===i} onClick={()=>change(draft-draft%3+i)}>{n}</button>)}</div>
    <label><input type="checkbox" checked={share} onChange={e=>publish(e.target.checked)}/> 配色だけを匿名で公開</label>
    {index>=5&&<select aria-label="上書き先" value={index} onChange={e=>{edit(+e.target.value);publish(false)}}><option value="5">保存先を選択</option>{items.map((x,i)=><option value={i} key={x.id}>{label(x.id)} を置き換える</option>)}</select>}
    {error&&<p role="alert">{error}</p>}
    <div className="color-row"><button disabled={busy} onClick={()=>set(undefined)}>キャンセル</button>
     {index<items.length&&<button disabled={busy} onClick={()=>save(true)}>削除</button>}
     <button className="color-save" disabled={busy||index>=5} onClick={()=>save()}>{busy?'保存中…':'保存して使う'}</button></div>
   </>}
  </section>,settings.parentElement)}
 </div>;
}
