import type {User} from 'firebase/auth';

// In-memory UI state only. The Worker and Rules check the UID and address independently.
const firstProvider=new WeakMap<User,string>();
export function prefersPassword(user:User){
  return firstProvider.get(user)==='password' && !!user.email && user.providerData.some(p=>p.providerId==='password');
}
let active: {user:User; email:string|null}|undefined;
let unlocked:{user:User;id:string;secret:string}|undefined;
export function sessionUnlock(user:User,id:string) {
  return unlocked?.user===user && unlocked.id===id ? unlocked.secret : undefined;
}
export function keepUnlock(user:User,id:string,secret:string) { unlocked={user,id,secret}; }
export function discardUnlock(user:User) { if(unlocked?.user===user) unlocked=undefined; }
export function setAdmission(user?:User,provider?:string|null) {
  if(unlocked?.user!==user) unlocked=undefined;
  if(active && user!==active.user)firstProvider.delete(active.user);
  if(user && provider && !firstProvider.has(user))firstProvider.set(user,provider);
  active=user?{user,email:user.email}:undefined;
}
export function hasLoginProof(user:User|null|undefined):user is User {
  return !!user && (user.emailVerified || (active?.user===user && !!user.email && active.email===user.email));
}
