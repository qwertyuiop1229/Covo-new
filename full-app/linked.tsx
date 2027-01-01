import {auth} from '../admission/auth-bridge';
import {LoginMethods} from '../admission/LoginMethods';
import {consoleUrl} from '../admission/auth-session';
export function LinkedMethods({uid,onLinked}:{uid:string,onLinked:()=>void}){
 const user=auth.currentUser;
 return user&&user.uid===uid?<>{localStorage.getItem('next-use-chat/'+uid)==='1'&&<a className="covo-secondary" href={consoleUrl().href} target="_blank" rel="noopener" onClick={event=>{
  if(!window.dispatchEvent(new Event('covo-console-tab',{cancelable:true})))event.preventDefault();
 }}>運営コンソールを開く</a>}<LoginMethods user={user} key={uid} onLinked={onLinked}/></>:null;
}
