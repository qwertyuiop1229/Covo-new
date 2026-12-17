import {clearSignup} from '../signup';
import {openDB} from 'idb';
import {openDeviceVaultStore} from '../crypto/deviceStore';
import {clearChatDrafts, saveChatLocation} from '../utils/localChatState';

export async function deleteLocalAccountData(project:string,database:string,uid:string){
  const namespace=project+'-'+database;
  const scope=JSON.stringify([project,database]);
  clearSignup(uid);
  saveChatLocation(namespace, uid);
  await clearChatDrafts(namespace, uid);
  for(const name of [
    JSON.stringify([project,database,'covo-chat-lock'])+':'+uid,
    'covo-auto-lock:'+scope+':'+uid,'covo-background-at:'+scope+':'+uid,'covo:auto-diagnostic:'+uid,'covo_read_state_'+uid,
  ]){
    localStorage.removeItem(name);
    sessionStorage.removeItem(name);
  }
  const push=localStorage.getItem('covo-push-v1');
  if(push && JSON.parse(push)?.uid===uid)localStorage.removeItem('covo-push-v1');
  await openDeviceVaultStore(namespace).remove?.(uid);
  if(typeof indexedDB.databases!=='function')return false;
  const databases=await indexedDB.databases();
  for(const {name} of databases){
    if(!name)continue;
    const trusted=name==='covo-trusted-device-'+namespace;
    const dm=name==='covo-olm-'+namespace || name.startsWith('covo-olm-'+namespace+'-epoch-') ||
      name.startsWith('covo-linkeddm-'+namespace+'-');
    const group=name==='covo-mls-'+namespace;
    const pin=name==='covo-chat-pin:'+scope;
    if(!trusted && !dm && !group && !pin)continue;
    const db=await openDB(name);
    try{
      const storeName=trusted?'unlocks':pin?'pins':'accounts';
      if(!db.objectStoreNames.contains(storeName))continue;
      const tx=db.transaction(storeName,'readwrite');
      if(dm || pin)await tx.store.delete(uid);
      else {
        let cursor=await tx.store.openKeyCursor();
        while(cursor){
          const key=cursor.primaryKey;
          const belongs=typeof key==='string' && (group ? key.startsWith(uid+':') : key.startsWith(JSON.stringify([uid]).slice(0,-1)+','));
          if(belongs)await tx.store.delete(key);
          cursor=await cursor.continue();
        }
      }
      await tx.done;
    }finally{db.close();}
  }
  return true;
}
