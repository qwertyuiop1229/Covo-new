import {Identity,AccountPicker} from '../src/components/AccountPicker';
import {requiresRecentControl} from './control-access.mjs';
import {AppNotifications} from '../src/components/AppNotifications';
import {PlatformOperations} from '../src/components/PlatformOperations';
import {PlatformReports} from '../src/components/PlatformReports';
import {PlatformRecoverySupport} from '../src/components/PlatformRecoverySupport';
import {ServerList} from './server-list';
import {PlatformGrants,PlatformAudit} from '../src/components/PlatformManagement';
import {PlatformControlError} from '../src/platformError';
export {PlatformControlError};
import {PlatformStorage} from '../src/components/PlatformStorage';
export {requestPlatform as requestPlatformWithTimeout};
import {restrictedFeatures} from '../src/types/accountAccess';
import {useState,useEffect,useCallback} from 'react';

import {reauthenticateWithPopup,type User} from 'firebase/auth';
import {auth,googleProvider} from '../admission/auth-bridge';
import {PlatformDiagnostics} from '../src/components/PlatformDiagnostics';
declare const LOCAL:boolean;
// Reviewer documents require a verified Google session, including accounts
// that also have a password linked for ordinary chat.
export const platformReauthentication=(user:User)=>user.providerData.some(provider=>provider.providerId==='google.com')?'google':undefined;
export async function confirmPlatformUser(user:User,_password:string){
 if(auth.currentUser!==user||!platformReauthentication(user))throw new PlatformControlError(401,'reauthentication-required');
 await reauthenticateWithPopup(user,googleProvider);
 if(auth.currentUser!==user)throw new PlatformControlError(401,'reauthentication-required');
 await user.getIdToken(true);
}
async function invoke(data:{cmd:string;[key:string]:unknown},signal?:AbortSignal){
 const user=auth.currentUser;
 if(!user)throw Error('login');
 if(requiresRecentControl(data)){
  const info=await user.getIdTokenResult();
  if(auth.currentUser!==user||signal?.aborted)throw Error('login');
  if(info.signInProvider!=='google.com'||Date.now()-Date.parse(info.authTime)>=285000)await confirmPlatformUser(user,'');
 }
 const token=await user.getIdToken();
 if(auth.currentUser!==user||signal?.aborted)throw Error('login');
 const url=LOCAL?'http://127.0.0.1:8795':'https://covo-next-chat.astro-fray-server.workers.dev';
 const response=await fetch(url+'/direct',{method:'POST',body:JSON.stringify({...data,op:'control'}),headers:{Authorization:'Bearer '+token},redirect:'error',cache:'no-store',signal:signal??AbortSignal.timeout(12000)});
 if(auth.currentUser!==user)throw new PlatformControlError(401,'reauthentication-required');
 if(!response.ok){
  const result=await response.json().catch(()=>undefined);
  throw new PlatformControlError(response.status,response.status===428?'reauthentication-required':typeof result?.error==='string'?result.error:undefined);
 }
 return response.json();
}
export function requestPlatform(user:unknown,cmd:string,signal:AbortSignal,data?:object){
 if(auth.currentUser!==user)throw Error('login');
 if(cmd.startsWith('messageDelete/'))return invoke({cmd:'messageDelete',uid:cmd.slice(14),data},signal);
 const sub=/^servers\/(srv\/[-\w]+)\/(administration|deletion)(?:\?(.*))?$/.exec(cmd);
 if(sub)return invoke({cmd:sub[2]==='administration'?'serverAdmin':'serverDelete',uid:sub[1],member:new URLSearchParams(sub[3]).get('member'),data},signal);
 if(cmd.startsWith('servers/'))return invoke({cmd:'serverEdit',uid:cmd.slice(8),data},signal);
 if(cmd.startsWith('servers?'))return invoke({cmd:'servers',after:new URLSearchParams(cmd.split('?')[1]).get('after')??''},signal);
 if(cmd.startsWith('grants/'))return invoke({cmd:'grants',uid:cmd.slice(7),data},signal);
 if(cmd.startsWith('audit?')){
  const q=new URLSearchParams(cmd.slice(6));
  return invoke({cmd:'audit',action:q.get('action')??'',after:q.get('after')??''},signal);
 }
 return invoke({cmd,data},signal);
}
type Row={nextSize?:number;hasNext?:boolean;displayName?:string;avatarUrl?:string;limits?:string;feature?:string;uid:string;name:string;disabled:number;until?:number;hours?:number;banned?:boolean;revision:number};
function Accounts({notify}:{notify:(message:string)=>void}){
 const [pages,setPages]=useState<{after:string;pageSize:number}[]>([]);
 const [more,hasMore]=useState(false);
 const [rows,list]=useState<Row[]>([]),[selected,choose]=useState<Row>(),[busy,set]=useState(false),[message,note]=useState('');
 async function load(uid='',change?:Row,after='',previous=false){
  const pageSize=previous?pages.at(-2)?.pageSize??30:after?rows.at(-1)?.nextSize??30:30;
  set(true);note('');
  try{
   const data:Row[]=change?.feature?await invoke({cmd:'limit',includeAccount:true,uid:change.uid,revision:change.revision,feature:change.feature,hours:change.hours}):change?await invoke({cmd:'restrict',includeAccount:true,uid:change.uid,revision:change.revision,banned:change.banned,hours:change.hours??0}):await invoke({cmd:'accounts',uid,after,boundedPage:true,pageSize});
   if(!change){
    setPages(previous?pages.slice(0,-1):after?[...pages,{after,pageSize}]:[]);
    hasMore(!uid&&!!data.at(-1)?.hasNext);
    list(data);
   }else list(rows.map(r=>r.uid===uid?data[0]??r:r));
   choose(uid?data[0]:undefined);
   if(change)notify('利用状態を変更しました。');else if(!data.length)notify('該当するアカウントがありません。');
  }catch{choose(undefined);list([]);hasMore(false);note('操作を完了できませんでした。権限と接続を確認して、もう一度お試しください。')}
  finally{set(false)}
 }
 useEffect(()=>{void load()},[]);
 return <fieldset disabled={busy} className="covo-section next-control-accounts space-y-4 min-w-0">
  {auth.currentUser&&<AccountPicker user={auth.currentUser} scope="accounts" disabled={busy} label="アカウントを検索" onPick={p=>void load(p?.uid??'')}/>}
  <section className="next-control-results" aria-label="アカウント一覧">
  <h3>アカウント一覧</h3>
  {!busy&&!rows.length&&!message&&<p className="next-control-empty">表示できるアカウントはありません。</p>}
  <ul className="divide-y divide-[var(--dc-border-subtle)]">{rows.map(r=><li key={r.uid}><button className="control-account-row" aria-pressed={selected===r} onClick={()=>choose(r)}>
  <Identity person={r}/><small className="control-tag" data-tone={r.disabled?'warning':undefined}>{r.disabled?'利用停止中':r.limits&&r.limits!=='{}'?'一部制限中':'利用可能'}</small></button></li>)}</ul>
  {(!!pages.length||more)&&<div className="flex items-center gap-2 text-sm">
   {!!pages.length&&<button className="covo-secondary" onClick={()=>void load("",undefined,pages.at(-2)?.after??'',true)}>前のページ</button>}
   {pages.length+1} ページ
   {more&&<button className="covo-secondary" onClick={()=>void load("",undefined,rows.at(-1)?.name)}>次のページ</button>}
  </div>}
  </section>
  {selected&&<form key={selected.uid+selected.revision} className="next-control-edit flex flex-wrap items-end gap-2" onSubmit={e=>{
   e.preventDefault();const form=new FormData(e.currentTarget),mode=form.get('mode'),banned=mode!=='active',hours=mode==='suspended'?Number(form.get('hours')):0;
   if(!hours&&!selected.until&&banned===!!selected.disabled)return notify('利用状態に変更はありません。');
   if(confirm('@'+selected.name+' を「'+(hours?hours+'時間の一時停止':banned?'無期限停止':'利用可能')+'」に変更しますか？'))void load(selected.uid,{...selected,banned,hours});
  }}><p className="break-all">{selected.name} · {selected.uid}{selected.until?' · '+new Date(selected.until*1000).toLocaleString('ja-JP')+'まで':''}</p><label className="grid gap-1 text-sm">変更後の利用状態
   <select name="mode" className="covo-field" defaultValue={selected.until?(selected.until*1000>Date.now()?'suspended':'active'):selected.disabled?'banned':'active'}><option value="active">利用可能</option><option value="suspended">一時停止</option><option value="banned">無期限停止</option></select></label>
   <label className="grid gap-1 text-sm">一時停止の時間<input name="hours" type="number" min="1" max="720" defaultValue="24" required className="covo-field w-28"/></label>
   <button className="covo-secondary min-h-11">利用状態の変更を確認</button></form>}
  {selected&&<form className="next-control-edit flex flex-wrap items-end gap-2" onSubmit={e=>{
   e.preventDefault();
   const form=new FormData(e.currentTarget),feature=String(form.get('feature')) as keyof typeof restrictedFeatures,hours=Number(form.get('hours'));
   if(confirm('@'+selected.name+' の「'+restrictedFeatures[feature]+'」'+(hours?'を'+hours+'時間制限':'の制限を解除')+'しますか？'))void load(selected.uid,{...selected,hours,feature});
  }}>
   {Object.entries(JSON.parse(selected.limits||'{}')).map(([feature,time])=><p key={feature} className="text-xs w-full">{restrictedFeatures[feature as keyof typeof restrictedFeatures]} · {new Date(Number(time)*1000).toLocaleString('ja-JP')}まで</p>)}
   <label className="grid gap-1 text-sm">機能<select name="feature" className="covo-field">{Object.entries(restrictedFeatures).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
   <label className="grid gap-1 text-sm">制限する時間（0時間で解除）<input name="hours" type="number" min="0" max="720" defaultValue="24" required className="covo-field w-28"/></label>
   <button className="covo-secondary min-h-11">機能制限を確認</button></form>}
  <p role="status">{message}</p>
 </fieldset>
}
const panelHelp:Record<string,string>={
 'アカウント制限':'アカウントを探し、利用状態や機能ごとの制限を確認できます。',
 '診断情報':'端末から届いた診断を確認し、対応状況を管理できます。',
 'ストレージ':'保存した画像とチャット添付の容量・期限を用途別に確認できます。',
 '通報センター':'届いた通報を確認し、対応状況を更新できます。',
 '復旧支援':'アカウントを検索して、端末と復旧の状況を確認できます。',
 'サービス運用':'一時停止、通常時の公開範囲、お知らせ配信を管理します。',
 'サーバー':'サーバーを探し、利用状態やメンバー、チャンネルを管理できます。',
 '運営権限':'運営担当者の権限を確認し、必要に応じて更新できます。',
 '監査ログ':'運営コンソールで行われた変更を確認できます。',
};
export function Management({children,canSign}:{children:React.ReactNode,canSign:boolean}){
 const [tab,set]=useState('');
 const [messages,noticeQueue]=useState<string[]>([]);
 const clearMessages=useCallback(()=>noticeQueue([]),[]);
 const notify=useCallback((message:string)=>noticeQueue(previous=>[...previous,message]),[]);
 useEffect(()=>{
  const receive=(event:Event)=>{
   const detail=(event as CustomEvent).detail;
   if(detail?.uid!==auth.currentUser?.uid||!detail?.message)return;
   event.preventDefault();notify(detail.message);
  };
  window.addEventListener('covo-review-notice',receive);
  return ()=>window.removeEventListener('covo-review-notice',receive);
 },[notify]);
 const [rights,grant]=useState<Record<string,boolean>>({});
 const [notice,note]=useState('');
 const [loaded,setLoaded]=useState(false);
 const [refresh,recheck]=useState(0);
 const user=auth.currentUser;
 useEffect(()=>{
  if(!user)return;
  const controller=new AbortController();
  void invoke({cmd:'rights'},controller.signal).then(r=>{
   if(!controller.signal.aborted){grant(r);setLoaded(true);note('')}
  },()=>{if(!controller.signal.aborted)note('接続と運営権限を確認してください。')});
  return ()=>controller.abort();
 },[user,refresh]);
 const required:Record<string,string>={'登録申請':'registrationAllowed','アカウント制限':'manageAccounts','診断情報':'readDiagnostics','ストレージ':'readStorage','通報センター':'readReports','復旧支援':'inspectRecovery','サービス運用':'manageOperations','サーバー':'listServers','運営権限':'manageGrants','監査ログ':'readAudit'};
 const allowed=Object.keys(required).filter(name=>name==='登録申請'&&(canSign||rights.grantRoot)||rights[required[name]]===true);
 const active=allowed.includes(tab)?tab:allowed[0];
 return <div className="next-control-layout"><nav aria-label="運営メニュー" className="next-control-nav">{allowed.map(t=><button key={t} className={active===t?'covo-primary min-h-11':'covo-secondary min-h-11'} aria-pressed={active===t} onClick={()=>set(t)}>{t}</button>)}</nav>
 <section className="next-control-panel" aria-label={active??'運営権限'}>
 <header className={active==='登録申請'?'next-control-heading simple':'next-control-heading'}>
  <h2 className="next-control-title">{active ?? '運営メニュー'}</h2>
  {active&&panelHelp[active]&&<p className="control-help">{panelHelp[active]}</p>}
 </header>
 {notice&&<p role="alert">{notice}</p>}
 {!active&&!notice&&<p role="status">{loaded?'利用できる項目はありません。':'運営権限を確認しています…'}</p>}
 <div hidden={active!=='登録申請'} className="space-y-4">{children}</div>
 {active==='通報センター'&&auth.currentUser&&<PlatformReports user={auth.currentUser} canManage={!!rights.manageReports} notify={notify}/>}
 {active==='サービス運用'&&auth.currentUser&&<PlatformOperations user={auth.currentUser} notify={notify}/>}
 {active==='復旧支援'&&auth.currentUser&&<PlatformRecoverySupport user={auth.currentUser}/>}
 {active==='サーバー'&&auth.currentUser&&<ServerList user={auth.currentUser} notify={notify}/>}
 {active==='運営権限'&&auth.currentUser&&<PlatformGrants notify={notify} handleLookup user={auth.currentUser} onOwnGrantChange={()=>{grant({});set('');recheck(n=>n+1)}}/>}
 {active==='監査ログ'&&auth.currentUser&&<PlatformAudit user={auth.currentUser}/>}
 {active==='アカウント制限'&&<Accounts notify={notify}/>}
 {active==='ストレージ'&&rights.readStorage===true&&auth.currentUser&&<PlatformStorage user={auth.currentUser} categorized/>}
 {active==='診断情報'&&auth.currentUser&&<PlatformDiagnostics user={auth.currentUser} canExport={rights.exportDiagnostics===true} canManage={rights.manageDiagnostics===true} canDelete={rights.manageDiagnostics===true} notify={notify}/>}</section>{user&&<AppNotifications key={user.uid} account={user.uid} systemMessages={messages} clearSystemMessages={clearMessages}/>}</div>
}
