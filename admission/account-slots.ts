import {resetSplash} from './splash';
import type {User} from 'firebase/auth';

export const accountSlots = [0, 1, 2] as const;
export type AccountSlot = typeof accountSlots[number];
const prefix = 'covo-saved-account/';
const selected = 'covo-account-slot';
export const accountChanges = 'covo-accounts-change';

type SavedAccount = {uid:string; name:string; email:string; handle?:string; avatar?:string};
export function rememberProfile(uid:string,handle:string,profile?:{displayName?:string;avatarUrl?:string}){
 if(!handle)return;
 for(const slot of accountSlots){
  const saved=savedAccount(slot);
  if(!saved||saved.uid!==uid)continue;
  const avatar=profile?.avatarUrl;
  const next={...saved,handle,...(profile?{name:profile.displayName||handle,avatar:avatar&&avatar.length<=200000&&/^data:image\/(png|webp|jpeg);base64,/.test(avatar)?avatar:undefined}:{})};
  try{
   if(JSON.stringify(saved)===JSON.stringify(next))continue;
   localStorage.setItem(prefix+slot,JSON.stringify(next));
   window.dispatchEvent(new Event(accountChanges));
  }catch{/* A full cache must not interrupt the signed-in session. */}
 }
}
export function savedAccount(slot: AccountSlot): SavedAccount | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(prefix + slot) ?? 'null');
    if (typeof value?.uid === 'string' && typeof value.name === 'string' && typeof value.email === 'string') return value;
  } catch { /* Browser storage is unavailable. */ }
}
export function rememberAccount(slot: AccountSlot, user: User | null) {
  try {
    const key = prefix + slot;
    const prior=savedAccount(slot);
    const same=user&&prior?.uid===user.uid?prior:undefined;
    const value = user ? JSON.stringify({...same,uid:user.uid, name:same?.handle&&same.name||user.displayName || user.email || 'Covo アカウント', email:user.email || ''}) : null;
    if (localStorage.getItem(key) === value) return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    window.dispatchEvent(new Event(accountChanges));
  } catch { /* Firebase owns session persistence. */ }
}
function accountSlot(value: string | null) {
  return value === '0' ? 0 : value === '1' ? 1 : value === '2' ? 2 : undefined;
}
export function selectedAccount(route = new URL(location.href), personal = route.hash === '#chat' || route.searchParams.get('session') === 'personal'): AccountSlot {
  const explicit = accountSlot(route.searchParams.get('accountSlot'));
  if (explicit !== undefined) return explicit;
  if (personal) return 1;
  try { return accountSlot(sessionStorage.getItem(selected)) ?? 0; }
  catch { return 0; }
}
export function rememberAccountSelection(slot:AccountSlot){
  try { sessionStorage.setItem(selected,String(slot)); } catch { /* The URL still selects the account. */ }
}
export function switchAccount(slot: AccountSlot, notice?: {received:number;ticket?:string}) {
  const current = new URL(location.href);
  if (!current.searchParams.has('accountSlot')) {
    current.searchParams.set('accountSlot', String(selectedAccount(current)));
    history.replaceState(history.state, '', current);
  }
  try {
    sessionStorage.setItem(selected, String(slot));
    sessionStorage.removeItem('next-notice');
    sessionStorage.removeItem('next-ticket');
  } catch { /* The URL also carries the selection. */ }
  resetSplash();
  document.documentElement.setAttribute('data-covo-starting', '');
  // Revalidate the previous account if Back restores its old document from memory.
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  }, {once:true});
  const route = new URL('/', location.origin);
  route.searchParams.set('accountSlot', String(slot));
  if (notice) route.searchParams.set('notice', String(notice.received));
  route.hash = notice?.ticket ? 'talk&ticket=' + notice.ticket : 'talk';
  location.assign(route.href);
}
export function notificationAccount() {
  try {
    const uid = JSON.parse(localStorage.getItem('next-push-v1') ?? 'null')?.uid;
    if (typeof uid === 'string') return accountSlots.find(slot => savedAccount(slot)?.uid === uid);
  } catch { /* No recorded subscription owner. */ }
}
