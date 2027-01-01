import {shadowCss} from '../admission/shadow-css.mjs';
import {adapted} from './original-view.mjs';
// Local comparison only. Both builds take the entire reachable UI graph from src.
import {build} from 'esbuild';
import {compile} from '@tailwindcss/node';
import {readFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
const here=fileURLToPath(new URL('.',import.meta.url)),base=resolve(here,'../src');
const read=f=>readFileSync(resolve(base,f),'utf8');
const components=readdirSync(base,{recursive:true}).map(x=>x.replaceAll('\\','/')).filter(x=>x.endsWith('.tsx'));
const images=Object.fromEntries(readdirSync(resolve(base,'emoji-assets')).filter(f=>f.endsWith('.png')).map(f=>['../emoji-assets/'+f,'/'+f]));
export function shadowStyles(css){
 return shadowCss(css)
  + '\n:host([data-reduce-motion="true"]) *, :host([data-reduce-motion="true"]) *::before, :host([data-reduce-motion="true"]) *::after {animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}';
}
export async function styles(){
 const css=['index.css','internal.css','workspace.css','components/platformConsole.css','components/desktop.css','../admission/account-switch.css','../full-app/profile.css'].map(read).join('\n').replace('@import "tailwindcss";','@import "tailwindcss" source(none);');
 const compiler=await compile(css,{base,onDependency(){}});
 return compiler.build(components.flatMap(f=>read(f).split(/[\s'"`{}]+/).filter(x=>x.length<130)))+
  '\n.dc-pill{top:50%;translate:none;transform:translateY(-50%)}';
}
export function options(next,admitted=false,release=false){
 if(release)assert.ok(next&&admitted);
 const config=release?{projectId:'covo-talk',authDomain:'covo-talk.firebaseapp.com'}:admitted?{projectId:'demo-covo-40b',apiKey:'demo-key',authDomain:'demo-covo-40b.firebaseapp.com'}:{projectId:'demo-covo-shell',apiKey:'local-only',appId:'local',authDomain:'localhost',firestoreDatabaseId:'(default)'};
 return {define:{__COVO_NEXT_PROFILE__:JSON.stringify(next),__COVO_AUTH__:JSON.stringify(config),__COVO_NAMESPACE__:release?'"covo-talk-(default)"':'"demo-covo-shell"',__COVO_DB_SCOPE__:release?'["covo-talk","(default)"]':'["demo-covo-shell","(default)"]','import.meta.env':release?'{}':'{"VITE_COVO_DEMO_ONLY":"1"}','process.env.NODE_ENV':'"production"'},
  plugins:[{name:'separate-app',setup(b){
   // Keep preview builds isolated from the production beta service.
   if(!admitted&&!release)b.onLoad({filter:/WindowsDownload\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
     .replace('https://covo-next-chat.astro-fray-server.workers.dev/direct','/direct')}));
   b.onLoad({filter:/contactSigners\.ts$/},()=>({contents:'export const contactSigners=[]'}));
   b.onLoad({filter:/\.css$/},()=>({contents:'',loader:'empty'}));
   if(admitted)b.onResolve({filter:/^firebase\/auth$/},a=>{
     if(!/[\\/](google-auth|auth-bridge)\.ts$/.test(a.importer))return {path:resolve(here,'google-auth.ts')};
   });
   if(release){
    b.onResolve({filter:/\/LegacyChannelExport$/},()=>({path:'export-ui-disabled',namespace:'release-stub'}));
    b.onResolve({filter:/\/legacyChannelExport$/},()=>({path:'export-data-disabled',namespace:'release-stub'}));
    b.onLoad({filter:/^export-ui-disabled$/,namespace:'release-stub'},()=>({contents:'export const LegacyChannelExport=()=>null'}));
    b.onLoad({filter:/^export-data-disabled$/,namespace:'release-stub'},()=>({contents:"export const exportLegacyChannel=()=>{throw Error('unsupported')}"}));
    b.onLoad({filter:/ReleaseUpdate\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
      .replace(/import \{ registerSW \}[^]*?from '\.\.\/buildMode';/,"const registerSW=o=>navigator.serviceWorker.register('/next-push.js'+('__COVO_DESKTOP__' in window?'?windows=1':''),{scope:'/',updateViaCache:'none'}).then(r=>o.onRegisteredSW('/next-push.js',r)).catch(o.onRegisterError);")
      .replace("DEMO_ONLY || !import.meta.env.PROD || ","").replace("() => recordDiagnostic('pwa', 'registration-failed')","() => {}")}));
   }
   if(admitted){
    b.onLoad({filter:/ServerRail\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace("aria-expanded={!folder.collapsed}",`aria-expanded={!folder.collapsed}
     draggable={state.folders.length>1}
     onDragStart={e=>e.dataTransfer.setData('application/covo-folder',folder.id)}
     onDragOver={e=>{if(e.dataTransfer.types.includes('application/covo-folder'))e.preventDefault()}}
     onDrop={e=>{e.preventDefault();dispatch({type:'ORDER_FOLDER',id:e.dataTransfer.getData('application/covo-folder'),to:folder.id})}}
     onKeyDown={e=>{if(e.altKey&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();dispatch({type:'ORDER_FOLDER',id:folder.id,step:e.key==='ArrowUp'?-1:1})}}}`)}));
    // Only start.ts initializes Firebase. Never start a second app for legacy imports.
    b.onResolve({filter:/(^|\/)firebase$/},a=>a.importer.startsWith(base)&&a.path.startsWith('.')?{path:'legacy-disabled',namespace:'next-only'}:undefined);
    b.onLoad({filter:/.*/,namespace:'next-only'},()=>({resolveDir:here,loader:'ts',contents:`
     export {auth,googleProvider} from '../admission/auth-bridge';
     export const db=null,rtdb=null,isRtdbEnabled=false,firebaseConfig=__COVO_AUTH__;
     export const OperationType={CREATE:'create',UPDATE:'update',DELETE:'delete',LIST:'list',GET:'get',WRITE:'write'};
     export function handleFirestoreError(){throw Error('Legacy database disabled')}
    `}));
    b.onLoad({filter:/[\\/]src[\\/]authClient\.ts$/},()=>({loader:'ts',resolveDir:here,contents:"export * from '../admission/auth-bridge'"}));
    b.onLoad({filter:/[\\/]admission[\\/]thread\.tsx$/},()=>({contents:adapted(!release),loader:'tsx',resolveDir:resolve(here,'../admission')}));
    b.onLoad({filter:/TitleBar\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace('!popoverRef.current.contains(e.target as Node)','!e.composedPath().includes(popoverRef.current)')}));
    b.onLoad({filter:/UserDock\.tsx$/},a=>({loader:'tsx',contents:admitted
     ? "import {AccountSwitcher} from '../../admission/AccountSwitcher';\n"+read(a.path).replace('{!isExiting && accountControl}', '{!isExiting && (accountControl ?? <AccountSwitcher dock/>)}')
     :read(a.path)}));
    b.onLoad({filter:/InboxPopover\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace('const [tab, setTab]',`const scrollBox=React.useRef<HTMLDivElement>(null);const activate=()=>{
      window.dispatchEvent(new CustomEvent("next-inbox-open",{detail:{tab,el:scrollBox.current}}));

    };
    const [tab, setTab]`).replace("const [filterOpen, setFilterOpen]", "React.useEffect(()=>()=>{window.dispatchEvent(new Event(\"next-inbox-close\"))},[]); React.useEffect(activate,[tab]); const [filterOpen, setFilterOpen]").replace('<div className="max-h-[420px] overflow-y-auto dc-scroll',`<div ref={scrollBox} onScroll={ev=>{const el=ev.currentTarget;if(el.scrollHeight-el.scrollTop<=el.clientHeight+120)window.dispatchEvent(new Event("next-inbox-more"))}} className="max-h-[420px] overflow-y-auto dc-scroll`)}));
    b.onLoad({filter:/DiscoverNitroShop\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace("from '../services/covoService'","from '../../full-app/actions'")}));
    b.onLoad({filter:/auth-ui\.tsx$/},a=>({loader:'tsx',contents:`
${release?'':"import {Management as LocalConsole} from '../full-app/control';"}
import {AccountDeletionPanel} from '../src/components/AccountDeletionPanel';
window.addEventListener('next-removal-panel',event=>{
 const u=auth.currentUser;
 if(!u||!(event instanceof CustomEvent)||!(event.detail instanceof HTMLElement))return;
 event.preventDefault();
 mount(event.detail).render(<AccountDeletionPanel user={u} resume/>);
});
`+(release?read(a.path):read(a.path).replace('const Console=Operator??','const Console=Operator??LocalConsole??'))}));
    if(release)b.onLoad({filter:/[\\/]full-app[\\/]bridge\.tsx$/},a=>({loader:'tsx',contents:`
import {releaseAsset} from '../src/utils/appRelease';
import {ReleaseUpdate} from '../src/components/ReleaseUpdate';
import {createRoot} from 'react-dom/client';
let updatesMounted=false;
function mountUpdates(){
 if(updatesMounted)return;
 updatesMounted=true;
 const host=document.createElement('div');
 document.body.append(host);
 const layer=host.attachShadow({mode:'open'}),style=document.createElement('link'),slot=document.createElement('div');
 style.rel='stylesheet';style.href=releaseAsset('/shell.css');layer.append(style,slot);
 createRoot(slot).render(<ReleaseUpdate/>);
}
`+read(a.path).replace(' const [box,uid,perform,hint,presence]=args;', ' mountUpdates();const [box,uid,perform,hint,presence]=args;')}));
    b.onLoad({filter:/PlatformRecoverySupport\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace('復旧設定</dt>','個チャの暗号化履歴</dt>').replace('バックアップ設定あり','保存あり（復号は未確認）').replace("absent: '未設定'","absent: '保存なし'")}));
    b.onLoad({filter:/PlatformServerAdministration\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace('filter((entry) => !entry.parentId || (op', "filter((entry) => entry.id.startsWith('srv/') ? op==='createThread' : !entry.parentId || (op")}));
    b.onResolve({filter:/platformControlClient$/},a=>/(?:AccountPicker|Platform(Diagnostics|Storage|Management|Operations|Reports|RecoverySupport|ServerAdministration|ServerDeletion))\.tsx$/.test(a.importer)?{path:resolve(here,'control.tsx')}:undefined);
    b.onLoad({filter:/[\\/]src[\\/]App\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace('!demoMode && serviceStatus?.notice','serviceStatus?.notice').replace("{renderedModal?.type === 'server_settings' && modalServer && (", "{false && renderedModal?.type === 'server_settings' && modalServer && (")}));
    b.onLoad({filter:/ServiceStatus\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
     .replace("import { loadServiceNotice } from '../services/serviceStatusClient';","")
     .replace("loadServiceNotice(status.revision)","Promise.resolve(status.notice as ServiceNotice)")}));
    b.onLoad({filter:/PlatformServer(Administration|Deletion)\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
      .replace("{ requestId: receipt.current.requestId, reason, operation }","{ requestId: receipt.current.requestId, reason, operation, version:details?.revision }")
      .replace("{ action: 'start', confirmation: server, reason }","{ action: 'start', confirmation: server, reason, version:job.revision }")}));
    b.onLoad({filter:/SessionRevocationPanel\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
     .replace('ログイン中の端末','すべての端末からログアウト')
     .replace('すべての端末とブラウザーからログアウトできます。再ログインすると、登録済み端末の鍵を引き続き使えます。','この端末を含むすべての端末からログアウトします。登録済みの端末は、再ログインすると引き続き使えます。')
      .replace("../firebase","../../admission/auth-bridge")
      .replace("platformReauthentication } from '../services/platformControlClient'","providerFor as platformReauthentication } from '../../full-app/removal'")
      .replace("import { requestWithTimeout } from '../services/securityApiClient';","import {nextAction} from '../../full-app/actions';")
      .replace(/await requestWithTimeout<void>.*;/,"await nextAction('revoke',{});")}));
    b.onLoad({filter:/AccountDeletionPanel\.tsx$/},a=>({loader:'tsx',contents:read(a.path)
      .replace(/^[^]*?export function AccountDeletionPanel/,`import {useEffect,useState,useRef,type FormEvent} from 'react';
import {signOut,type User} from 'firebase/auth';
import {auth} from '../../admission/auth-bridge';
import {providerFor as platformReauthentication,confirmPlatformUser,finishRemoval} from '../../full-app/removal';
import {accountDeletionConfirmation,type AccountDeletionState} from '../types/accountDeletion';
const securityConfigured=true;
export function AccountDeletionPanel`)
      .replace(/    void requestSecurity[^]*?    return \(\) =>/, "    setState({stage:'ready'});return () =>")
      .replace(/      const send =[^]*?    \} catch \(reason\)/,"      await finishRemoval(user,confirmation);setState({stage:'complete'}); } catch (reason)")
      .replace('reason instanceof PlatformControlError ? reason.code','reason instanceof Error ? reason.message')}));
    b.onLoad({filter:/ServerSettingsModal\.tsx$/},a=>{
     // Only expose the connected tabs. Never run the old Firebase admin calls.
     const src=read(a.path).replace("const firebaseMode = state.appMode === 'firebase';","const firebaseMode = false;")
      .replace("activeTab === 'overview' && canManageServer && state.appMode === 'firebase'","activeTab === 'overview' && canManageServer")
      .replaceAll("state.appMode === 'firebase'","false")
      .replace("if (firebaseMode && (canCreateExpressions","if (!isOwner && !canManageRoles) navItems.splice(1); if (firebaseMode && (canCreateExpressions")
      .replace('maxLength={COVO_LIMITS.SERVER_NAME_MAX}','maxLength={40}');
     assert.ok(src.includes('if (!isOwner && !canManageRoles) navItems.splice(1)'));
     return {contents:"import {GuildLinks} from '../../full-app/guild-links';\nimport {ChannelManagement} from '../../full-app/channel-management';\nimport {useModeration} from '../../full-app/roles';\nimport {fetchGuildAudit} from '../../full-app/actions';\n"+src
      .replace("if (firebaseMode && (canCreateExpressions","if (canManageServer || hasServerPermission(server,myUid,'createInvites')) navItems.push({id:'invites',label:'招待',icon:<span aria-hidden='true'>↗</span>}); if (canManageChannels) navItems.splice(1,0,{id:'channels',label:'チャンネル管理',icon:<span aria-hidden='true'>#</span>}); if (firebaseMode && (canCreateExpressions")
      .replace("{activeTab === 'overview' && (","{activeTab === 'invites' && (canManageServer || hasServerPermission(server,myUid,'createInvites')) && <GuildLinks key={myUid+server.id} room={server.id} uid={myUid} users={state.users} dispatch={dispatch}/>} {activeTab === 'channels' && canManageChannels && <ChannelManagement key={server.id} dispatch={dispatch}/>} {activeTab === 'overview' && (")
      .replace('const firebaseMode = false;', 'const firebaseMode = false; const moderation=useModeration();')
      .replace(/    const user = auth.currentUser;\s*if \(!user \|\| user.uid !== myUid \|\| adminBusy\)/,'    if (adminBusy)')
      .replace('await updateServerAdministration(user, server.id, action); return true;', "if(!await moderation.apply(action))throw Error('権限またはメンバーの状態が変わりました。'); return true;")
      .replace('await fetchServerAudit(server.id)','await fetchGuildAudit(server.id)')
      .replace('await fetchServerBans(server.id)','moderation.bans')
      .replace('state.users[ban.uid]?.displayName','moderation.names[ban.uid]')
      .replace('{firebaseMode && moderationTarget','{isOwner && moderationTarget')
      .replace("{channel && (isOwner", "{channel && channel.id!==server.id && (isOwner")
      .replace("{firebaseMode && activeTab === 'overview'", "{(isOwner||moderation.canThreads) && activeTab === 'overview'")
      .replace("server.channels.filter((item) => !item.parentId", "server.channels.filter((item) => !item.parentId")
      .replace("{firebaseMode && activeTab === 'members'", "{isOwner && activeTab === 'members'")
      .replace('{canKickTarget && firebaseMode &&','{canKickTarget && isOwner &&')
      .replace('`role_${Date.now().toString(36)}`','crypto.randomUUID()')
      .replace("const permDisabled =","const permDisabled = !['administrator','sendMessages','manageMessages','createExpressions','manageExpressions','kickMembers','manageChannels','manageServer','manageRoles','createInvites'].includes(perm.key) ||")
      .replace('権限設定','権限設定（このロール限定のチャンネルに適用）')
      .replace("else { dispatch({ type: 'UPSERT_SERVER_ROLE', serverId: server.id, role: nextRole }); setRoleDirty(false); }",
       "else { dispatch({ type: 'UPSERT_SERVER_ROLE', serverId: server.id, role: nextRole, done: ok=>{if(ok)setRoleDirty(false)} }); }"),loader:'tsx'};
    });
    b.onLoad({filter:/[\\/]src[\\/]components[\\/]UserSettingsModal\.tsx$/},a=>{
     const source=read(a.path);
     const next=source.replace(/\{isFirebaseMode && hasLoginProof\(firebaseUser\) && \(chatLock[^]*?<\/details>\)\}/,m=>m.replace('hasLoginProof(firebaseUser)','nextAuth.currentUser').replaceAll('firebaseUser','nextAuth.currentUser'))
      .replace('使える端末、機種変更に備える回復コード、このブラウザーのチャットロックを管理できます。','登録済みの端末を確認し、紛失や機種変更に備えられます。')
      .replace('デモプレビューを終了してログイン画面に戻りますか？',admitted?'ログアウトしてログイン画面に戻ります。この端末の登録は残ります。':'デモプレビューを終了してログイン画面に戻りますか？')
      .replace(/<p className="text-sm text-\[var\(--dc-text-secondary\)\]">\s*端末鍵の登録と確認は、メールを確認済みのアカウントで利用できます。\s*<\/p>/,'null')
      .replace('useChatLock(firebaseUser?.uid)','useChatLock(nextAuth.currentUser?.uid)')
      .replace(/\{!chatLock && isFirebaseMode && firebaseUser && lifecycleConfigured && directoryOwner[^\n]+DeviceLifecyclePanel[^\n]+/,"{!chatLock && isFirebaseMode && nextAuth.currentUser && <><KeyBackup/><section className=\"covo-section covo-current-device\"><div><h3>この端末</h3><p>端末追加の申請確認や、この端末からのログアウトができます。</p></div><button type=\"button\" className=\"covo-secondary\" onClick={()=>window.dispatchEvent(new Event('covo-open-device-tools'))}>端末の操作を開く</button></section></>}")
      .replace("isFirebaseMode && lifecycleConfigured && hasLoginProof(firebaseUser) && <SessionRevocationPanel user={firebaseUser}", "isFirebaseMode && nextAuth.currentUser && <SessionRevocationPanel user={nextAuth.currentUser}")
      .replace(/isFirebaseMode && firebaseUser\s*\? <AccountDeletionPanel user=\{firebaseUser\}/,"isFirebaseMode && nextAuth.currentUser ? <AccountDeletionPanel user={nextAuth.currentUser}")
      .replace('if (isFirebaseMode) await renameUser(me, name);',"if (isFirebaseMode) await nextAction('rename',{name,previous:me.username});")
      .replace("error instanceof Error && error.message === 'TAKEN'", "error instanceof Error && error.message==='changed' ? 'IDが使用中か、承認待ちの申請があります。' : error instanceof Error && error.message === 'TAKEN'")
      .replace("me.email || firebaseUser?.email","me.email || nextAuth.currentUser?.email")
      .replace("firebaseUser?.providerData.some","nextAuth.currentUser?.providerData.some")
      .replace("if (!firebaseUser?.email) return;","if (!nextAuth.currentUser?.email) return;")
      .replace('await sendPasswordResetForCurrentUser(firebaseUser.email);','await sendPasswordResetEmail(nextAuth,nextAuth.currentUser.email);')
      .replace('${firebaseUser.email} に','${nextAuth.currentUser?.email} に')
      .replace("if (isFirebaseMode && firebaseUser) {","if (isFirebaseMode && nextAuth.currentUser) {")
      .replace('await updatePasswordForCurrentUser(fieldDraft);','await updatePassword(nextAuth.currentUser,fieldDraft);')
      .replace("code === 'REQUIRES_RECENT_LOGIN'","(code === 'REQUIRES_RECENT_LOGIN'||err?.code==='auth/requires-recent-login')")
      .replace(/dispatch\(\{\s*type: 'UPDATE_MY_ACCOUNT',\s*payload: \{ \[renderedEditingField\]: fieldDraft.trim\(\) \},\s*\}\);[^]*?アカウント情報を更新しました' \}\);/,"if(renderedEditingField==='displayName') dispatch({type:'UPDATE_MY_PROFILE',displayName:fieldDraft.trim(),bio:me.bio});")
      .replace('function WindowsNoticeSettings(', "import {BrowserLink,LinkedBrowsers} from '../../full-app/pairing';\nfunction WindowsNoticeSettings(")
      .replace('aria-label="Windows 通知">','aria-label="Windows 通知"><LinkedBrowsers uid={uid}/>')
      .replace('この端末のプッシュ通知</h3>', 'この端末のプッシュ通知</h3>{!pushSubscribed&&/Windows NT/i.test(navigator.userAgent)&&<p className="text-sm">Windows 版と連携するには、まず下の「通知を有効にする」を押してください。ブラウザーで通知を受け取らない場合、連携は不要です。</p>}')
      .replace('{pushSubscribed ? <>','{pushSubscribed ? <><BrowserLink key={state.currentUserId} uid={state.currentUserId}/>')
      .replace("from '../services/pushService'","from '../../full-app/push'")
      .replace(/  \/\/ Web Push status[^]*?async function changePush[^]*?\n  }\r?\n\r?\n  useEffect\(\(\) => \{\r?\n    const onKeyDown/,m=>m.replaceAll('firebaseUser','nextAuth.currentUser'))
      .replace('!isFirebaseMode || !firebaseUser ? <p>ログイン後に設定できます。','!isFirebaseMode || !nextAuth.currentUser ? <p>ログイン後に設定できます。')
      .replace(/onSubmit=\{isFirebaseMode && lifecycleConfigured && hasLoginProof\(firebaseUser\)[^]*? : undefined\}/,"onSubmit={submitNextReport} automaticRequired").replace('account={firebaseUser?.uid}', 'account={state.currentUserId}').replace("import {LoginMethods} from './LoginMethods';","import {LinkedMethods} from '../../full-app/linked';")
      .replace(/isFirebaseMode && firebaseUser && <LoginMethods [^\n]+?\/>/,"isFirebaseMode && <LinkedMethods uid={state.currentUserId} onLinked={()=>refreshMethods(n=>n+1)}/>");
     const withDeviceName=next.replace('<section className="covo-account-danger" aria-labelledby="covo-account-removal-heading">','{isFirebaseMode && nextAuth.currentUser && <DeviceNameSettings key={nextAuth.currentUser.uid} user={nextAuth.currentUser}/>}<section className="covo-account-danger" aria-labelledby="covo-account-removal-heading">');
     assert.ok(withDeviceName.includes('<LinkedMethods uid=')&&withDeviceName.includes('<DeviceNameSettings key='));
     const accountSwitch=withDeviceName.replace('<section className="covo-account-danger"','{isFirebaseMode && nextAuth.currentUser && <AccountSwitcher/>}<section className="covo-account-danger"');
     return {contents:"import {AccountSwitcher} from '../../admission/AccountSwitcher';\nimport {KeyBackup} from '../../full-app/key-backup';\nimport {DeviceNameSettings} from '../../full-app/device-name-settings';\nimport {auth as nextAuth} from '../../admission/auth-bridge';import {updatePassword,sendPasswordResetEmail} from 'firebase/auth';import {submitNextReport,nextAction} from '../../full-app/actions';\n"+accountSwitch,loader:'tsx'};
    });
    b.onResolve({filter:/^\.\/workspace$/},a=>a.importer.endsWith('start.ts')?{path:resolve(here,'bridge.tsx')}:undefined);
    b.onResolve({filter:/^\.\/components\/ChatArea$/},()=>({path:resolve(here,'bridge.tsx')}));
   }
   if(next)b.onResolve({filter:/^\.\/hooks\/useCovoSession$/},()=>({path:resolve(here,admitted?'bridge.tsx':'session.ts')}));
   b.onLoad({filter:/[\\/]src[\\/]components[\\/]ChatEmojiPicker\.tsx$/},a=>({loader:'tsx',contents:read(a.path).replace(/import\.meta\.glob\(.*?\) as Record/,JSON.stringify(images)+' as Record')}));
   b.onLoad({filter:/ModalsAndPopovers\.tsx$/},a=>({loader:'tsx',contents:(admitted?modals(read(a.path)):read(a.path)).replaceAll('https://covo-talk.pages.dev',release?'https://covo-talk.web.app':'http://localhost')}));
  }}]};
}
export async function bundle(next,connected=false){
 assert.ok(next||!connected);
 const res=await build({absWorkingDir:base,bundle:true,write:false,metafile:true,jsx:'automatic',format:'esm',target:'es2022',minify:true,
  stdin:{loader:'tsx',resolveDir:base,contents:(connected?"import {connect} from '../full-app/session';await connect({uid:'sample',list:()=>window.directory(),create:(room,title,accent)=>window.createRoom(room,title,accent)});":"")+"import {createRoot} from 'react-dom/client';import App from './App';createRoot(document.getElementById('root')).render(<App preview/>);"},
  ...options(next)});
 const code=res.outputFiles[0].text;
 assert.doesNotMatch(code,/ai-studio-applet|covo-talk\.pages\.dev|astro-fray-server\.workers\.dev|ai-studio-discordui/);
 const inputs=Object.keys(res.metafile.inputs);
 assert.ok(inputs.includes('App.tsx'));
 assert.ok(!inputs.includes('hooks/useCovoSession.ts')===next);
 const missing=components.filter(f=>!inputs.includes(f));
 return {code,missing,inputs};
}

