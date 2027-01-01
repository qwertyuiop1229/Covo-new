import {useThreadPolicy} from '../admission/useThreadPolicy';
import {Archive, Ellipsis, MessageCircle, Pencil, Server as ServerIcon, ShieldBan, UserRound, X} from 'lucide-react';
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type Dispatch} from 'react';
import {AvatarWithStatus} from '../src/components/AvatarWithStatus';
import {ProfileBannerPhoto,ProfilePhoto} from '../src/components/ProfilePhoto';
import {LastOnline} from '../src/components/LastOnline';
import type {CovoAction, CovoState} from '../src/state/covoReducer';
import type {User} from '../src/types/covo';
import {dmProfileOnDesktop,saveDmProfileOnDesktop,saveProfilePreference,useProfilePreference} from '../src/utils/profilePreferences';
import {ProfileNote} from './profile-note';
import {nextAction} from './actions';
import {useRightPaneWidth} from './right-pane-width';
import './profile.css';

type Controls = {user:User; state:CovoState; dispatch:Dispatch<CovoAction>; onClose?:()=>void};
type Section = 'overview'|'servers'|'friends';
type Details = {accepted:number|null; servers:string[]; friends:string[]};

const recentDetails = new Map<string,{expires:number;value?:Details;request:Promise<Details>}>();

function useProfileDetails(state:CovoState,peer:string,enabled:boolean,retry=0){
 const paused=!!useThreadPolicy(state.currentUserId)?.profileDetails;
 enabled=enabled&&!paused;
 const [result,setResult]=useState<{key:string;details?:Details}>();
 const key=JSON.stringify([state.currentUserId,peer,
  state.servers.map(server=>server.id).sort(),
  state.friends.filter(item=>item.type==='friend').map(item=>item.userId).sort()]);
 useEffect(()=>{
  if(!enabled)return;
  let active=true;
  let entry=recentDetails.get(key);
  if(retry||!entry||entry.expires<Date.now()){
   const request=nextAction('profileDetails',{peer}).then(data=>{
    if(!Array.isArray(data?.servers)||!Array.isArray(data?.friends))throw Error('profile details unavailable');
    return data as Details;
   });
   entry={request,value:entry?.value,expires:Date.now()+15000};
   if(recentDetails.size>=12)recentDetails.delete(recentDetails.keys().next().value!);
   recentDetails.set(key,entry);
  }
  const current=entry;
  void current.request.then(details=>{current.value=details;if(active)setResult({key,details})}).catch(()=>{
   if(recentDetails.get(key)===current)recentDetails.delete(key);
   if(active)setResult({key});
  });
  return ()=>{active=false};
 },[enabled,key,peer,retry]);
 return {paused,details:enabled?(result?.key===key?result.details:recentDetails.get(key)?.value):undefined,failed:enabled&&result?.key===key&&!result.details};
}

const showProfile=(dispatch:Controls['dispatch'],userId:string,section?:'servers'|'friends')=>
 dispatch({type:'SET_MODAL',modal:{type:'full_profile',userId,section}});
const statusLabels={online:'オンライン',idle:'離席中',dnd:'取り込み中',offline:'オフライン'};
const friendDate = new Intl.DateTimeFormat('ja-JP',{dateStyle:'long'});
// Display a fixed date on all devices for friendships predating the record.
const legacyFriendDate = '2026年12月30日';

