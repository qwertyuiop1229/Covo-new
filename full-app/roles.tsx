import {useContext} from 'react';
import {Session} from './bridge';
function useTeam(){
 const session=useContext(Session)!;
 return {session,g:session.data.guilds.find(item=>item.room===session.room)};
}
export function ChannelAccess({id,categoryId,guides=false}:{id?:string;categoryId?:string|null;guides?:boolean}){
 const {g}=useTeam();
 if(!g||id===g.room)return null;
 const current=g.channels?.find(c=>c.id===id);
 if(current?.parentId)return null;
 return <div className="covo-channel-access"><label className="covo-channel-form-field">カテゴリ
  <input name="category" maxLength={32} className="covo-field mt-2 w-full" list="channel-groups" placeholder="テキストチャンネル" defaultValue={current?.category??(categoryId?.startsWith('group/')?categoryId.slice(6):'')}/>
  <datalist id="channel-groups">{[...new Set(g.channels?.map(c=>c.category).filter(Boolean))].map(name=><option key={name} value={name}/>)}</datalist>
 </label>
 {current&&<select aria-label="チャンネルの種類" className="covo-field w-full" name="kind" defaultValue={current.kind??'text'}><option value="text">テキスト</option><option value="announcement">アナウンス</option><option value="forum">フォーラム</option></select>}
 {g.role==='owner'&&<label className="covo-channel-form-field">閲覧できる人
  <select name="gate" className="covo-field mt-2 w-full" defaultValue={current?.gate??''}>
   <option value="">サーバーの全員</option>
   {g.roles?.map(r=><option key={r.id} value={r.id}>{r.name} と所有者のみ</option>)}
  </select>
 </label>}
 {guides&&<label className="covo-channel-form-field covo-forum-guide">投稿ガイド（任意）<textarea className="covo-field" name="topic" maxLength={200} rows={2}/></label>}
 </div>;
}

export function useModeration(){
 const {session,g}=useTeam();
 return {
  canThreads:!!g?.power?.events,
  names:Object.fromEntries((g?.people??[]).map(p=>[p.uid,p.name])),
  bans:g?.people?.filter(p=>p.role==='ban').map(p=>({uid:p.uid,rank:0,protected:false}))??[],
  apply:(change:{op:string;parent?:string;channel?:string;name?:string;roleId?:string|null;target:string;minutes?:number})=>new Promise<boolean>(done=>{
   if(g&&(g.role==='owner'||g.power?.events&&change.op==='createThread')&&(change.op==='createThread'||change.op==='channelAccess')){
    const c=change.parent===g.room?{id:g.room,title:"一般",gate:null,topic:""}:g.channels?.find(c=>c.id===(change.parent??change.channel)&&!c.parentId);
    if(!c)return done(false);
    const edit=change.op==='channelAccess';
    session.perform({type:'TEAM_CHANGE',serverId:g.room,rev:g.rev,change:edit?
     {cmd:'channelEdit',id:c.id,title:c.title,topic:c.topic,gate:change.roleId??null}:
     {cmd:'channelAdd',parent:c.id,title:change.name,gate:c.gate},done} as unknown as Parameters<typeof session.perform>[0]);
    return;
   }
   if(!g||g.role!=='owner'||!['ban','timeout','unban'].includes(change.op))return done(false);
   session.perform({type:'TEAM_CHANGE',serverId:g.room,rev:g.rev,change:{cmd:change.op,target:change.target,minutes:change.minutes},done} as unknown as Parameters<typeof session.perform>[0]);
  })
 };
}
