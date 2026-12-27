import type { User } from 'firebase/auth';
import {auth} from '../admission/auth-bridge';
import {sendPush} from './actions';

export type Choices = { dm:boolean; group:boolean };
type Preferences = Choices & { quiet:boolean; muted:string[] };
const storage = 'next-push-v1';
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
  requireCurrent(user);
  const result=await sendPush(data);
  return Response.json(result);
}
async function registration() {
  const current=await navigator.serviceWorker.getRegistration('/');
  if(current?.active&&current.active.scriptURL!==location.origin+'/next-push.js')throw Error('Different service worker');
  if(current?.active?.scriptURL!==location.origin+'/next-push.js'){
   await navigator.serviceWorker.register('/next-push.js',{scope:'/'});
  }
  const reg=await navigator.serviceWorker.ready;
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
  const status=await result.json(),prefs=savedPush(user);
  if(status.enabled&&status.routing===false&&prefs&&sub.toJSON?.().keys)await persist(user,sub,prefs,'update');
  return Boolean(status.enabled);
}
export async function enablePush(user:User,prefs:Preferences) {
  requireCurrent(user);
  if(localStorage.getItem(storage)&&!savedPush(user))throw Error('push-owned-by-other-account');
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
  await call(user,{op,endpoint:sub.endpoint,keys:sub.toJSON?.().keys,prefs:{...prefs,muted:[],quiet:false}});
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