export function ProfileMenu({user,state,dispatch,onClose,insideDetails}:Controls & {insideDetails?:boolean}){
 const menu=useRef<HTMLDetailsElement>(null);
 const [inviting,setInviting]=useState(false);
 const invitePicker=useRef<HTMLDialogElement>(null);
 useLayoutEffect(()=>{if(inviting&&!invitePicker.current?.open)invitePicker.current?.showModal()},[inviting]);
 const [pending,setPending]=useState<string>();
 const ignored=useProfilePreference(state.currentUserId,user.id,'ignore')==='1';
 const self=user.id===state.currentUserId;
 const relation=state.friends.find(item=>item.userId===user.id);
 const blocked=relation?.type==='blocked';
 const targets=state.servers.filter(server=>!server.memberIds.includes(user.id)&&
  server.memberPermissions?.[state.currentUserId]?.createInvites!==false);
 function closeMenu(){if(menu.current)menu.current.open=false;setInviting(false)}
 useEffect(()=>{
  const dismiss=(event:PointerEvent)=>{
   if(!invitePicker.current?.open&&menu.current?.open&&!event.composedPath().includes(menu.current))closeMenu();
  };
  document.addEventListener('pointerdown',dismiss);
  return ()=>document.removeEventListener('pointerdown',dismiss);
 },[]);
 function finish(action:CovoAction){
  closeMenu();onClose?.();dispatch(action);
 }
 function invite(serverId:string){
  setPending(serverId);
  dispatch({type:'INVITE_USER_TO_SERVER',serverId,userId:user.id,done:ok=>{
   setPending(undefined);
   if(ok)closeMenu();
   dispatch({type:'SHOW_TOAST',message:ok?'サーバーに招待しました。':'招待を送れませんでした。参加状況や招待権限をご確認ください。'});
  }});
 }
 return <details ref={menu} className="covo-profile-menu" onKeyDown={event=>{
  if(event.key==='Escape'&&menu.current?.open){
   event.preventDefault();event.stopPropagation();closeMenu();menu.current.querySelector('summary')?.focus();
  }
 }}>
  <summary className="covo-icon" aria-label="プロフィールの操作" title="プロフィールの操作"><Ellipsis size={18}/></summary>
  <div className="covo-profile-menu-items">
   {!insideDetails&&<button type="button" onClick={()=>finish({type:'SET_MODAL',modal:{type:'full_profile',userId:user.id}})}><UserRound size={16}/>プロフィール全体を表示</button>}
   {self?<button type="button" onClick={()=>finish({type:'SET_MODAL',modal:{type:'settings',tab:'profile'}})}><Pencil size={16}/>プロフィールを編集</button>:<>
    {!blocked&&<>
     {relation?.type==='friend'&&<button type="button" aria-expanded={inviting} onClick={()=>setInviting(open=>!open)}><ServerIcon size={16}/>サーバーに招待</button>}
     {inviting&&<dialog ref={invitePicker} className="covo-invite-picker" aria-label="招待先のサーバーを選択"
       onKeyDown={e=>e.stopPropagation()} onClose={()=>closeMenu()} onClick={e=>{if(e.target===e.currentTarget)closeMenu()}}>
       <header><strong>招待先を選択</strong><button type="button" aria-label="閉じる" onClick={closeMenu}><X size={18}/></button></header>
       <p>{user.displayName}さんを招待するサーバーを選んでください。</p>
       <div className="covo-profile-invite-list">
      {targets.length?targets.map(server=><button type="button" key={server.id} disabled={!!pending} onClick={()=>invite(server.id)}>
       <i style={{backgroundColor:server.accentColor}}>{server.iconUrl?<img alt="" src={server.iconUrl}/>:server.shortName}</i>
       {pending===server.id?'送信中…':server.name}</button>):<span>招待できるサーバーがありません</span>}
     </div></dialog>}
     <button type="button" onClick={()=>{
      const ok=saveProfilePreference(state.currentUserId,user.id,'ignore',ignored?'':'1');
      closeMenu();
      dispatch({type:'SHOW_TOAST',message:!ok?'設定を保存できませんでした。':ignored?'無視を解除しました。':'この端末でメッセージを折りたたみます。'});
     }}><Archive size={16}/>{ignored?'無視を解除':'無視する'}</button>
    </>}
    <button type="button" className="covo-profile-danger" onClick={()=>{
     if(blocked)finish({type:'REMOVE_FRIEND_RELATION',userId:user.id});
     else if(window.confirm(user.displayName+'さんをブロックしますか？'))finish({type:'BLOCK_USER',userId:user.id});
    }}><ShieldBan size={16}/>{blocked?'ブロックを解除':'ブロック'}</button>
   </>}
  </div>
 </details>;
}

function Identity({user,expanded=false}:Pick<Controls,'user'> & {expanded?:boolean}){
 return <div className="covo-profile-identity">
  <div className="covo-profile-banner" style={{backgroundColor:user.profileBannerPending?undefined:user.bannerColor}}>
   <ProfileBannerPhoto source={user.profileBannerPending?undefined:user.bannerUrl} name={user.displayName}/>
  </div>
  <div className="covo-profile-identity-body">
   <div className="covo-profile-avatar">
    <ProfilePhoto source={user.avatarUrl} label={user.displayName+'のアイコン'}>
     <AvatarWithStatus user={user} size={expanded?96:72} statusSize="lg" ringColor="var(--covo-profile-surface)"/>
    </ProfilePhoto>
   </div>
   <div className="covo-profile-title">
    <strong>{user.displayName}</strong><span>@{user.username}</span>
   </div>
   <div className="covo-profile-status">
    <span>{statusLabels[user.status]}</span>
    {user.status==='offline'&&user.lastOnlineAt&&<LastOnline seconds={user.lastOnlineAt} inline/>}
   </div>
   {user.customStatus&&<p className="covo-profile-status-text">{user.customStatus}</p>}
  </div>
 </div>;
}

