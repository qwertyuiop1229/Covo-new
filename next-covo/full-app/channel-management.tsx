import {useContext,useState} from 'react';
import {ArrowDown,ArrowUp,GripVertical,Hash,Trash2} from 'lucide-react';
import type {CovoAction} from '../../src/state/covoReducer';
import {Session} from './bridge';
import type {TeamChannel} from './directory';

export function ChannelManagement({dispatch}:{dispatch:(action:CovoAction)=>void}){
 const session=useContext(Session);
 const guild=session?.data.guilds.find(item=>item.room===session.room);
 const [busy,setBusy]=useState(false);
 const [dragged,setDragged]=useState('');
 const [editing,setEditing]=useState('');
 const [category,setCategory]=useState('');
 const [removing,setRemoving]=useState('');
 if(!session||!guild||guild.role!=='owner'&&!guild.power?.events)return null;
 const channels=(guild.channels??[]).filter(channel=>!channel.parentId);
 const categories=['',...new Set(channels.map(channel=>channel.category).filter((name):name is string=>!!name))];
 const canEdit=(channel:TeamChannel)=>guild.role==='owner'||!channel.gate;
 const change=(cmd:'channelArrange'|'channelDrop',channel:TeamChannel,group='',before?:TeamChannel)=>{
  if(busy||!canEdit(channel))return;
  setBusy(true);
  setDragged('');
  session.perform({type:'TEAM_CHANGE',serverId:guild.room,rev:guild.rev,
   change:{cmd,id:channel.id,category:group,before:before?.id},
   done:(ok:boolean)=>{
    setBusy(false);
    if(ok){setEditing('');setRemoving('')}
    dispatch({type:'SHOW_TOAST',message:ok?cmd==='channelDrop'?'チャンネルを削除しました。':'チャンネルの配置を保存しました。':'変更を確認できませんでした。チャンネル一覧と権限を確認してください。'});
   }} as unknown as Parameters<typeof session.perform>[0]);
 };
 return <section className="covo-section space-y-4">
  <header><h3 className="text-lg font-bold">チャンネル管理</h3><p>上下ボタンやドラッグで並べ替え、カテゴリを変更できます。</p></header>
  <fieldset disabled={busy} className="min-w-0 space-y-4">
   {categories.map(group=>{
    const rows=channels.filter(channel=>(channel.category||'')===group);
    return <section key={group} className="space-y-2">
     <h4 className="text-xs font-bold text-[var(--dc-text-secondary)]">{group||'カテゴリなし'}</h4>
     {!group&&<div className="covo-field flex gap-2 px-3 py-2"><Hash size={16}/>一般 <small className="opacity-75">固定</small></div>}
     {rows.map((channel,index)=><div key={channel.id} draggable={!busy&&canEdit(channel)&&!editing}
      onDragStart={event=>{event.dataTransfer.setData('text/plain',channel.id);event.dataTransfer.effectAllowed='move';setDragged(channel.id)}}
      onDragEnd={()=>setDragged('')}
      onDragOver={event=>{if(dragged&&dragged!==channel.id&&canEdit(channel))event.preventDefault()}}
      onDrop={event=>{event.preventDefault();const source=channels.find(item=>item.id===dragged);if(source&&source!==channel&&canEdit(channel))change('channelArrange',source,group,channel)}}
      className="covo-field space-y-2 px-3 py-2 focus-within:outline focus-within:outline-1">
      <div className="flex flex-wrap items-center gap-2">
       <GripVertical size={15} className={canEdit(channel)?'cursor-grab opacity-70':'opacity-25'} aria-hidden="true"/>
       <span className="min-w-24 flex-1 break-all font-semibold"># {channel.title}<small className="ml-2 opacity-75">{channel.kind==='forum'?'フォーラム':channel.kind==='announcement'?'アナウンス':''}{channel.gate?' · ロール限定':''}</small></span>
       {canEdit(channel)&&<>
        <button type="button" className="covo-secondary" aria-label={channel.title+'を上へ'} disabled={index===0||!canEdit(rows[index-1])} onClick={()=>change('channelArrange',channel,group,rows[index-1])}><ArrowUp size={15}/></button>
        <button type="button" className="covo-secondary" aria-label={channel.title+'を下へ'} disabled={index===rows.length-1||!canEdit(rows[index+1])||!!rows[index+2]&&!canEdit(rows[index+2])} onClick={()=>change('channelArrange',channel,group,rows[index+2])}><ArrowDown size={15}/></button>
        <button type="button" className="covo-secondary" aria-label={channel.title+'のカテゴリを変更'} onClick={()=>{setCategory(group);setEditing(editing===channel.id?'':channel.id);setRemoving('')}}>カテゴリ</button>
        <button type="button" className="covo-secondary text-[var(--dc-danger)]" aria-label={channel.title+'を削除'} onClick={()=>{setRemoving(channel.id);setEditing('')}}><Trash2 size={15}/></button>
       </>}
      </div>
      {editing===channel.id&&<form className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--dc-border-subtle)] p-2" onSubmit={event=>{event.preventDefault();change('channelArrange',channel,category.trim())}}>
       <label className="flex-1 text-xs">カテゴリ名
        <input autoFocus value={category} onChange={event=>setCategory(event.target.value)} list="covo-manage-categories" maxLength={32}
         className="covo-field mt-1 w-full" placeholder="空欄にするとカテゴリなし"/>
       </label>
       <button className="covo-primary" disabled={category.trim()===group}>移動</button>
      </form>}
   {removing===channel.id&&canEdit(channel)&&<section className="covo-field space-y-2 px-3 py-3" aria-label="チャンネル削除の確認">
    <strong>「{channel.title}」を削除しますか？</strong>
    <p>このチャンネルと配下のスレッド・投稿が削除されます。</p>
    <div className="flex flex-wrap gap-2"><button type="button" autoFocus className="covo-secondary" onClick={()=>setRemoving('')}>キャンセル</button>
    <button type="button" className="covo-secondary text-[var(--dc-danger)]" onClick={()=>change('channelDrop',channel)}>削除する</button></div>
   </section>}
     </div>)}
    </section>;
   })}
   <datalist id="covo-manage-categories">{categories.filter(Boolean).map(group=><option key={group} value={group}/>)}</datalist>

  </fieldset>
 </section>;
}
