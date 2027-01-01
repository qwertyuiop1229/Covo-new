import {AppNotifications} from '../src/components/AppNotifications';
import {chatReturnUrl,consoleUrl,otherChatUrl} from './auth-session';
import {finishUiRecovery,isUiAssetFailure,recoverUiAsset,retryUiAsset} from './release-recovery';
import {releaseAsset} from '../src/utils/appRelease';
import {profileColors} from '../full-app/profile-colors';
import {DisplaySettings,useDisplay,attributes} from "./display";
import {Keyboard,Info,MessageSquare,ShieldCheck,Paintbrush,Accessibility,ArrowLeft,ChevronRight,Search,X,User as UserIcon} from 'lucide-react';
import React from 'react';
import {createRoot,type Root} from 'react-dom/client';
import {clearLogin} from './login-ui';
import {auth} from './auth-bridge';
import {loadUi} from '../full-app/ui-modules';
declare const PROTECTED_UI:boolean, LOCAL:boolean;
import {LoginMethods} from './LoginMethods';
import type {User} from 'firebase/auth';
let root:Root|undefined,host:HTMLElement|undefined;
const shell=document.querySelector('main')!;
let restoreAlert:(()=>void)|undefined;
export function clearUI(){
 window.dispatchEvent(new Event('covo-review-end'));
 clearLogin();
 restoreAlert?.();restoreAlert=undefined;
 root?.unmount();host?.remove();root=undefined;host=undefined;shell.hidden=false;
}
export function reviewNotice(message:string){
 const uid=auth.currentUser?.uid;
 if(!uid)return;
 const event=new CustomEvent('covo-review-notice',{detail:{uid,message},cancelable:true});
 if(!window.dispatchEvent(event))return;
 // Approval can replace the console with a standalone confirmation page.
 const container=document.createElement('div'),shadow=container.attachShadow({mode:'open'});
 const css=document.createElement('link');css.rel='stylesheet';css.href=releaseAsset('/account.css');
 const view=document.createElement('div');shadow.append(css,view);document.body.append(container);
 const overlay=createRoot(view);
 overlay.render(<AppNotifications account={uid} systemMessages={[message]}/>);
 const stop=()=>{clearTimeout(timer);window.removeEventListener('covo-review-end',stop);overlay.unmount();container.remove()};
 const timer=setTimeout(stop,8500);
 window.addEventListener('covo-review-end',stop);
}
function mount(parent:HTMLElement){
 const instance=createView(parent);
 host=instance.host;root=instance.root;return root;
}
function createView(parent:HTMLElement){
 const host=document.createElement('div');parent.append(host);
 host.style.width='100%';
 const shadow=host.attachShadow({mode:'open'});
 const css=document.createElement('link');css.rel='stylesheet';css.href=releaseAsset('/account.css');

 const view=document.createElement('div');shadow.append(css,view);
 return {host,root:createRoot(view)};
}
// Account section of src/components/UserSettingsModal.tsx
const tabs=[
  { id: 'text_images', label: 'メッセージ', section: 'app', icon: <MessageSquare className="w-4 h-4" /> },
  { id: 'account', label: 'マイアカウント', section: 'user', icon: <UserIcon className="w-4 h-4" /> },
  { id: 'appearance', label: '外観', section: 'app', icon: <Paintbrush className="w-4 h-4" /> },
  { id: 'accessibility', label: 'アクセシビリティ', section: 'app', icon: <Accessibility className="w-4 h-4" /> },
  { id: 'keybinds', label: 'キーボード操作', section: 'app', icon: <Keyboard className="w-4 h-4" /> },
  { id: 'about', label: 'アプリ情報', section: 'app', icon: <Info className="w-4 h-4" /> },
];
function Account({user,close,parent}:{user:User,close:()=>void,parent:HTMLElement}){
 const [tab,open]=React.useState('account'),[mobileSection,setSection]=React.useState(true);
 const [sidebarSearch,setSidebarSearch]=React.useState('');
 const currentSection=tabs.find(t=>t.id===tab);
 const filteredNav=tabs.filter(t=>t.label.includes(sidebarSearch.trim()));
 const groups=['user','app'].map(key=>({heading:key==='user'?'アカウント':'アプリ',items:filteredNav.filter(t=>t.section===key)}));
 const settingsContent=React.useRef<HTMLDivElement>(null);
 const showSettingsList=()=>setSection(false);
 const openSection=(id:string)=>{open(id);setSection(true);settingsContent.current?.scrollTo(0,0)};
 const prefs=useDisplay(user.uid);
 React.useEffect(()=>{
  const esc=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!e.defaultPrevented&&!e.isComposing)close()};
  window.addEventListener('keydown',esc);
  return ()=>window.removeEventListener('keydown',esc);
 },[close]);
 const name=parent.dataset.handle||user.displayName||'Covo';
 const me={id:user.uid,username:name,displayName:name,status:'online' as const,...profileColors(user.uid),bio:'',joinedAt:''};
 return <div className="settings-shade" {...attributes(prefs)}>
  <div className="animate-dc-settings covo-overlay-pane dc-theme-surface fixed inset-0 z-50 flex flex-col bg-[var(--dc-bg-canvas)]">
      <header className="shrink-0 border-b border-[var(--dc-border-subtle)] bg-[var(--dc-bg-sidebar)]">
        <div className="mx-auto flex min-h-14 max-w-[76rem] items-center gap-3 px-4 sm:min-h-16 sm:px-6">
          {mobileSection && (
            <div className="shrink-0 md:hidden">
              <button type="button" onClick={showSettingsList} aria-label="設定一覧に戻る"
                className="covo-icon"><ArrowLeft size={21} /></button>
            </div>
          )}
          <h1 className="min-w-0 flex-1 truncate text-base font-semibold text-[var(--dc-text-primary)]">
            <span className={mobileSection ? 'hidden md:inline' : ''}>ユーザー設定</span>
            {mobileSection && <span className="md:hidden">{currentSection?.label}</span>}
          </h1>
          <button type="button" onClick={close}
            aria-label="設定を閉じる" title="設定を閉じる (Esc)" className="covo-icon shrink-0"><X size={22} /></button>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-[76rem] flex-1">
        <nav aria-label="設定項目"
          className={`${mobileSection ? 'hidden md:block' : 'block'} covo-settings-pane dc-scroll w-full shrink-0 overflow-y-auto overscroll-contain px-4 pt-5 pb-8 sm:px-6 md:w-[clamp(13rem,23vw,17rem)] md:border-r md:border-[var(--dc-border-subtle)] md:pt-7`}>
          <div className="mx-auto max-w-xl space-y-6">
            <div className="flex h-11 items-center gap-2 rounded-xl border border-[var(--dc-border-subtle)] bg-[var(--dc-bg-input)] px-3 focus-within:border-[var(--dc-brand)]">
              <Search size={16} className="shrink-0 text-[var(--dc-text-muted)]" aria-hidden="true" />
              <input type="text" value={sidebarSearch} onChange={(event) => setSidebarSearch(event.target.value)}
                placeholder="設定を検索" aria-label="設定を検索"
                className="min-w-0 flex-1 bg-transparent text-base text-[var(--dc-text-primary)] outline-none placeholder:text-[var(--dc-text-muted)] md:text-sm" />
              {sidebarSearch && <button type="button" aria-label="検索をクリア" onClick={() => setSidebarSearch('')}
                className="covo-icon -mr-2 shrink-0"><X size={16} /></button>}
            </div>
            {groups.map(({ heading, items }) => items.length > 0 && (
              <section key={heading} aria-label={heading}>
                <h2 className="mb-1.5 px-3 text-xs font-semibold text-[var(--dc-text-muted)]">{heading}</h2>
                <ul className="space-y-0.5">
                  {items.map((item) => (
                    <li key={item.id}>
                      <button type="button" aria-current={tab === item.id ? 'page' : undefined}
                        onClick={() => openSection(item.id)}
                        className={`${tab === item.id
                          ? 'bg-[var(--dc-bg-modifier-selected)] font-semibold text-[var(--dc-text-primary)]'
                          : 'text-[var(--dc-text-secondary)] hover:bg-[var(--dc-bg-modifier-hover)] hover:text-[var(--dc-text-primary)]'
                        } flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors motion-reduce:transition-none md:min-h-10`}>
                        <span className="shrink-0" aria-hidden="true">{item.icon}</span>
                        <span className="flex-1">{item.label}</span>
                        <ChevronRight size={16} className="shrink-0 opacity-60 md:hidden" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {filteredNav.length === 0 && <p role="status" className="px-3 text-sm text-[var(--dc-text-muted)]">一致する設定がありません。</p>}
          </div>
        </nav>

        <div ref={settingsContent}
          className={`${mobileSection ? 'block' : 'hidden md:block'} covo-settings-pane dc-scroll relative min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-24 sm:px-6 md:px-9 md:pt-8 lg:px-12`}>
        <div className="mx-auto max-w-3xl space-y-7">
 {tab==='account'?<>
  <h2 className="text-xl font-bold">マイアカウント</h2>
  {parent.dataset.reviewer===user.uid&&<a className="covo-secondary" href={consoleUrl().href} target="_blank" rel="noopener">運営コンソールを開く</a>}
  <LoginMethods user={user}/>
  <slot/>
 </>:tab==='about'?<>
          {tab === 'about' && <section className="covo-section max-w-xl space-y-4">
            <div className="flex items-center gap-4"><img src="/pwa-192x192.png" alt="" className="size-12 rounded-xl"/>
              <div><h2 className="font-semibold">Covo</h2><p className="text-sm text-[var(--dc-text-secondary)]">バージョン 40M-9C</p></div>
            </div>
            <p className="text-xs text-[var(--dc-text-secondary)]">絵文字イラスト <a className="underline" href="https://github.com/jdecked/twemoji" target="_blank" rel="noopener noreferrer">Twemoji</a>（Twitter, Inc. および協力者。SVGをまとめて配信） · <a className="underline" href="/twemoji-LICENSE.txt" target="_blank" rel="noopener">CC BY 4.0</a></p>
            <p className="text-xs text-[var(--dc-text-secondary)]">絵文字の名称・分類 <a className="underline" href="/twemoji-UNICODE-LICENSE.txt" target="_blank" rel="noopener">Unicode / CLDR</a></p>
 </section>}
 </>:<DisplaySettings uid={user.uid} me={me} tab={tab}/>}
 </div></div></div></div></div>;
}
export function settings(user:User,parent:HTMLElement){
 delete parent.dataset.handle;
 const menu=document.createElement('div'),title=document.createElement('button');
 title.dataset.account='';title.type='button';title.textContent='ユーザー設定';menu.append(title);parent.append(menu);
 title.onclick=()=>{
  if(root||auth.currentUser!==user)return;
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label','ユーザー設定');dialog.style.cssText='padding:0;border:0;width:100%;height:100%;max-width:none;max-height:none;background:transparent';
  menu.append(dialog);dialog.showModal();
  dialog.onclose=()=>{if(host&&dialog.contains(host))clearUI();dialog.remove();title.focus()};
  const view=mount(dialog);
  const options=parent.querySelector<HTMLDetailsElement>('details[data-devices]');
  if(options&&host){
   const here=host,from=options.parentElement!;
   here.append(options);
   dialog.addEventListener('close',()=>{if(here.contains(options)&&menu.isConnected){options.open=false;from.append(options)}});
  }
  view.render(<Account user={user} parent={parent} close={()=>dialog.close()}/>);
 };
}

// Mount only after new-project reviewer and signature checks. Keep the original
// DOM actions in the light tree so run() still locks them during each write.
export async function reviewerPanel(box:HTMLElement,alert:Element,canSign=true,tab=false){
 const user=auth.currentUser;
 const heading=box.querySelector('h1');
 let Operator:typeof import('../full-app/control').Management|undefined;
 if(typeof PROTECTED_UI!=='undefined'&&PROTECTED_UI){
  try{
   const token=await user?.getIdToken();
   if(!token||auth.currentUser!==user||box.querySelector('h1')!==heading)return;
   const url=LOCAL?'http://127.0.0.1:8795/direct':'https://covo-next-chat.astro-fray-server.workers.dev/direct';
   const response=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token},
    body:JSON.stringify({op:'control',cmd:'console'}),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error('console');
   Operator=(await loadUi<typeof import('../full-app/control')>(await response.json(),'operator')).Management;
   finishUiRecovery();
  }catch(error){
   const current=()=>auth.currentUser===user&&box.querySelector('h1')===heading;
   if(current()&&await recoverUiAsset(error,current))return;
   if(current()){
    alert.textContent='運営コンソールを読み込めませんでした。権限と接続を確認し、ページを再読み込みしてください。';
    if(isUiAssetFailure(error)){
     const retry=document.createElement('button');retry.type='button';retry.className='covo-secondary';retry.textContent='もう一度開く';
     retry.onclick=()=>void retryUiAsset();alert.append(' ',retry);
    }
   }
   return;
  }
 }
 if(auth.currentUser!==user||box.querySelector('h1')!==heading)return;
 const Console=Operator??(({children}:{children:React.ReactNode;canSign:boolean})=><>{children}</>);
 delete shell.dataset.admissionStep;
 const controls=Array.from(box.children);
 const applications=Array.from(box.querySelectorAll<HTMLElement>('[data-review-address]'));
 const preview=applications.map((row,i)=>{
  row.slot='review-'+i;
  for(const button of row.querySelectorAll('button')){
   button.className=button.classList.contains('primary')?'covo-primary min-h-11':'covo-secondary min-h-11';
  }
  return {address:row.dataset.reviewAddress,status:row.dataset.reviewStatus,row};
 });
 for(const node of controls){
  if(node.slot)continue;
  if(!(node instanceof HTMLButtonElement)){
   // The admission screen's heading is replaced by the console heading.
   if(node.tagName!=='H1')node.setAttribute('slot','signing-help');
   continue;
  }
  node.className='covo-secondary min-h-11';
  if(node.textContent==='端末の申請を確認')node.slot='device-requests';
  else if(node.textContent==='ログアウト')node.slot='review-logout';
  else if(node.textContent==='管理者用コードで引き継ぐ')node.slot='review-restore';
  else node.slot='signing-tools';
 }
 const hasRestore=controls.some(node=>node.getAttribute('slot')==='review-restore');
 const canCheckDeviceRequests=controls.some(node=>node.getAttribute('slot')==='device-requests');
 const hasSigningTools=controls.some(node=>node.getAttribute('slot')==='signing-tools');
 alert.slot='review-feedback';
 if(tab&&!box.isConnected)return;
 const independent=tab?createView(box):null;
 const view=independent?.root??mount(box);
 const frame=independent?.host??host!;
 frame.dataset.reviewerFrame='';
 frame.style.cssText='position:fixed;inset:0;z-index:10;background:var(--dc-bg-frame,#1b1c20)';
 const parent=alert.parentElement!,before=alert.nextSibling;
 if(!tab)restoreAlert=()=>{alert.removeAttribute('slot');parent.insertBefore(alert,before);};
 if(tab)frame.style.cssText='position:absolute;inset:0;background:var(--dc-bg-frame,#1b1c20)';
 frame.append(...controls,alert);
 function Requests(){
  const [pending,setPending]=React.useState(preview);
  React.useLayoutEffect(()=>{
   const complete=(e:Event)=>setPending(rows=>rows.filter(item=>item.row!==e.target));
   frame.addEventListener('review-complete',complete);
   return ()=>frame.removeEventListener('review-complete',complete);
  },[]);
  return <main className="control-shell">
  <div className="control-frame">
   <header className="control-header">
    <ShieldCheck size={24} aria-hidden="true"/><h1 className="text-xl font-bold">運営コンソール</h1>
    <a className="covo-secondary ml-auto shrink-0 text-sm" onClick={tab?event=>{event.preventDefault();window.dispatchEvent(new Event('covo-console-back'))}:undefined} href={chatReturnUrl().href} title="このアカウントでチャットを開きます">チャットに戻る</a>
   </header>
   <div className="control-content">
    <Console canSign={canSign}>
     <div className="admission-dashboard">
      <div className="admission-queue">
       <div className="admission-queue-header">
        <div>
         <p className="admission-queue-total">{pending.length ? `承認待ち ${pending.length}件` : '新規アカウント'}</p>
         <p className="control-help">メール未確認の申請は、普段の連絡手段で本人を確認してから承認してください。</p>
        </div>
        <slot name="reload-review"/>
       </div>
       <slot name="review-feedback"/>
       {!pending.length&&<div className="admission-empty" role="status">
        <strong>{canSign?'承認待ちの申請はありません。':'この端末では申請を承認できません。'}</strong>
        <p>{canSign?'申請が届いたら、一覧を更新するとここに表示されます。':hasRestore?'管理者用コードがあれば、この端末へ承認の権限を引き継げます。':'登録済みの署名端末で運営コンソールを開いてください。'}</p>
        {hasRestore&&<slot name="review-restore"/>}
       </div>}
       {pending.length>0&&<ul className="admission-request-list" aria-label="承認待ちの申請">
        {pending.map(({address,status,row})=><li key={row.slot}>
         <div><strong>{address}</strong><p>{status}</p><p>{row.dataset.requestTime}</p></div>
         <slot name={row.slot}/>
        </li>)}
       </ul>}
      </div>
      <details className="admission-tools">
       <summary><span>端末の申請・署名端末の管理</span><small>{canSign?'署名端末を確認済み':'署名端末の確認が必要'}</small></summary>
       <div className="admission-tools-content">
        <slot name="signing-help"/>
        {canCheckDeviceRequests&&<section><h3>端末の申請</h3><p>このボタンは申請がないときも表示されます。利用者から端末の追加・交換を頼まれたときに、本人と6桁の番号を照合してください。</p><slot name="device-requests"/></section>}
        {hasSigningTools&&<section><h3>署名端末</h3><p>管理者の端末を紛失したときの備えや引き継ぎを行います。</p><slot name="signing-tools"/></section>}
       </div>
      </details>
      <div className="admission-footer" aria-label="アカウント操作">
       <a className="covo-secondary" href={otherChatUrl().href} target="_blank" rel="noopener">別アカウントのチャット</a>
       <slot name="review-logout"/>
      </div>
     </div>
    </Console>
   </div>
  </div>
 </main>;
 }
 view.render(<Requests/>);
 if(tab)box.addEventListener('dispose',()=>view.unmount(),{once:true});
}