const wideQuery='(min-width: 1120px)';
function listenWidth(notify:()=>void){
 const media=matchMedia(wideQuery);
 media.addEventListener('change',notify);
 return ()=>media.removeEventListener('change',notify);
}
const wideSnapshot=()=>matchMedia(wideQuery).matches;

export function DmProfile({user,state,dispatch,container,room}:Controls & {container:HTMLElement;room:string}){
 const wide=useSyncExternalStore(listenWidth,wideSnapshot,()=>false);
 const [desktop,setDesktop]=useState(()=>dmProfileOnDesktop(state.currentUserId));
 const [mobile,setMobile]=useState(false);
 const {width,separator}=useRightPaneWidth('covo-dm-profile-width/'+state.currentUserId,272,232,380);
 const shown=wide?desktop:mobile;
 const friend=state.friends.some(item=>item.userId===user.id&&item.type==='friend');
 const {details,paused}=useProfileDetails(state,user.id,shown&&friend);
 const sharedServers=state.servers.filter(server=>details?.servers.includes(server.id));
 const sharedFriends=state.friends.filter(item=>item.type==='friend'&&details?.friends.includes(item.userId));
 const servers=sharedServers.length;
 const friends=sharedFriends.length;
 const related=servers?'servers':friends?'friends':undefined;
 const trigger=useRef<HTMLButtonElement>(null);
 const closeButton=useRef<HTMLButtonElement>(null);
 const searchDock=useRef<HTMLDivElement>(null);
 useEffect(()=>{
  const toggle=(event:Event)=>{
   trigger.current=(event as CustomEvent<HTMLButtonElement>).detail;
   if(wide)setDesktop(open=>!open);
   else setMobile(open=>!open);
  };
  container.addEventListener('covo-dm-profile',toggle);
  return ()=>container.removeEventListener('covo-dm-profile',toggle);
 },[container,wide]);
 useEffect(()=>saveDmProfileOnDesktop(state.currentUserId,desktop),[state.currentUserId,desktop]);
 useLayoutEffect(()=>{
  const publish=()=>window.dispatchEvent(new CustomEvent('covo-dm-profile-state',{detail:{room,shown,dock:shown&&wide?searchDock.current:null}}));
  const query=(event:Event)=>{if((event as CustomEvent<string>).detail===room)publish()};
  window.addEventListener('covo-dm-profile-query',query);
  publish();
  if(!wide&&shown)closeButton.current?.focus({preventScroll:true});
  return ()=>window.removeEventListener('covo-dm-profile-query',query);
 },[room,shown,wide]);
 useEffect(()=>{if(wide)setMobile(false)},[wide]);
 const close=()=>{
  if(wide)setDesktop(false);else setMobile(false);
  trigger.current?.focus({preventScroll:true});
 };
 return <>
  {!wide&&shown&&<button type="button" className="covo-profile-drawer-scrim" tabIndex={-1} aria-label="プロフィールを閉じる" onClick={close}/>}
  <div className="covo-dm-profile-track" data-open={shown||undefined} aria-hidden={!shown} inert={!shown}
    data-resizing={wide&&separator['data-dragging']||undefined} style={{'--covo-profile-width':width+'px'} as CSSProperties}>
   <aside className="covo-dm-profile" aria-label={user.displayName+'のプロフィール'} onKeyDown={event=>{
    if(event.key==='Escape'&&!wide){event.stopPropagation();close()}
    if(event.key==='Tab'&&!wide){
     const focusable=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), summary')).filter(item=>item.getClientRects().length);
     const edge=event.shiftKey?focusable[0]:focusable.at(-1);
     if(edge===event.target){event.preventDefault();(event.shiftKey?focusable.at(-1):focusable[0])?.focus()}
    }
   }}>
    {wide&&shown&&<div {...separator} aria-label="個チャのプロフィールの幅" className="covo-right-pane-resizer"/>}
    {wide&&<div ref={searchDock} className="covo-dm-search-dock covo-channel-head"/>}
    <div className="covo-dm-profile-card">
     <div className="covo-profile-sidebar-tools">
      <ProfileMenu user={user} state={state} dispatch={dispatch}/>
      <button ref={closeButton} type="button" className="covo-icon" title="閉じる" aria-label="プロフィール欄を閉じる" onClick={close}><X size={18}/></button>
     </div>
     <div className="covo-profile-sidebar-scroll dc-scroll">
      <Identity user={user}/>
      <div className="covo-profile-sidebar-content">
       {paused&&friend&&<p role="status">共通の情報はメンテナンス中です。</p>}
       {related&&<button type="button" className="covo-profile-related" onClick={()=>{if(!wide)close();showProfile(dispatch,user.id,related)}}>
        <span className="covo-profile-related-icons" aria-hidden="true">
         {servers?sharedServers.slice(0,3).map(server=><span key={server.id} className="covo-profile-related-icon" style={{backgroundColor:server.accentColor}}>
          {server.iconUrl?<img src={server.iconUrl} alt="" referrerPolicy="no-referrer"/>:<ServerIcon size={11}/>}
         </span>):sharedFriends.slice(0,3).map(friend=>state.users[friend.userId]?
          <AvatarWithStatus key={friend.userId} user={state.users[friend.userId]} size={18} showStatus={false}/>:<UserRound key={friend.userId} size={17}/>)}
        </span>
        {servers?'共通のサーバーが'+servers+'つあります':'共通のフレンドが'+friends+'人います'}
       </button>}
       {user.joinedAt&&<dl className="covo-profile-dates"><dt>Covo参加日</dt><dd>{user.joinedAt}</dd></dl>}
       {user.bio&&<p className="covo-profile-about">{user.bio}</p>}
      </div>
     </div>
     <footer><button type="button" className="covo-secondary" onClick={()=>{if(!wide)close();showProfile(dispatch,user.id)}}>
      プロフィール全体を表示
     </button></footer>
    </div>
   </aside>
  </div>
 </>;
}

