import type { User } from 'firebase/auth';
import {auth} from '../admission/auth-bridge';
import {sendPush} from './actions';

export const pairedEndpoints=new Map<string,boolean>();
export type Choices = { dm:boolean; group:boolean };
type Preferences = Choices & { quiet:boolean; muted:string[] };
const defaults:Preferences={dm:true,group:true,quiet:false,muted:[]};
const storage = 'next-push-v1';
type DevicePush = {uid:string; endpoint?:string; prefs:Preferences};
export function isPushSupported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function readPush():DevicePush|null {
  try {return JSON.parse(localStorage.getItem(storage)||'null')}
  catch{return null}
}
export function savedPush(user:User): Preferences | null {
  const record=readPush();
  return record?.uid===user.uid?record.prefs:null;
}
function savePush(user:User,sub:PushSubscription,prefs:Preferences) {
  requireCurrent(user);
  localStorage.setItem(storage,JSON.stringify({uid:user.uid,endpoint:sub.endpoint,prefs}));
}
async function call(user:User,data:object) {
  requireCurrent(user);
  const result=await sendPush(data);
  requireCurrent(user);
  return result;
}
const workerPath='/next-push.js'+('__COVO_DESKTOP__' in window?'?windows=1':'');
function isActive(reg?:ServiceWorkerRegistration) {
  const url=reg?.active?.scriptURL;
  return url===location.origin+workerPath||url===location.origin+'/next-push.js';
}
async function registration() {
  const current=await navigator.serviceWorker.getRegistration('/');
  if(current&&isActive(current))return current;
  if(current?.active)throw Error('Different service worker');
  await navigator.serviceWorker.register(workerPath,{scope:'/'});
  let timer:number|undefined;
  try{
    const reg=await Promise.race([navigator.serviceWorker.ready,new Promise<never>((_,reject)=>{
      timer=window.setTimeout(()=>reject(Error('No service worker')),10000);
    })]);
    if(!isActive(reg))throw Error('Different service worker');
    return reg;
  }finally{window.clearTimeout(timer)}
}
export async function subscription() {
  const reg=await navigator.serviceWorker.getRegistration('/');
  return isActive(reg)?await reg!.pushManager.getSubscription():null;
}
function requireCurrent(user:User){
  if(auth.currentUser!==user)throw Error('Session changed');
}
export function pushOwnedByAnother(user:User) {
  const owner=readPush()?.uid;
  return !!owner&&owner!==user.uid;
}
function requireAvailable(user:User) {
  requireCurrent(user);
  if(!isPushSupported())throw Error('push-unavailable');
  if(pushOwnedByAnother(user))throw Error('push-owned-by-other-account');
}
export async function registeredPush(user:User) {
  if(!isPushSupported()||Notification.permission!=='granted')return false;
  if(pushOwnedByAnother(user))return false;
  const sub=await subscription();
  if(!sub)return false;
  const status=await call(user,{op:'status',endpoint:sub.endpoint});
  pairedEndpoints.set(user.uid,!!status.paired);
  window.dispatchEvent(new Event('covo-link-status'));
  if(!status.enabled)return false;
  const saved=savedPush(user);
  const prefs={...(saved??defaults),...status.choices};
  if(readPush()?.endpoint!==sub.endpoint||saved?.dm!==prefs.dm||saved?.group!==prefs.group){
    if((await subscription())?.endpoint!==sub.endpoint)return false;
    requireAvailable(user);
    savePush(user,sub,prefs);
  }
  if(status.routing===false&&sub.toJSON().keys)await persist(user,sub,prefs,'update');
  return true;
}
export async function enablePush(user:User,prefs:Preferences=defaults) {
  requireAvailable(user);
  const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
  if(permission!=='granted'||Notification.permission!=='granted')throw Error('Permission denied');
  const {key}=await call(user,{op:'key'});
  const manager=(await registration()).pushManager;
  const raw=String(key).replace(/-/g,'+').replace(/_/g,'/');
  const bytes=Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length/4)*4,'=')),c=>c.charCodeAt(0));
  if(bytes.length!==65)throw Error('Push key');
  let sub=await manager.getSubscription();
  requireAvailable(user);
  if(sub){
    const matching=String(new Uint8Array(sub.options.applicationServerKey??new ArrayBuffer(0)))===String(bytes);
    const owner=readPush();
    if(!matching&&!owner)throw Error('push-owned-by-other-account');
    // An expired or replaced endpoint can still exist in the browser.
    // When repairing our own subscription, ask the browser for a fresh one.
    const status=owner?await call(user,{op:'status',endpoint:sub.endpoint}):null;
    requireAvailable(user);
    if(!matching||owner&&status?.enabled===false){
      if(!await sub.unsubscribe())throw Error('Previous subscription');
      sub=null;
    }
  }
  requireAvailable(user);
  sub??=await manager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
  await persist(user,sub,prefs);
}
async function persist(user:User,sub:PushSubscription,prefs:Preferences,op='save') {
  requireAvailable(user);
  const keys=sub.toJSON().keys;
  if(Notification.permission!=='granted'||!keys?.auth||!keys.p256dh)throw Error('No subscription keys');
  const previous=readPush()?.endpoint;
  await call(user,{op,endpoint:sub.endpoint,keys,previous,prefs:{...prefs,muted:[],quiet:false}});
  requireAvailable(user);
  if(op==='update'&&!savedPush(user))throw Error('Subscription changed');
  savePush(user,sub,prefs);
}
export async function updatePush(user:User,prefs:Preferences) {
  const sub=await subscription();
  if(!sub||!savedPush(user))throw Error('No subscription');
  await persist(user,sub,prefs,'update');
}
export async function testPush(user:User) {
  const sub=await subscription();
  if(!sub||!savedPush(user)||Notification.permission!=='granted')throw Error('No subscription');
  await call(user,{op:'test',endpoint:sub.endpoint});
}
export async function unsubscribeFromWebPush(user:User) {
  if(!isPushSupported()||!savedPush(user))return;
  requireCurrent(user);
  const sub=await subscription();
  requireCurrent(user);
  if(!savedPush(user))return;
  const endpoint=sub?.endpoint??readPush()?.endpoint;
  if(endpoint){
    const remote=call(user,{op:'remove',endpoint}).then(()=>true,()=>false);
    const local=await sub?.unsubscribe().catch(()=>false);
    if(!await remote&&!local)throw Error('Unsubscribe failed');
  }
  if(savedPush(user))localStorage.removeItem(storage);
}
