import {isValidHandle} from './utils/authFields';

type Signup = { uid:string; displayName:string; handle:string };
let pending:Signup|undefined;
// Only the proposed public handle survives a reload. Firebase already stores the display name.
const key='covo.pending-handle.v1';
export function rememberSignup(uid:string,displayName:string,handle:string) {
  pending={uid,displayName,handle};
  try {localStorage.setItem(key,JSON.stringify({uid,handle,until:Date.now()+7*86400000}));} catch {}
}
export function pendingSignup(uid:string){
  if(pending?.uid===uid)return pending;
  try {
    const data=JSON.parse(localStorage.getItem(key)??'null');
    if(data?.uid===uid && typeof data.handle==='string' && isValidHandle(data.handle)
        && Number.isFinite(data.until) && data.until>Date.now())return {uid,displayName:'',handle:data.handle as string};
    if(data && !(data.until>Date.now()))localStorage.removeItem(key);
  } catch {}
}
export function clearSignup(completedUid?:string){
  if(!completedUid || pending?.uid===completedUid)pending=undefined;
  if(!completedUid)return;
  try {
    if(JSON.parse(localStorage.getItem(key)??'null')?.uid===completedUid)localStorage.removeItem(key);
  } catch {}
}