export function FullProfile({user,state,dispatch,onClose,section,isExiting}:Controls & {section?:'servers'|'friends';isExiting?:boolean}){
 const dialog=useRef<HTMLDialogElement>(null);
 const content=useRef<HTMLElement>(null);
 const pull=useRef<{pointerId:number;y:number}|undefined>(undefined);
 const [tab,setTab]=useState<Section>(section??'overview');
 const [retry,reload]=useState(0);
 const [requested,setRequested]=useState(!!section);
 const self=user.id===state.currentUserId;
 const relation=state.friends.find(item=>item.userId===user.id);
 const blocked=relation?.type==='blocked';
 const shouldLoad=!self&&!blocked&&(requested||relation?.type==='friend');
 const {details,failed,paused}=useProfileDetails(state,user.id,shouldLoad,retry);
 useEffect(()=>{
  const el=dialog.current;
  if(el&&!el.open)el.showModal();
  return ()=>{if(el?.open)el.close()};
 },[]);
 const acceptedDate=details?.accepted?friendDate.format(details.accepted*1000)
  :paused?'メンテナンス中':details?legacyFriendDate:failed?'取得できませんでした':'確認中…';
 const close=()=>onClose?.();
 const send=()=>{close();dispatch({type:'OPEN_DM_WITH_USER',userId:user.id})};
 const choose=(next:Section)=>{
  if(next!=='overview')setRequested(true);
  setTab(next);
 };
 const serverRows=state.servers.filter(server=>details?.servers.includes(server.id));
 const commonFriends=state.friends.filter(item=>item.type==='friend'&&details?.friends.includes(item.userId)).flatMap(item=>state.users[item.userId]?[state.users[item.userId]]:[]);
 return <dialog ref={dialog} className="covo-full-profile" aria-label={user.displayName+'のプロフィール全体'} data-exiting={isExiting||undefined}
   onCancel={event=>{event.preventDefault();close()}} onClick={event=>{if(event.target===event.currentTarget)close()}}>
  <article className="covo-full-profile-sheet">
   <header className="covo-full-profile-header"
    onPointerDown={event=>{
     if(event.pointerType!=='touch'||!matchMedia('(max-width: 720px)').matches||event.target instanceof Element&&event.target.closest('button'))return;
     pull.current={pointerId:event.pointerId,y:event.clientY};
     event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerUp={event=>{
     const start=pull.current;
     if(start?.pointerId!==event.pointerId)return;
     pull.current=undefined;
     if(event.clientY-start.y>60)close();
    }}
    onLostPointerCapture={()=>{pull.current=undefined}}
    onPointerCancel={()=>{pull.current=undefined}}>
    <h2>プロフィール</h2>
    <button autoFocus type="button" className="covo-icon" aria-label="詳細プロフィールを閉じる" onClick={close}><X size={19}/></button>
   </header>
   <div className="covo-full-profile-layout" data-section={tab}>
    <div className="covo-full-profile-person">
     <div className="covo-full-profile-summary">
      <Identity user={user} expanded/>
      <div className="covo-full-profile-actions">
       {relation?.type==='friend'&&<button className="covo-primary" type="button" onClick={send}><MessageCircle size={16}/>メッセージ</button>}
       {!self&&!relation&&<button className="covo-primary" type="button" onClick={()=>dispatch({type:'ADD_FRIEND_REQUEST',username:user.username})}><UserRound size={16}/>フレンド申請</button>}
       {relation?.type==='pending_in'&&<button className="covo-primary" type="button" onClick={()=>dispatch({type:'ACCEPT_FRIEND',userId:user.id})}>フレンド申請を承認</button>}
       {!self&&!blocked&&<button className="covo-secondary covo-mobile-shared-servers" type="button" aria-label={details?serverRows.length+'件の共通サーバー':'共通のサーバー'} onClick={()=>{
        choose('servers');
        requestAnimationFrame(()=>content.current?.scrollIntoView({block:'nearest'}));
       }}><ServerIcon size={16}/>サーバー{details&&' '+serverRows.length}</button>}
       <ProfileMenu user={user} state={state} dispatch={dispatch} onClose={close} insideDetails/>
      </div>
     </div>
     <div className="covo-full-profile-meta">
      {(user.joinedAt||relation?.type==='friend')&&<dl className="covo-profile-dates">
       {user.joinedAt&&<div><dt>Covo参加日</dt><dd>{user.joinedAt}</dd></div>}
       {relation?.type==='friend'&&<div><dt>フレンドになった日</dt><dd>{acceptedDate}</dd></div>}
      </dl>}
      {!self&&<ProfileNote key={JSON.stringify([state.currentUserId,user.id])} account={state.currentUserId} peer={user.id}/>}
      {failed&&relation?.type==='friend'&&tab==='overview'&&<button className="covo-secondary" type="button" onClick={()=>reload(value=>value+1)}>再試行</button>}
     </div>
    </div>
    <section ref={content} className="covo-full-profile-content" aria-label="プロフィールの詳細">
     <nav className="covo-profile-tabs" aria-label="プロフィールの表示内容">
      <button type="button" aria-pressed={tab==='overview'} onClick={()=>setTab('overview')}>プロフィール</button>
      {!self&&!blocked&&<>
       <button type="button" aria-pressed={tab==='servers'} aria-label={'共通のサーバー'+(details?' '+serverRows.length:'')} onClick={()=>choose('servers')}><span className="covo-desktop-tab-label">共通の</span>サーバー{details&&' '+serverRows.length}</button>
       <button type="button" aria-pressed={tab==='friends'} aria-label={'共通のフレンド'+(details?' '+commonFriends.length:'')} onClick={()=>choose('friends')}><span className="covo-desktop-tab-label">共通の</span>フレンド{details&&' '+commonFriends.length}</button>
      </>}
     </nav>
     <div className="covo-full-profile-body" key={tab}>
      {tab==='overview'?<div className="covo-full-profile-about">
       <h3>自己紹介</h3>
       {user.bio?<p className="covo-profile-about">{user.bio}</p>:<p className="covo-profile-empty">自己紹介はまだありません。</p>}
      </div>:paused?<p role="status">共通の情報はメンテナンス中です。</p>:failed?<div role="status"><p>共通の情報を取得できませんでした。</p><button className="covo-secondary" type="button" onClick={()=>reload(value=>value+1)}>再試行</button></div>
      :!details?<span role="status">読み込み中…</span>
      :tab==='servers'?(serverRows.length?<ul className="covo-profile-links">{serverRows.map(server=><li key={server.id}>
       <button type="button" onClick={()=>{close();dispatch({type:'SELECT_SERVER',serverId:server.id})}}>
        <span style={{backgroundColor:server.accentColor}}>{server.iconUrl?<img src={server.iconUrl} alt=""/>:server.shortName}</span>{server.name}
       </button>
      </li>)}</ul>:<p>共通のサーバーはありません。</p>)
      :(commonFriends.length?<ul className="covo-profile-links">{commonFriends.map(friend=><li key={friend.id}>
       <button type="button" onClick={()=>showProfile(dispatch,friend.id)}>
        <AvatarWithStatus user={friend} size={30}/>{friend.displayName}
       </button>
      </li>)}</ul>:<div className="covo-profile-empty-state"><UserRound size={21} aria-hidden="true"/><p>共通のフレンドはいません。</p></div>)}
     </div>
    </section>
   </div>
  </article>
 </dialog>;
}
