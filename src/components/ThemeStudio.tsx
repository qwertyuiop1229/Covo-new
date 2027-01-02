import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Palette,ChevronDown,Check,Plus} from 'lucide-react';
import {nextAction} from '../../full-app/actions';
import {themes,names,colors,hues,book,paint,base,tone,hue,saturation,accent,custom,type Layout,preview,receive} from './palette';
import type {ThemeId} from '../types/covo';

export function HistorySync({uid}:{uid:string}){
 const panel=useRef<HTMLElement>(null);
 const [busy,setBusy]=useState(false),[info,setInfo]=useState('');
 async function sync(){
  setBusy(true);
  try{
   const result=await nextAction('syncHistory',{},undefined,uid);
   if(!result.targets)throw Error();
   const root=panel.current?.getRootNode() as ShadowRoot|Document|undefined;
   const sources=(result.sources??[]).map((key:string)=>root?.getElementById('device-title-'+key)?.textContent).filter(Boolean).join('、');
   setInfo(result.pending?sources?'同期を依頼しました。ログアウト中なら、以前と同じアプリやブラウザーでログインしてください。同期元の候補は '+sources+' です。':'履歴を読める端末に同期を依頼しました。その端末でCovoを開くと、順次反映されます。':
    result.peers?'ほかの端末から追加できる履歴はありません。':'同じサーバーの履歴を共有できる端末が見つかりません。');
  }catch{setInfo('同期できませんでした。接続を確認して再試行してください。')}
  finally{setBusy(false)}
 }
 return <section ref={panel} className="color-box"><h3 className="text-base font-bold">サーバーの履歴</h3>
 <p>ログイン時に自動で同期します。すべての端末からログアウトした場合は、以前投稿を読めたアプリやブラウザーで再ログインしてください。</p>
 <button disabled={busy} onClick={sync}>{busy?'確認中…':'サーバー履歴を同期'}</button>
 {info&&<p role="status">{info}</p>}</section>;
}

