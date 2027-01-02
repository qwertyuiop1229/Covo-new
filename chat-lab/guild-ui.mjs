import {channelUI} from './channel-ui.mjs';
import {getMemberTopRole} from '../src/utils/covoModel.ts';
const labels={owner:'所有者',mod:'管理者',member:'メンバー',reader:'閲覧のみ',ban:'BAN中'};
const notices={membership:'参加状況や権限が変わりました。最新の一覧をご確認ください。',invitation:'招待できませんでした。招待済みか、参加条件が変わりました。',full:'満員か、招待の有効期限が切れています。',title:'名前は1〜40文字で入力してください。'};
export function guildUI({desktop,receiptPaused,secondary,profiles,local,leave,uid,client,call,keys,agreement,sign,live,run,action,form,header,list,chat,hint,back,navigate,connection}){
 let room=null,active=false,draft='',share;
 let displayNames=new Map(),nameColors={},serverProfiles={},renderedRoom,renderedRevision;
 const channel=channelUI({desktop,receiptPaused,secondary,notify:message=>{if(chat.parentElement.renderThread)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));else hint.textContent=message;},profiles:()=>Object.fromEntries(Object.entries({...profiles?.(),...serverProfiles}).map(([id,p])=>[id,p.value])),nickname:actor=>displayNames.get(actor),nameColors:()=>nameColors,local,leave,client,call,keys,agreement,sign,live,run,chat,hint,form,action});
 let talking=false,selected=null,overviewGeneration=0,roleCatalog;
 const overviews=new Map();
 function invalidateOverview(){overviews.clear();overviewGeneration++}
 const clear=()=>{talking=false;roleCatalog=undefined;channel.close()};
 const api=(cmd,fields={})=>call('guild',{cmd,client,room,...fields});
 function text(parent,value,tag='p'){
  const el=document.createElement(tag);el.textContent=value;
  el.style.cssText='overflow-wrap:anywhere;margin:10px 0;line-height:1.5';
  parent.append(el);return el;
 }
 function row(parent){
  const el=document.createElement('div');
  el.dataset.serverRow='';
  parent.append(el);return el;
 }
 function button(parent,label,fn,primary=false){
  const el=action(parent,label,fn,primary);
  el.style.cssText='width:auto;min-height:40px;margin:2px 0;padding:8px 13px;overflow-wrap:anywhere';
  return el;
 }
 function reconnectRequest(){
  return active&&room?{room,rolesRevision:roleCatalog?.room===room&&roleCatalog.roles.length?roleCatalog.rev:undefined,history:talking?channel.historyRequest(selected??room):undefined}:undefined;
 }
 function reconnected(me,request,view){
  const now=reconnectRequest();
  const reply=now&&request&&view&&request.room===now.room&&request.history?.room===now.history?.room?
   {view,historyRequest:request.history}:undefined;
  if(reply?.view.rolesUnchanged){
   const catalog=roleCatalog;
   if(!catalog||catalog.room!==room||catalog.rev!==reply.view.rev||catalog.rev!==request.rolesRevision)return show(me);
   const {rolesUnchanged:_,...view}=reply.view;
   reply.view={...view,roles:catalog.roles};
  }
  return show(me,undefined,undefined,false,reply);
 }
 async function show(me,updated,initialHistory,profileRefresh=false,bundled){
  const source=connection(),generation=overviewGeneration;
  const reusable=!updated||overviews.get(room)?.data===updated;
  const historyRequest=bundled?.historyRequest??(!updated&&room&&talking&&!profileRefresh?channel.historyRequest(selected??room):undefined);
  const result=bundled?.view??updated??await api(room?'show':'index',profileRefresh?{profileRefresh:true}:{history:historyRequest});
  const {history,...overview}=result;
  // Keep the directory separate from channel history.
  let data=history===undefined?result:overview;
  const fetchedHistory=historyRequest||updated?history:undefined;
  if(data.error){invalidateOverview();hint.textContent=notices.membership;room=null;data=await api('index')}
  if(!active||!list.isConnected)return;
  if(!room||!reusable)invalidateOverview();
  else if(source&&source===connection()&&generation===overviewGeneration){
   overviews.delete(room);
   // Only retain encrypted fields from the first page of the main channel.
   // Bound to three live-session entries, at most 96 KiB each.
   const posts=new Map();
   const page=initialHistory??fetchedHistory;
   if(selected===room&&talking&&!page?.error){
    let budget=96*1024;
    for(const {id,sig,box,body} of page?.page??[]){
     if(!body||!box||!sig||posts.size>=30)continue;
     budget-=body.length+box.length+sig.length+id.length;
     if(budget<0)break;
     posts.set(id,{sig,box,body});
    }
   }
   overviews.set(room,{source,data,posts});
   if(overviews.size>3)overviews.delete(overviews.keys().next().value);
  }
  if(room&&Array.isArray(data.roles))
   roleCatalog={room,rev:data.rev,roles:data.roles};
  const child=data.channels?.find(c=>c.id===selected);
  if(selected&&selected!==room&&!child){clear();selected=null}
  serverProfiles=data.profiles??{};
  displayNames=new Map((data.people??[]).map(p=>[p.uid,p.nickname||serverProfiles[p.uid]?.value?.displayName||profiles?.()?.[p.uid]?.value?.displayName||p.name]));
  const memberRoles=Object.create(null);
  for(const grant of data.grants??[])(memberRoles[grant.uid]??=[]).push(grant.role);
  const directory={roles:data.roles,memberRoles,memberRoleOrder:data.roleOrder};
  nameColors=Object.fromEntries(Object.keys(memberRoles).map(id=>[id,getMemberTopRole(directory,id)?.color]));
  const sameMembership=room===renderedRoom&&data.rev===renderedRevision;
  renderedRoom=room;renderedRevision=data.rev;
  navigate?.(room,{...data,selected:talking?selected:null});
  const expanded=list.querySelector('details[data-invite]')?.open;
  const modern=!!chat.parentElement.renderThread;
  const notify=message=>{
   if(modern)window.dispatchEvent(new CustomEvent('next-system-notice',{detail:{uid,message}}));
   else hint.textContent=message;
  };
  if(!room)clear();
  list.replaceChildren();
  list.hidden=modern&&talking;
  if(modern)list.dataset.nextServerPanel=room?'members':'directory';
  const top=document.createElement('header');top.dataset.serverPageHeader='';list.append(top);
  const heading=document.createElement('div');top.append(heading);
  text(heading,room?'メンバー管理':'サーバー一覧','h1');
  if(room)text(heading,data.title+' · '+data.people.filter(member=>member.role!=='ban').length+' / 30人','p');
  const bar=row(top);
  const openChannel=(id,view)=>{
   selected=id;room=id;talking=true;return show(me,view);
  };
  if(room){
   button(bar,'サーバー一覧',async()=>{clear();room=selected=null;await show(me)});
   if(modern)button(bar,'チャンネルに戻る',()=>{talking=true;selected??=room;return show(me,data)},true);
  }else if(!modern)button(bar,'フレンドに戻る',async()=>{clear();active=false;room=null;await back()});
  async function change(cmd,fields={}){
   const result=await api(cmd,{view:true,rev:data.rev,...fields});
   if(result.error){hint.textContent=notices[result.error];if(result.error==='membership')room=null}
   else if(cmd==='leave')room=null;
   else if(cmd==='create'||cmd==='join'){room=result.room;draft='';if(modern){selected=room;talking=true}}
   await show(me,result.view);
  }
  if(!room){
   header.textContent='サーバー';
   const invited=data.rows.filter(x=>x.ticket);
   const columns=document.createElement('div');columns.dataset.serverDirectoryGrid='';list.append(columns);
   const joined=document.createElement('section');joined.dataset.serverSection='';columns.append(joined);
   const create=document.createElement('section');create.dataset.serverSection='';columns.append(create);
   const invites=document.createElement('section');invites.dataset.serverSection='';
   const avatar=(parent,name,src,color,person=false)=>{
    const badge=text(parent,'','span');badge.dataset.directoryAvatar=person?'person':'server';
    badge.setAttribute('aria-hidden','true');badge.style.backgroundColor=color||'#354961';
    badge.textContent=Array.from(name).slice(0,person?1:3).join('');
    if(src&&/^data:image\//.test(src)){
     const img=document.createElement('img');img.alt='';img.src=src;
     img.onerror=()=>img.remove();badge.append(img);
    }
   };
   if(invited.length){columns.before(invites);text(invites,'届いた招待','h2')}
   for(const item of invited){
    const line=row(invites);
    line.dataset.directoryInvite='';
    avatar(line,item.title,item.icon,item.accent);
    const details=document.createElement('div');line.append(details);
    text(details,item.title,'strong');
    const from=text(details,'','small'),person=profiles?.()?.[item.senderId]?.value;
    const name=person?.displayName||item.sender;
    avatar(from,name,person?.avatarUrl,person?.avatarColor,true);
    from.append(name+' さんからの招待');
    const fields={room:item.room,ticket:item.ticket};
    button(line,'参加する',()=>change('join',fields),true);
    button(line,'見送る',()=>change('decline',fields));
   }
   if(invited.length)text(invites,'参加後に届くメッセージから読めます。以前の内容が必要な場合は、メンバーに再送を依頼してください。','small');
   text(joined,'参加中のサーバー','h2');
   if(!data.rows.some(x=>!x.ticket))text(joined,'まだ参加しているサーバーはありません。');
   for(const item of data.rows.filter(x=>!x.ticket)){
    const line=row(joined);line.dataset.serverEntry='';
    avatar(line,item.title,item.icon,item.accent);
    button(line,item.title,async()=>{if(modern)return openChannel(item.room);room=item.room;await show(me)});
    text(line,item.ownerId===uid?'あなたが作成':item.role==='owner'?'管理者':labels[item.role],'small');
   }
   text(create,'サーバーを作成','h2');
   text(create,'名前を決めて、フレンドを招待しましょう。','p');
   const input=form(create,'サーバー名','例　放課後の部屋','作成する',title=>change('create',{room:'srv/'+crypto.randomUUID(),title}));
   input.maxLength=40;input.value=draft;input.oninput=()=>draft=input.value;
   return;
  }
  header.textContent=data.title;
  const timed=data.people.some(m=>m.uid===uid&&m.timeout>Date.now());
  const owner=data.role==='owner',mod=data.role==='mod'&&!timed;
  const people=data.people.filter(m=>m.role!=='ban');
  if(talking){
   button(list,'メンバー管理',async()=>{clear();await show(me)});
   text(list,'# '+(child?.title??'一般'),'h3');
   chat.dataset.channelName=child?.title??'一般';
   if(child?.kind==='voice'||child?.kind==='forum'){channel.close();return}
   if(profileRefresh&&sameMembership&&channel.repaint(selected??room))return;
   await channel.load(selected??room,{initialHistory:initialHistory??fetchedHistory,initialSeen:fetchedHistory?historyRequest?.seen:undefined});return;
  }
  if(!modern)button(list,'# 一般',()=>openChannel(room,data),true);
  if(data.role!=='reader'&&!timed){
   const candidates=me.rows.filter(x=>x.accepted&&!data.people.some(m=>m.uid===x.uid));
   const section=document.createElement('details');section.dataset.invite='';section.open=!!expanded;list.append(section);
   text(section,'フレンドを招待','summary').style.cursor='pointer';
   text(section,'招待は7日間有効です。','small');
   const shared=row(section);shared.dataset.shareLink='';
   const shareRoom=room;
   const link=document.createElement('input');
   link.setAttribute('aria-label','リンクを共有');link.readOnly=true;link.hidden=true;
   const updateLink=code=>{
    share={room:shareRoom,code};
    link.value=code?location.origin+'/?invite='+code+'#talk':'';
    link.hidden=copy.hidden=revoke.hidden=!code;
   };
   button(shared,'共有招待リンクを作成',async()=>{
    const result=await api('shareCreate');
    if(!result.code){hint.textContent='招待リンクを作成できませんでした。権限と定員を確認してください。';return}
    updateLink(result.code);link.focus();link.select();notify('共有招待リンクを作成しました。');
   });
   const copy=button(shared,'リンクをコピー',async()=>{
    try{await navigator.clipboard.writeText(link.value);notify('招待リンクをコピーしました。')}
    catch{link.focus();link.select();hint.textContent='選択したリンクをコピーしてください。'}
   });
   const revoke=button(shared,'共有リンクを無効にする',async()=>{
    const result=await api('shareRevoke',{code:new URL(link.value).searchParams.get('invite')});
    if(!result.ok){hint.textContent='招待リンクを無効にできませんでした。';return}
    updateLink(null);notify('共有招待リンクを無効にしました。');
   });
   link.hidden=copy.hidden=revoke.hidden=true;shared.append(link);
   if(share?.room===shareRoom)updateLink(share.code);
   section.ontoggle=()=>{if(section.open&&share?.room!==shareRoom)void run(async()=>{
    if(!section.isConnected||share?.room===shareRoom)return;
    const saved=await api('shareGet');if(section.isConnected&&!saved.error)updateLink(saved.code);
   })};
   if(!candidates.length)text(section,'招待できるフレンドがいません。');
   for(const f of candidates){
    const sent=data.pending.find(i=>i.recipient===f.uid);
    const line=row(section);
    text(line,'@'+f.name,'strong').style.flex='1';
    if(sent){const code=data.pending.find(i=>i.recipient===f.uid)?.ticket;if(code)text(line,code,'code')}
    button(line,sent?'招待を取り消す':'招待する',()=>change(sent?'cancel':'invite',{target:f.uid,ticket:sent?.ticket}),!sent).disabled=!sent&&people.length>=30;
   }
  }
  const roster=document.createElement('section');roster.dataset.serverSection='';list.append(roster);
  text(roster,'メンバー','h2');
  for(const m of data.people){
   const target=m.uid,line=row(roster);
   text(line,'@'+m.name+(target===uid?'（自分）':''),'strong').style.flex='1';
   text(line,labels[m.role],'small');
   if(m.role==='ban'){
    button(line,'BANを解除',()=>change('unban',{target}));continue;
   }
   const delegated=data.power?.kick&&!timed&&data.role!=='reader'&&m.role==='member'&&!m.protected;
   if(target===uid||m.role==='owner'||(!owner&&!delegated&&!(mod&&m.role!=='mod')))continue;
   const detail=document.createElement('details');line.append(detail);
   text(detail,'管理','summary').style.cursor='pointer';
   detail.ontoggle=()=>{detail.style.width=detail.open?'100%':'auto'};
   if(owner)for(const role of ['mod','member','reader'])if(role!==m.role){
    button(detail,labels[role]+'に変更',async()=>{
     if(role!=='mod'||confirm('@'+m.name+' にメンバーの退出・BANを許可しますか？'))await change('role',{target,role});
    });
   }
   for(const [cmd,label,help] of [['kick','退出させる','再招待できます。'],['ban','BANする','解除するまで再参加できません。']]){
    if(cmd==='ban'&&!owner&&!mod)continue;
    button(detail,label,async()=>{if(confirm('@'+m.name+' をサーバーから退出させますか？ '+help))await change(cmd,{target})});
   }
  }
  if((data.ownerId??(owner?uid:null))!==uid)button(list,'サーバーを退出',async()=>{
   if(confirm('「'+data.title+'」から退出しますか？ 再参加には新しい招待が必要です。'))await change('leave',{target:uid});
  });
 }
 return {restoreHistory:()=>active&&talking&&selected?channel.load(selected,{restored:true}):undefined,desktopPost:channel.desktopPost,reconnectRequest,reconnected,confirmSibling:channel.confirmSibling,pauseReceipts:channel.pauseReceipts,resumeReceipts:channel.resumeReceipts,observeTyping:channel.observeTyping,typing:channel.typing,cancelTyping:channel.cancelTyping,clear,update:async rooms=>{const room=selected;if(talking&&rooms.has('restored/'+room))await channel.load(room,{restored:true});else if(talking&&rooms.has('edit/'+room))await channel.load(room);else if(talking){if(rooms.has("starting/"+room))channel.starting();if(rooms.has("keys/"+room))channel.prepare();if(rooms.has(room))await channel.changed();for(const delta of rooms)if(delta?.room===room)await channel.push(delta)}},viewing:(id,which)=>active&&talking&&room===id&&selected===which&&!!chat.querySelector('[data-timeline]'),get active(){return active},get room(){return room},exit(keepDirectory=false){
   share=undefined;
   if(!keepDirectory||!connection())invalidateOverview();
   clear();active=false;room=null;
  },show,refreshProfiles:me=>show(me,undefined,undefined,true),invalidateOverview,open:async (me,id=null,talk=false,view,which=id,reuse=false,returning=false)=>{
   const overview=overviews.get(id);
   let cached;
   // Text and announcement histories authorize the selected channel themselves.
   if(reuse&&active&&talking&&room===id&&overview?.source&&overview.source===connection()&&
      !overview.data.people.some(person=>person.timeout)){
    const child=overview.data.channels?.find(item=>item.id===which);
    if(which===id||child&&[null,undefined,'text','announcement'].includes(child.kind))cached=overview.data;
   }
   if(room!==id||!talk||selected!==which)clear();
   selected=which;
   active=true;room=id;talking=talk;
   // A visited server's overview is shown only after a fresh, authorized
   // history response for its main channel confirms the current access.
   if(returning&&id===which&&overview?.source&&overview.source===connection()&&
      !overview.data.people.some(person=>person.timeout)){
    const generation=overviewGeneration;
    const cachedPosts=overview.posts.size?[...overview.posts.keys()]:undefined;
    const history=await call('channel',{room:id,cmd:'history',client,push:true,cursors:true,after:0,overview:true,cachedPosts});
    if(!live())return;
    if(!history.error&&history.role===overview.data.role&&history.guildRevision===overview.data.rev&&generation===overviewGeneration&&overview.source===connection()){
     // A miss or changed signature falls back to a full authorized snapshot.
     // openPost still verifies and decrypts every row using the current keys.
     const complete=history.page?.every(row=>{
      if(!row.reuse)return true;
      const post=overview.posts.get(row.id);
      if(!post||post.sig!==row.sig)return false;
      row.body=post.body;row.box=post.box;return true;
     });
     if(complete)return show(me,overview.data,history);
    }
    invalidateOverview();
   }
   try{await show(me,cached??view)}
   catch(error){
    if(!cached||error.message!=='membership')throw error;
    invalidateOverview();
    await show(me);
   }
  }};
}
