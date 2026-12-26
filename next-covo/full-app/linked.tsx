import {auth} from '../admission/auth-bridge';
import {LoginMethods} from '../admission/LoginMethods';
export function LinkedMethods({uid,onLinked}:{uid:string,onLinked:()=>void}){
 const user=auth.currentUser;
 return user&&user.uid===uid?<>{localStorage.getItem('next-use-chat/'+uid)==='1'&&<a className="covo-secondary" href="/admission.html?view=manage#manage">運営コンソールを開く</a>}<LoginMethods user={user} key={uid} onLinked={onLinked}/></>:null;
}