export function ThemeStudio({uid,theme,slot}:{uid:string;theme:ThemeId;slot?:number}){
 const host=useRef<HTMLDivElement>(null);
 const [draft,set]=useState<number>(),[index,edit]=useState(0),[step,move]=useState(0);
 const [layout,resize]=useState<Layout>({fontSize:15,width:0,gap:8}),[replacing,replace]=useState(false);
 const bubbles=useRef(false);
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
  if(i<0)i=items.length;
  const prefs=JSON.parse(localStorage.getItem('next-display/'+uid)||'null');
  bubbles.current=!!prefs?.appSettings?.bubbleMessageMode;
  const initial={fontSize:prefs?.fontSize??15,width:prefs?.chatWidth??0,gap:bubbles.current?prefs.appSettings.bubbleMessageGroupSpacing??3:prefs?.appSettings?.messageGroupSpacing??8};
  resize(initial);replace(i>=5);move(0);
  rev.current=saved.revision;warn('');edit(i);hide(false);set(id);preview(uid,id,initial);
 }
 function change(id:number){set(id);preview(uid,id,layout);warn('')}
 function activate(i:number|undefined,remove:boolean){
  const k='next-display/'+uid;
  const prefs=JSON.parse(localStorage.getItem(k)||'null')??{density:'default',fontSize:15,appSettings:{zoomLevel:100,messageGroupSpacing:8}};
  if(!remove){
   prefs.fontSize=layout.fontSize;prefs.chatWidth=layout.width;
   prefs.appSettings[bubbles.current?'bubbleMessageGroupSpacing':'messageGroupSpacing']=layout.gap;
  }
  localStorage.setItem(k,JSON.stringify({...prefs,theme:i===undefined?theme:themes[base(book(uid).items[i].id)],selectedTint:i===undefined?undefined:book(uid).items[i].id}));
  window.dispatchEvent(new Event('next-display'));set(undefined);list(undefined);more(0);
 }
 async function save(remove=false){
  if(lock.current||draft===undefined)return;
  if(saved.revision!==rev.current)return warn('別の端末で変更されました。いったん閉じて選び直してください。');
  const updated=items.slice();
  if(remove)updated.splice(index,1);
  else updated[index]={id:draft,share:true};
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
   activate(!remove?index:slot===undefined||slot===index?undefined:slot>index?slot-1:slot,remove);
  }catch{warn('保存できませんでした。接続を確認してください。')}
  finally{lock.current=false;wait(false)}
 }
 const requestId=useRef(0);
 async function loadPage(){
  if(lock.current||page===null)return;
  const request=++requestId.current;
  lock.current=true;wait(true);warn('');
  try{
   const data=await nextAction('palette',{page},undefined,uid);
   if(request!==requestId.current)return;
   if(!data.colors)throw Error();
   list(old=>Array.from(new Set([...(old??[]),...data.colors])));more(data.next);
  }catch{if(request===requestId.current)warn('テーマを取得できませんでした。')}
  finally{wait(false);lock.current=false}
 }
 const galleryRef=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const dialog=galleryRef.current;
  if(!dialog)return;
  if(gallery&&!open&&!dialog.open)dialog.showModal();
  if((open||!gallery)&&dialog.open)dialog.close();
 },[open,gallery]);
 function adjust(values:Partial<Layout>){
  const next={...layout,...values};
  resize(next);preview(uid,draft,next);
 }
 function card(id:number,i?:number){
  const selected=i!==undefined&&slot===i;
  return <button key={id} type="button" aria-label={i===undefined?'配色を試す '+id:'マイテーマ '+(i+1)} aria-pressed={selected} disabled={busy} onClick={()=>start(id,i??items.findIndex(x=>x.id===id))}>
   <span className="color-scene" style={paint(id)}><i/><i/><i/>{selected&&<Check size={16}/>}</span>
   <span className="color-sample" style={paint(id)}><i/><i/><i/><i/></span>
  </button>
 }
 const b=draft===undefined?0:base(draft),h=hue(draft??0),s=saturation(draft??0),a=accent(draft??0);
 function wheel(degrees=h,chroma=s,detail=a){change(custom(b,degrees,chroma,detail,draft!%3))}
 function slider(label:string,value:number,min:number,max:number,update:(v:number)=>void,step=1,unit='px'){
  return <label className="studio-range">{label}<output>{value}{unit}</output>
    <input aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={e=>update(+e.target.value)}/></label>
 }
 return <div className="color-library" ref={host}>
  <div className="color-row"><b>マイテーマ　{items.length} / 5</b><button className="covo-secondary" disabled={items.length>=5||busy} onClick={()=>start(themes.indexOf(theme)*30+1)}><Plus size={15}/>テーマを作る</button></div>
  <div className="color-cards covo-settings-themes grid grid-cols-2 gap-3">{items.map((x,i)=>card(x.id,i))}</div>
  <button className="covo-secondary" disabled={busy} onClick={()=>{list([]);more(0);void loadPage()}}>ほかのユーザーが作ったテーマを見る</button>
  <dialog ref={galleryRef} className="color-gallery" aria-label="みんなのテーマ" onCancel={e=>{e.preventDefault();requestId.current++;list(undefined);more(0);warn('')}} onClick={e=>{if(e.target===e.currentTarget){requestId.current++;list(undefined);more(0);warn('')}}}>
   {gallery&&<div>
    <div className="color-row"><b>みんなのテーマ</b><button className="covo-secondary" onClick={()=>{requestId.current++;list(undefined);more(0);warn('')}}>閉じる</button></div>
    <p>気になる配色を選んで、今のチャットで試せます。</p>
    <div className="color-pages" onScroll={e=>{const el=e.currentTarget;if(el.scrollTop+el.clientHeight>el.scrollHeight-48&&!error)void loadPage()}}>
     <div className="color-cards covo-settings-themes grid grid-cols-2 gap-3">{gallery.map(id=>card(id))}</div>
     {!gallery.length&&!busy&&!error&&<p>まだ公開されたテーマはありません。</p>}
     {error&&<p role="alert">{error}</p>}
     {page!==null&&<button className="covo-secondary" disabled={busy} onClick={loadPage}>{busy?'読み込み中…':'続きを表示'}</button>}
    </div>
   </div>}
  </dialog>
  {!open&&!gallery&&error&&<p role="alert">{error}</p>}
  {open&&settings?.parentElement&&createPortal(<section className={'color-box color-studio'+(hidden?' minimized':'')} data-theme={themes[b]} style={paint(draft)} aria-label="テーマを試す" onClick={e=>e.stopPropagation()}>
   {hidden?<button aria-label="パレットを表示" onClick={()=>hide(false)}><Palette size={21}/></button>:<>
    <div className="color-row"><b><Palette size={17}/> {['配色','チャットの幅','文字と間隔'][step]}　{step+1}/3</b>
     <button disabled={!step} onClick={()=>move(step-1)}>戻る</button>
     {step<2&&<button onClick={()=>move(step+1)}>次へ</button>}
     <button onClick={()=>hide(true)}><ChevronDown size={16}/>隠す</button></div>
    <div className="studio-panel" key={step}>
    {step===0?<><div className="color-row">{names.map((n,i)=><button key={n} aria-pressed={b===i} onClick={()=>change(draft<150?i*30+draft%30:custom(i,h,s,a,draft%3))}>{n}</button>)}</div>
    <div className="color-hues">{colors.map((c,i)=><button key={c} aria-label={hues[i]} aria-pressed={tone(draft)===i} style={{background:c}} onClick={()=>change(b*30+i*3+draft%3)}>{tone(draft)===i&&<Check size={16}/>}</button>)}
     <button aria-label="自由な色" aria-pressed={draft>=150} className="spectrum" onClick={()=>wheel()}><Palette size={18}/></button></div>
    {draft>=150&&<>
     {slider('色相',h,0,359,v=>wheel(v),1,'°')}
     {slider('鮮やかさ',s,0,3,v=>wheel(h,v),1,'')}
     <div className="color-row">{['同系色','隣り合う色','対照色'].map((n,i)=><button key={n} aria-pressed={a===i} onClick={()=>wheel(h,s,i)}>{n}</button>)}</div>
    </>}
    <div className="color-row">{['淡く','標準','深く'].map((n,i)=><button key={n} aria-pressed={draft%3===i} onClick={()=>change(draft-draft%3+i)}>{n}</button>)}</div>
    </>:step===1?<>{slider('チャット幅の上限',layout.width||1680,560,1680,v=>adjust({width:v===1680?0:v}),40,'px')}
    <p>{layout.width?'画面が狭いときは、表示できる幅に合わせます。':'最大幅の制限なし'}</p>
    <button onClick={()=>adjust({width:0})}>デフォルトに戻す</button></>:<>
    {slider('文字サイズ',layout.fontSize,10,30,fontSize=>adjust({fontSize}))}
    {slider('メッセージの間隔',layout.gap,0,48,gap=>adjust({gap}))}
    <button onClick={()=>adjust({fontSize:15,gap:bubbles.current?3:8})}>デフォルトに戻す</button></>}
    </div>
    {replacing&&<select aria-label="上書き先" value={index} onChange={e=>edit(+e.target.value)}><option value="5">保存先を選択</option>{items.map((x,i)=><option value={i} key={x.id}>マイテーマ {i+1} を置き換える</option>)}</select>}
    <div className="color-row"><small>保存すると配色だけが匿名で公開されます。</small>
     {!gallery&&index<items.length&&<button disabled={busy} onClick={()=>save(true)}>削除</button>}</div>
    {error&&<p role="alert">{error}</p>}
    <div className="color-row"><button disabled={busy} onClick={()=>{warn('');set(undefined)}}>キャンセル</button>
     <button className="color-save" disabled={busy||index>=5} onClick={()=>save()}>{busy?'保存中…':'保存して閉じる'}</button></div>
   </>}
  </section>,settings.parentElement)}
 </div>;
}
