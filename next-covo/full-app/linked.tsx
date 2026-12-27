import {auth} from '../admission/auth-bridge';
import {LoginMethods} from '../admission/LoginMethods';
export function LinkedMethods({uid,onLinked}:{uid:string,onLinked:()=>void}){
 const user=auth.currentUser;
 const consoleUrl=auth.app.name==='covo-personal'?'/admission.html?view=manage&session=personal#manage':'/admission.html?view=manage#manage';
 return user&&user.uid===uid?<>{localStorage.getItem('next-use-chat/'+uid)==='1'&&<a className="covo-secondary" href={consoleUrl} onClick={event=>{
  if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  if(location.href===event.currentTarget.href){event.preventDefault();location.reload()}
 }}>運営コンソールを開く</a>}<LoginMethods user={user} key={uid} onLinked={onLinked}/></>:null;
}
