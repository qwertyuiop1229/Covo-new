import {useRef} from 'react';
import {Expand,X,RotateCcw} from 'lucide-react';
import type {User,AppSettings} from '../src/types/covo';
import type {CovoAction} from '../src/state/covoReducer';
import {AvatarWithStatus} from '../src/components/AvatarWithStatus';
import {getMessageGroupSpacing,INITIAL_APP_SETTINGS} from '../src/data/defaultAppSettings';
const initial={fontSize:15,appSettings:INITIAL_APP_SETTINGS};
export function DisplayStudio({state,me,peer:PREVIEW_YUKI_USER,dispatch}:{state:{fontSize:number;appSettings:AppSettings};me:User;peer:User;dispatch:(a:CovoAction)=>void}){
 const studio=useRef<HTMLDialogElement>(null);
 const gap=state.appSettings.bubbleMessageMode?'bubbleMessageGroupSpacing':'messageGroupSpacing';
 const sizes=[
  ['文字サイズ',state.fontSize,12,20,initial.fontSize,'px','fontSize'],
  ['メッセージ間隔',getMessageGroupSpacing(state.appSettings),0,48,initial.appSettings[gap]??0,'px',gap],
  ['入力欄の下の余白',state.appSettings.bottomSpacing??0,-16,24,0,'px','bottomSpacing'],
  ['画面の拡大率',state.appSettings.zoomLevel,85,115,initial.appSettings.zoomLevel,'%','zoomLevel']
 ] as const;
 function adjust(field:string,value:number){
  if(field==='fontSize')dispatch({type:'SET_FONT_SIZE',size:value});
  else dispatch({type:'UPDATE_APP_SETTINGS',patch:{[field]:value}});
 }
 return <>
                <button type="button" className="covo-icon" aria-label="プレビューを拡大" style={{position:'absolute',right:8,bottom:8}} onClick={()=>studio.current?.showModal()}><Expand size={18}/></button>
              <dialog className="covo-studio" ref={studio} aria-label="チャットの表示を調整">
               <header><strong>チャットの表示を調整</strong><button type="button" className="covo-icon" aria-label="調整を閉じる" onClick={()=>studio.current?.close()}><X size={19}/></button></header>
               <div className="studio-body">
                <section style={{zoom:state.appSettings.zoomLevel/100}} aria-label="サンプルの会話">
                 <strong>＃　休日の予定</strong>
                 <div style={{overflow:'auto',flex:1}}>
                  {['週末、駅前のカフェに行かない？','いいね！ 何時にしようか？','お昼頃はどうかな。\nテラス席もあるみたいだよ。','じゃあ、12時に駅前で！'].map((text,i)=>{
                   const person=i%2?me:PREVIEW_YUKI_USER;
                   return <article key={i} style={{marginTop:getMessageGroupSpacing(state.appSettings),flexDirection:i%2&&state.appSettings.bubbleMessageMode?'row-reverse':'row'}}>
                    {!state.appSettings.compactMessageMode&&<AvatarWithStatus user={person} size={38} showStatus={false}/>}
                    <div><strong>{person.displayName}</strong>　<small>10:0{i}</small>
                     <p style={{fontSize:state.fontSize,whiteSpace:'pre-line'}} className={state.appSettings.bubbleMessageMode?'covo-section':''}>{text}</p>
                    </div>
                   </article>
                  })}
                 </div>
                 <div className="covo-field" style={{marginBottom:16+(state.appSettings.bottomSpacing??0)}}>＋　メッセージを入力</div>
                </section>
                <aside>
                 {sizes.map(([name,value,min,max,base,unit,field])=><div key={field}>
                  <label>{name}　{value}{unit}<input type="range" min={min} max={max} value={value} onChange={e=>adjust(field,e.target.valueAsNumber)}/></label>
                  <button type="button" className="covo-icon" aria-label={name+'を標準に戻す'} onClick={()=>adjust(field,base)}><RotateCcw size={16}/></button>
                 </div>)}
                 <button type="button" className="covo-secondary" onClick={()=>sizes.forEach(([, , , ,base, ,field])=>adjust(field,base))}>すべて標準に戻す</button>
                </aside>
               </div>
              </dialog>

 </>;
}
