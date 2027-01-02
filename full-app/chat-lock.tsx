import {releaseAsset} from '../src/utils/appRelease';
import {useLayoutEffect} from 'react';
import {createRoot,type Root} from 'react-dom/client';
import type {User} from 'firebase/auth';
import {auth,needsGoogleUnlock,registerLockGate} from '../admission/auth-bridge';
import {ChatLockPanel} from '../src/components/ChatLockPanel';
import {useChatLock,readChatLock} from '../src/security/chatLock';
import {useChatAutoLock} from '../src/security/chatAutoLock';
import {useDisplay,attributes} from '../admission/display';

let root:Root|undefined,host:HTMLElement|undefined,account:User|undefined,closed=false;
function release(){
 root?.unmount();host?.remove();root=host=account=undefined;
 closed=false;document.documentElement.removeAttribute('data-covo-chat-private');
}
function Gate({user,stop,resume}:{user:User;stop:()=>void;resume:()=>void}){
 const marker=useChatLock(user.uid);
 const failed=useChatAutoLock(user.uid,marker);
 const prefs=useDisplay(user.uid);
 useLayoutEffect(()=>{
  if(auth.currentUser!==user||!host)return;
  host.hidden=!marker&&!failed;host.style.display=host.hidden?'none':'block';
  if(marker||failed){
   if(!closed){closed=true;stop()}
  }else if(closed){
   closed=false;queueMicrotask(()=>{if(auth.currentUser===user&&!readChatLock(user.uid))resume()});
  }
 },[marker,failed,user,stop,resume]);
 if(!marker&&!failed)return null;
 return <div {...attributes(prefs)} className="dc-theme-surface covo-surface covo-lock-screen">
 <main className="covo-lock-card">
 {failed?<p>ロックを確認できません。ブラウザーの保存設定を確認してください。</p>:
 <ChatLockPanel key={marker!} user={user} marker={marker} googleOnly={needsGoogleUnlock(user)}/>}
 <button className="covo-lock-signout" onClick={()=>void auth.signOut()}>ログアウト</button>
 </main></div>;
}
registerLockGate((user,stop,resume)=>{
 if(account!==user){
  release();account=user;
  host=document.createElement('div');host.hidden=true;
  host.style.cssText='display:none;position:fixed;inset:0;z-index:2147483647;background:var(--bg)';
  const shadow=host.attachShadow({mode:'open'}),css=document.createElement('link'),view=document.createElement('div');
  view.style.height='100%';css.rel='stylesheet';css.href=releaseAsset('/shell.css');
  shadow.append(css,view);document.body.append(host);
  root=createRoot(view);
  const unsubscribe=auth.onAuthStateChanged(u=>{if(u!==user){unsubscribe();if(account===user)release()}});
  root.render(<Gate user={user} stop={stop} resume={resume}/>);
 }
 return closed||!!readChatLock(user.uid);
});
