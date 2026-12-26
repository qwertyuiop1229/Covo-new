import type { User } from 'firebase/auth';
import { auth } from '../firebase';
import { securityEndpoint } from './deviceLifecycleClient';

export type Choices = { dm:boolean; group:boolean };
type Preferences = Choices & { quiet:boolean; muted:string[] };
const storage = 'covo-push-v1';
export function isPushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
export function savedPush(user:User): Preferences | null {
  try {
    const record = JSON.parse(localStorage.getItem(storage) || 'null');
    return record?.uid === user.uid ? record.prefs : null;
  } catch { return null; }
}
async function call(user:User, data:object) {
  const token = await user.getIdToken();
  if (auth.currentUser !== user) throw Error('Session changed');
  const result = await fetch(securityEndpoint('push'), {
    method:'POST', headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    credentials:'omit',redirect:'error',cache:'no-store',body:JSON.stringify(data),signal:AbortSignal.timeout(12000),
  });
  if (!result.ok) throw Error('Push request failed');
  return result;
}
async function registration() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg?.active) throw Error('No service worker');
  return reg;
}
export async function subscription() {
  return (await registration()).pushManager.getSubscription();
}
function requireCurrent(user:User){
  if(auth.currentUser!==user)throw Error('Session changed');
}
export async function registeredPush(user:User) {
  if(!savedPush(user)) return false;
  const sub=await subscription();
  if(!sub) return false;
  const result=await call(user,{op:'status',endpoint:sub.endpoint});
  return Boolean((await result.json()).enabled);
}
export async function enablePush(user:User,prefs:Preferences) {
  requireCurrent(user);
  const permission=await Notification.requestPermission();
  if(permission!=='granted') throw Error('Permission denied');
  const {key}=await (await call(user,{op:'key'})).json();
  const manager=(await registration()).pushManager;
  const bytes=Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')+'='),c=>c.charCodeAt(0));
  const old=await manager.getSubscription();
  requireCurrent(user);
  if(old && (!savedPush(user) || String(new Uint8Array(old.options.applicationServerKey ?? new ArrayBuffer(0)))!==String(bytes))) {
    if(!await old.unsubscribe()) throw Error('Previous subscription');
  }
  requireCurrent(user);
  const sub=await manager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  try { await persist(user,sub,prefs); }
  catch(error) { if(auth.currentUser===user && !savedPush(user)) await sub.unsubscribe(); throw error; }
}
async function persist(user:User,sub:PushSubscription,prefs:Preferences,op='save') {
  await call(user,{op,endpoint:sub.endpoint,prefs});
  requireCurrent(user);
  if(op==='update' && !savedPush(user))throw Error('Subscription changed');
  localStorage.setItem(storage,JSON.stringify({uid:user.uid,prefs}));
}
export async function updatePush(user:User,prefs:Preferences) {
  const sub=await subscription();
  if(!sub || !savedPush(user)) throw Error('No subscription');
  await persist(user,sub,prefs,'update');
}
export async function testPush(user:User) {
  const sub=await subscription();
  if(!sub || !savedPush(user)) throw Error('No subscription');
  await call(user,{op:'test',endpoint:sub.endpoint});
}
export async function unsubscribeFromWebPush(user:User) {
  if(!isPushSupported() || !savedPush(user)) return;
  requireCurrent(user);
  const sub=await subscription();
  requireCurrent(user);
  if(!savedPush(user))return;
  if (sub) {
    const remote=call(user,{op:'remove',endpoint:sub.endpoint}).then(()=>true,()=>false);
    const local=await sub.unsubscribe().catch(()=>false);
    if(!await remote && !local) throw Error('Unsubscribe failed');
  }
  if(savedPush(user))localStorage.removeItem(storage);
}
const nextDmSignal=new WeakMap<User,Map<string,number>>();
export function signalDm(user:User,thread:string,recipient:string,message:string,linked=false) {
  if(!import.meta.env.VITE_COVO_SECURITY_API_URL || auth.currentUser!==user) return;
  const now=Date.now();
  const sent=nextDmSignal.get(user) ?? new Map<string,number>();
  if((sent.get(thread) ?? 0)>now) return;
  const until=now+30000;
  sent.set(thread,until);
  nextDmSignal.set(user,sent);
  void call(user,{op:'dm',thread,recipient,message,...(linked && {linked:true})}).catch(()=>{
    // On failure only a subsequent message can retry, never a timer or a burst of queued messages.
    if(sent.get(thread)===until)sent.set(thread,Date.now()+3000);
  });
}

const readBatches=new WeakMap<User,{seen:Map<string,{first:number;retryAt?:number}>;pending:Set<string>;timer?:number}>();
export function acknowledgeVisible(user:User,ids:string[],paired:boolean){
  if(!import.meta.env.VITE_COVO_SECURITY_API_URL || auth.currentUser!==user ||
    !ids.length || document.hidden || !document.hasFocus() || (!paired && !savedPush(user)))return;
  let batch=readBatches.get(user);
  if(!batch){batch={seen:new Map(),pending:new Set()};readBatches.set(user,batch);}
  for(const id of ids){
    const prior=batch.seen.get(id);
    if((prior && (!prior.retryAt || Date.now()<prior.retryAt || Date.now()-prior.first>=1800)) || !/^[a-f0-9-]{36}$/i.test(id))continue;
    batch.pending.add(id);
    batch.seen.set(id,prior ? {first:prior.first,retryAt:0} : {first:Date.now()});
  }
  while(batch.seen.size>256)batch.seen.delete(batch.seen.keys().next().value!);
  if(!batch.pending.size || batch.timer!==undefined)return;
  batch.timer=window.setTimeout(()=>{
    batch.timer=undefined;
    const pending=[...batch.pending];
    batch.pending.clear();
    if(auth.currentUser!==user)return;
    for(let end=pending.length;end>0;end-=32){
      const events=pending.slice(Math.max(0,end-32),end);
      // A failed read signal must not cause a request on every scroll frame.
      void call(user,{op:'read',events}).catch(()=>{
        // Permit one retry on another visible event during the delivery grace period.
        for(const id of events){
          const entry=batch.seen.get(id);
          if(entry && entry.retryAt===undefined && Date.now()-entry.first<1200)entry.retryAt=Date.now()+500;
        }
      });
    }
  },250);
}
