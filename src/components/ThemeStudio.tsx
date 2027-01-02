import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Pencil,Trash2,RefreshCw,Palette,ChevronDown,Check,Plus,ChevronLeft,ChevronRight,X} from 'lucide-react';
import {nextAction} from '../../full-app/actions';
import {themes,names,colors,hues,tint,book,paint,base,tone,hue,saturation,accent,custom,type Layout,preview,receive} from './palette';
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

const clamp=(x:number,max:number)=>Math.max(0,Math.min(max,x));
const spectrum=Array.from({length:13},(_,i)=>tint(i*30,255)).join(',');
function ColorField({h,s,update}:{h:number;s:number;update:(h:number,s:number)=>void}){
 const frame=useRef(0);
 const active=useRef<number|undefined>(undefined);
 const latest=useRef([0,0]);
 function stop(){
  cancelAnimationFrame(frame.current);
  frame.current=0;
  active.current=undefined;
 }
 useLayoutEffect(()=>stop,[]);
 function point(el:HTMLDivElement,clientX:number,clientY:number){
  const rect=el.getBoundingClientRect();
  const x=clamp(Math.round((clientX-rect.left)*359/rect.width),359);
  const y=255-clamp(Math.round((clientY-rect.top)*255/rect.height),255);
  if(x!==h||y!==s)update(x,y);
 }
 return <div className="color-picker">
  <div className="color-field" role="slider" aria-label="色相" tabIndex={0} aria-valuemin={0} aria-valuemax={359} aria-valuenow={h}
   aria-valuetext={h+'度、鮮やかさ '+Math.round(s/2.55)+'%'} style={{background:'linear-gradient(transparent,#8585857b),linear-gradient(to right,'+spectrum+')'}}
   onPointerDown={e=>{
    if(!e.isPrimary||e.button!==0||active.current!==undefined)return;
    const el=e.currentTarget;
    el.setPointerCapture(e.pointerId);
    active.current=e.pointerId;
    el.dataset.picking='';
    point(el,e.clientX,e.clientY);
   }}
   onPointerMove={e=>{
    if(active.current!==e.pointerId)return;
    const el=e.currentTarget;
    latest.current=[e.clientX,e.clientY];
    if(!frame.current)frame.current=requestAnimationFrame(()=>{
     frame.current=0;
     point(el,latest.current[0],latest.current[1]);
    });
   }}
   onPointerUp={e=>{
    if(active.current!==e.pointerId)return;
    stop();delete e.currentTarget.dataset.picking;
    point(e.currentTarget,e.clientX,e.clientY);
   }}
   onLostPointerCapture={e=>{
    if(active.current===e.pointerId){stop();delete e.currentTarget.dataset.picking}
   }}
   onKeyDown={e=>{
    const step=e.shiftKey?10:1;
    if(e.key==='ArrowRight'||e.key==='ArrowLeft')update((h+(e.key==='ArrowRight'?step:-step)+360)%360,s);
    else if(e.key==='ArrowUp'||e.key==='ArrowDown')update(h,clamp(s+(e.key==='ArrowUp'?step:-step),255));
    else if(e.key==='Home'||e.key==='End')update(e.key==='Home'?0:359,s);
    else return;
    e.preventDefault();
   }}><i style={{left:h/359*100+'%',top:(255-s)/255*100+'%',background:tint(h,s)}}/>
   <span aria-hidden="true" className="color-loupe" style={{left:'clamp(20px, '+h/359*100+'%, 100% - 20px)',top:(255-s)/255*100+'%',background:tint(h,s)}}/>
  </div>
  <label>鮮やかさ<input type="range" min={0} max={255} value={s} onChange={e=>update(h,+e.target.value)}/><span>{Math.round(s/2.55)}%</span></label>
 </div>
}
function PaletteHandle({show,point}:{show:()=>void;point:React.MutableRefObject<number[]>}){
 const ref=useRef<HTMLButtonElement>(null);
 const drag=useRef<number[]>([]);
 function move(x:number,y:number){
  const el=ref.current?.parentElement;
  if(!el)return;
  const left=8+clamp(x-8,innerWidth-el.offsetWidth-16),top=8+clamp(y-8,innerHeight-el.offsetHeight-16);
  point.current=[left,top];
  Object.assign(el.style,{left:left+'px',top:top+'px',bottom:'auto'});
 }
 useLayoutEffect(()=>{
  const el=ref.current!.parentElement!;
  const place=()=>move(point.current[0]??16,point.current[1]??innerHeight-132);
  const button=ref.current!;
  // Some touch browsers suppress the next synthetic click after a captured drag.
  const tap=(event:TouchEvent)=>{
   if(!event.cancelable||event.touches.length||event.changedTouches.length!==1)return;
   event.preventDefault();
   if(drag.current[4]===0)button.click();
  };
  button.addEventListener('touchend',tap,{passive:false});
  place();window.addEventListener('resize',place);
  return ()=>{button.removeEventListener('touchend',tap);window.removeEventListener('resize',place);for(const prop of ['top','left','bottom'])el.style.removeProperty(prop)};
 },[]);
 return <button ref={ref} aria-label="パレットを表示" title="ドラッグで移動" onPointerDown={e=>{
  if(!e.isPrimary){drag.current[4]=1;return}
  if(e.button!==0)return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag.current=[e.clientX,e.clientY,...point.current,0];
 }} onPointerMove={e=>{
  if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
  const d=drag.current,dx=e.clientX-d[0],dy=e.clientY-d[1];
  if(!d[4]&&Math.hypot(dx,dy)<5)return;
  d[4]=1;move(d[2]+dx,d[3]+dy);
 }} onPointerCancel={()=>{drag.current[4]=1}} onClick={e=>{if(!e.detail||!drag.current[4])show()}}><Palette size={23}/></button>
}
type Gallery={ids:number[];next:number|null;until:number;scroll:number};
const galleries=new Map<string,Gallery>();
const pendingPages=new Map<string,Promise<any>>();
function fetchPage(uid:string,cursor:number){
 const key=uid+'/'+cursor;
 let request=pendingPages.get(key);
 if(!request){
  request=nextAction('palette',{page:cursor},undefined,uid).finally(()=>pendingPages.delete(key));
  pendingPages.set(key,request);
 }
 return request;
}
export function ThemeStudio({uid,theme,slot}:{uid:string;theme:ThemeId;slot?:number}){
 const point=useRef<number[]>([]);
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
 function activate(i:number|undefined,keepLayout:boolean){
  const k='next-display/'+uid;
  const prefs=JSON.parse(localStorage.getItem(k)||'null')??{density:'default',fontSize:15,appSettings:{zoomLevel:100,messageGroupSpacing:8}};
  if(!keepLayout){
   prefs.fontSize=layout.fontSize;prefs.chatWidth=layout.width;
   prefs.appSettings[bubbles.current?'bubbleMessageGroupSpacing':'messageGroupSpacing']=layout.gap;
  }
  localStorage.setItem(k,JSON.stringify({...prefs,theme:i===undefined?theme:themes[base(book(uid).items[i].id)],selectedTint:i===undefined?undefined:book(uid).items[i].id}));
  window.dispatchEvent(new Event('next-display'));set(undefined);list(undefined);more(0);
 }
 async function save(deleting?:number){
  const remove=deleting!==undefined,target=deleting??index;
  if(lock.current||(!remove&&draft===undefined))return;
  if(book(uid).revision!==rev.current)return warn('別の端末で変更されました。いったん閉じて選び直してください。');
  const updated=items.slice();
  if(remove)updated.splice(target,1);
  else if(draft!==undefined){
   // Built-in swatches and unmodified gallery copies stay in the personal library.
   const share=draft>=150&&(items[target]?.id===draft?items[target].share:!gallery?.includes(draft));
   updated[target]={id:draft,share};
  }
  if(updated.length>5)return warn('保存は5件までです。編集するテーマを選んでください。');
  if(new Set(updated.map(x=>x.id)).size!==updated.length)return warn('同じ配色が保存されています。');
  lock.current=true;wait(true);
  try{
   if(JSON.stringify(updated)!==JSON.stringify(items)){
    const result=await nextAction('palette',{revision:rev.current,items:updated},undefined,uid);
    if(result.conflict){receive(uid,result.conflict);return warn('別の端末で変更されました。選び直してください。')}
    if(!result.book)throw Error();
    receive(uid,result.book);
    for(const account of galleries.keys())if(account!==uid)galleries.delete(account);
   }
   activate(!remove?target:slot===undefined||slot===target?undefined:slot>target?slot-1:slot,remove);
  }catch{warn('保存できませんでした。接続を確認してください。')}
  finally{lock.current=false;wait(false)}
 }
 const requestId=useRef(0);
 const pages=useRef<HTMLDivElement>(null);
 function showGallery(refresh=false){
  if(lock.current)return;
  const cache=galleries.get(uid);
  warn('');
  if(!refresh&&cache&&cache.until>Date.now()){
   list(cache.ids);more(cache.next);return;
  }
  list([]);more(0);
  if(pages.current)pages.current.scrollTop=0;
  void loadPage(0);
 }
 function dismissGallery(){
  const el=galleryRef.current;
  requestId.current++;
  const close=()=>{list(undefined);more(0);warn('')};
  if(!el||matchMedia('(prefers-reduced-motion: reduce)').matches)return close();
  if(el.inert)return;
  el.inert=true;
  const motion=el.animate([{opacity:1,translate:'0 0'},{opacity:0,translate:'0 7px'}],{duration:145,easing:'ease-in',fill:'forwards'});
  void motion.finished.catch(()=>{}).then(()=>{
   el.inert=false;el.close();motion.cancel();close();
  });
 }
 async function loadPage(cursor=page){
  if(lock.current||cursor===null)return;
  // Scrolling the next-page button into view can fire before its click commits.
  const cached=galleries.get(uid);
  if(cursor&&cached&&cached.next!==cursor)return;
  const request=++requestId.current;
  lock.current=true;wait(true);warn('');
  try{
   const data=await fetchPage(uid,cursor);
   if(request!==requestId.current)return;
   if(!data.colors)throw Error();
   const ids=Array.from(new Set<number>([...(cursor?gallery??[]:[]),...data.colors])).filter(id=>id>=150);
   const prior=cursor?galleries.get(uid):undefined;
   galleries.set(uid,{ids,next:data.next,until:prior?.until??Date.now()+120000,scroll:prior?.scroll??0});
   list(ids);more(data.next);
  }catch{if(request===requestId.current)warn('テーマを取得できませんでした。')}
  finally{wait(false);lock.current=false}
 }
 const galleryRef=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{
  const dialog=galleryRef.current;
  if(!dialog)return;
  if(gallery&&!open&&!dialog.open){
   dialog.showModal();
   if(pages.current)pages.current.scrollTop=galleries.get(uid)?.scroll??0;
  }
  if((open||!gallery)&&dialog.open)dialog.close();
 },[open,gallery,uid]);
 function adjust(values:Partial<Layout>){
  const next={...layout,...values};
  resize(next);preview(uid,draft,next);
 }
 const menuRef=useRef<HTMLDialogElement>(null);
 const [menu,showMenu]=useState<{id:number;x:number;y:number}|undefined>(undefined);
 const longPress=useRef(false);
 const hold=useRef<{timer:number;x:number;y:number}|undefined>(undefined);
 function cancelHold(){clearTimeout(hold.current?.timer);hold.current=undefined}
 useEffect(()=>{
  const el=host.current!;
  // Suppress only the synthetic click produced when a long press ends over the menu.
  const release=(e:TouchEvent)=>{
   if(longPress.current&&e.cancelable)e.preventDefault();
   longPress.current=false;
  };
  el.addEventListener('touchend',release,{passive:false});
  el.addEventListener('touchcancel',release);
  return ()=>{cancelHold();el.removeEventListener('touchend',release);el.removeEventListener('touchcancel',release)};
 },[]);
 useLayoutEffect(()=>{
  const el=menuRef.current;
  if(!el)return;
  if(!menu){el.close();return}
  el.showModal();
  el.style.left=clamp(menu.x,innerWidth-el.offsetWidth-8)+'px';
  el.style.top=clamp(menu.y,innerHeight-el.offsetHeight-8)+'px';
 },[menu]);
 function context(id:number,x:number,y:number){
  if(hold.current)longPress.current=true;
  cancelHold();
  if(lock.current)return;
  rev.current=saved.revision;
  showMenu({id,x,y});
 }
 function menuAction(remove:boolean){
  if(!menu)return;
  const i=items.findIndex(item=>item.id===menu.id);
  showMenu(undefined);
  if(i<0||book(uid).revision!==rev.current)return warn('テーマが変更されました。選び直してください。');
  if(remove)void save(i);else start(menu.id,i);
 }
 function card(id:number,i?:number){
  const selected=i!==undefined&&slot===i;
  return <button key={id} type="button" aria-label={i===undefined?'配色を試す '+id:'マイテーマ '+(i+1)} aria-pressed={selected} disabled={busy}
   aria-haspopup={i===undefined?undefined:'dialog'} title={i===undefined?'配色を試す':'右クリックまたは長押しで編集・削除'}
   onPointerDown={e=>{
    if(i===undefined||e.pointerType==='mouse'||!e.isPrimary)return;
    cancelHold();longPress.current=false;
    const {clientX:x,clientY:y}=e;
    hold.current={x,y,timer:window.setTimeout(()=>context(id,x,y),480)};
   }}
   onPointerMove={e=>{const p=hold.current;if(p&&Math.hypot(e.clientX-p.x,e.clientY-p.y)>9)cancelHold()}}
   onPointerUp={cancelHold} onPointerCancel={cancelHold} onPointerLeave={e=>{if(e.pointerType!=='mouse')cancelHold()}}
   onContextMenu={e=>{
    if(i===undefined)return;
    e.preventDefault();e.stopPropagation();
    const r=e.currentTarget.getBoundingClientRect();
    context(id,e.clientX||r.left,e.clientY||r.bottom);
   }}
   onKeyDown={e=>{if(i!==undefined&&(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10')){
    e.preventDefault();const r=e.currentTarget.getBoundingClientRect();context(id,r.left,r.bottom);
   }}}
   onClick={()=>{
    if(menu||lock.current)return;
    if(i===undefined)start(id,items.findIndex(x=>x.id===id));
    else if(!selected)activate(i,true);
   }}>
   <span className="color-scene" style={paint(id)}><i/><i/><i/>{selected&&<Check size={21}/>}</span>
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
  <dialog ref={menuRef} className="color-menu" aria-label="マイテーマの操作" onCancel={()=>showMenu(undefined)} onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)showMenu(undefined)}}>
   <button type="button" onClick={()=>menuAction(false)}><Pencil size={16}/>編集</button>
   <button type="button" onClick={()=>menuAction(true)}><Trash2 size={16}/>削除</button>
  </dialog>
  <button className="covo-secondary" disabled={busy} onClick={()=>showGallery()}>ほかのユーザーが作ったテーマを見る</button>
  <dialog ref={galleryRef} className="color-gallery" aria-label="みんなのテーマ" onCancel={e=>{e.preventDefault();dismissGallery()}} onClick={e=>{e.stopPropagation();if(e.target===e.currentTarget)dismissGallery()}}>
   {gallery&&<div>
    <header><Palette size={22}/><h3>みんなのテーマ</h3><button className="covo-icon" aria-label="一覧を更新" disabled={busy} onClick={()=>showGallery(true)}><RefreshCw size={17}/></button><button className="covo-icon" aria-label="閉じる" onClick={dismissGallery}><X size={18}/></button></header>
    {gallery.length>0&&<p>配色を選んで、チャット画面で試してみましょう。</p>}
    <div ref={pages} className="color-pages" onScroll={e=>{const el=e.currentTarget;const cached=galleries.get(uid);if(cached&&!open)cached.scroll=el.scrollTop;if(el.scrollTop>0&&el.scrollTop+el.clientHeight>el.scrollHeight-48&&!error)void loadPage()}}>
     <div className="color-cards covo-settings-themes grid grid-cols-2 gap-3">{gallery.map(id=>card(id))}</div>
     {!gallery.length&&!busy&&!error&&<div className="gallery-empty"><Palette size={32}/><strong>まだテーマがありません</strong><span>ほかの人が作った配色がここに並びます。</span></div>}
     {error&&<p role="alert">{error}</p>}
     {page!==null&&<button className="covo-secondary" disabled={busy} onClick={()=>void loadPage()}>{busy?'読み込み中…':'続きを表示'}</button>}
    </div>
   </div>}
  </dialog>
  {!open&&!gallery&&error&&<p role="alert">{error}</p>}
  {open&&settings?.parentElement&&createPortal(<section className={'color-box color-studio'+(hidden?' minimized':'')} data-theme={themes[b]} style={paint(draft)} aria-label="テーマを試す" onClick={e=>e.stopPropagation()}>
   {hidden?<PaletteHandle point={point} show={()=>hide(false)}/>:<>
    <header className="studio-nav"><b>{['配色','チャットの幅','文字と間隔'][step]}</b>
     <div><button aria-label="戻る" disabled={!step} onClick={()=>move(step-1)}><ChevronLeft size={16}/></button>
     <span>{step+1} / 3</span>
     <button aria-label="次へ" disabled={step===2} onClick={()=>move(step+1)}><ChevronRight size={16}/></button></div>
     <button aria-label="隠す" title="隠す" onClick={()=>hide(true)}><ChevronDown size={18}/></button></header>
    <div className="studio-panel" key={step}>
    {step===0?<><div className="color-row">{names.map((n,i)=><button key={n} aria-pressed={b===i} onClick={()=>change(draft<150?i*30+draft%30:custom(i,h,s,a,draft%3))}>{n}</button>)}</div>
    <div className="color-hues">{colors.map((c,i)=><button key={c} aria-label={hues[i]} aria-pressed={tone(draft)===i} style={{background:c}} onClick={()=>change(b*30+i*3+draft%3)}>{tone(draft)===i&&<Check size={16}/>}</button>)}
     <button aria-label="自由な色" aria-pressed={draft>=150} className="spectrum" style={{background:draft>=150?tint(h,s):"white",color:draft>=150?"white":"#263853"}} onClick={()=>wheel()}><Palette size={18}/></button></div>
    {draft>=150&&<>
     <ColorField h={h} s={s} update={wheel}/>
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
    {error&&<p role="alert">{error}</p>}
    <div className="color-row"><button disabled={busy} onClick={()=>{warn('');set(undefined)}}>キャンセル</button>
     <button className="color-save" disabled={busy||index>=5} onClick={()=>save()}>{busy?'保存中…':'保存して閉じる'}</button></div>
   </>}
  </section>,settings.parentElement)}
 </div>;
}
