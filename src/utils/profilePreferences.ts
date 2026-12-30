import {useMemo,useSyncExternalStore} from 'react';

const changed = 'covo-profile-preferences';
const panelKey=(account:string)=>'covo-dm-profile/'+account;
export function dmProfileOnDesktop(account:string){
  try { return localStorage.getItem(panelKey(account))!=='hidden'; }
  catch { return true; }
}
export function saveDmProfileOnDesktop(account:string,shown:boolean){
  try { localStorage.setItem(panelKey(account),shown?'shown':'hidden'); }
  catch { /* Keep the current view usable when storage is unavailable. */ }
}
const key = (account: string, peer: string, kind: 'ignore' | 'note') =>
  'covo-profile/' + JSON.stringify([account, peer, kind]);

function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener('storage', notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener('storage', notify);
  };
}

const ignoreKey=(account:string)=>'covo-profile-ignore/'+account;
function parseIgnored(value:string):string[] {
  try { const ids=JSON.parse(value); return Array.isArray(ids)?ids:[]; }
  catch { return []; }
}
export function useIgnoredProfileIds(account:string) {
  const value=useSyncExternalStore(subscribe,()=>{
    try { return localStorage.getItem(ignoreKey(account))??'[]'; }
    catch { return '[]'; }
  },()=> '[]');
  return useMemo(()=>new Set(parseIgnored(value)),[value]);
}

export function useProfilePreference(account: string, peer: string, kind: 'ignore' | 'note') {
  return useSyncExternalStore(subscribe, () => {
    try {
      return kind==='ignore'?(parseIgnored(localStorage.getItem(ignoreKey(account))??'[]').includes(peer)?'1':''):
        localStorage.getItem(key(account, peer, kind)) ?? '';
    }
    catch { return ''; }
  }, () => '');
}

export function saveProfilePreference(account: string, peer: string, kind: 'ignore' | 'note', value: string, previous?: string) {
  try {
    if(kind==='ignore'){
      const ids=new Set(parseIgnored(localStorage.getItem(ignoreKey(account))??'[]'));
      if(value)ids.add(peer);else ids.delete(peer);
      localStorage.setItem(ignoreKey(account),JSON.stringify([...ids]));
    } else if (previous!==undefined&&localStorage.getItem(key(account,peer,kind))!==previous) return false;
    else if (value) localStorage.setItem(key(account, peer, kind), value);
    else localStorage.removeItem(key(account, peer, kind));
  } catch { return false; }
  window.dispatchEvent(new Event(changed));
  return true;
}