function modals(src){
 let n=0;
 const body=src.replace('{canInviteTargetServer && (',`{targetServer && <>
 <button type="button" role="menuitem" className={itemClass} onClick={()=>{const name=window.prompt('フォルダー名（40文字以内）')?.trim();if(name)dispatch({type:'MOVE_FOLDER',id:crypto.randomUUID(),serverId:targetServer.id,name})}}>フォルダーを作成</button>
 {state.folders.filter(f=>f.id!==targetServer.folderId).map(f=><button key={f.id} type="button" role="menuitem" className={itemClass} onClick={()=>dispatch({type:'MOVE_FOLDER',serverId:targetServer.id,id:f.id})}><span className="truncate">「{f.name}」に移動</span></button>)}
 {targetServer.folderId&&state.folders.length>1&&[-1,1].map(step=><button key={step} type="button" role="menuitem" className={itemClass} disabled={!state.folders[state.folders.findIndex(f=>f.id===targetServer.folderId)+step]} onClick={()=>dispatch({type:'ORDER_FOLDER',id:targetServer.folderId,step})}>フォルダーを{step<0?'上':'下'}へ</button>)}
 {targetServer.folderId&&<button type="button" role="menuitem" className={itemClass} onClick={()=>dispatch({type:'MOVE_FOLDER',serverId:targetServer.id,id:null})}>フォルダーから出す</button>}
 </>}{canInviteTargetServer && (`)
 .replace(/appMode === 'firebase'\s*\? ALL_TYPES\.filter\([^\n]*\)\s*:\s*ALL_TYPES/, "ALL_TYPES.filter(t => t.type !== 'voice')")
 .replace(/  fetchInvitePreview,\r?\n|  joinServerViaInvite,\r?\n/g,'')
 .replace("type: 'ADD_CHANNEL',","type: 'ADD_CHANNEL',topic:new FormData(e.currentTarget).get('topic')?.toString()??'',")
 .replace(/type: '(ADD|UPDATE)_CHANNEL',/g,m=>m+" category:new FormData(e.currentTarget).get('category'),kind:new FormData(e.currentTarget).get('kind'),gate:new FormData(e.currentTarget).get('gate'),")
 .replace('placeholder="新しいチャンネル"','maxLength={40} placeholder="新しいチャンネル"')
 .replace(/<label className="[^"]+"(?: htmlFor=\{nameFieldId\})?>\s*チャンネル名/g,m=>{n++;return n===1?m:'<ChannelAccess id={channel.id}/>'+m})
 .replace('<div className="covo-channel-form-actions','<ChannelAccess categoryId={categoryId} guides={channelType===\'forum\'}/><div className="covo-channel-form-actions');
 if(n!==2)throw Error('channel forms');
 return "import {fetchInvitePreview,joinServerViaInvite} from '../../full-app/actions';\nimport {ChannelAccess} from '../../full-app/roles';\n"+body;
}
