import type {User} from 'firebase/auth';
import {auth} from '../firebase';
import {openLinkedStore} from '../crypto/linkedDm';
import {createOlmIdentity} from '../crypto/olmDm';
import {deviceKeysEqual,type DevicePublicKeys} from '../crypto/deviceKeys';
import {signAction} from '../crypto/deviceLifecycle';
import {createLifecycleClient} from './deviceLifecycleClient';
import {readChatLock} from '../security/chatLock';

// The marker is a performance hint only. DM connections always verify the directory.
export async function prepareLinked(namespace:string,user:User,device:DevicePublicKeys,secret:string,key:CryptoKey,revision:number){
  const id=device.deviceId;
  const marker='covo-linked-ready:'+namespace+':'+id;
  if(!navigator.locks || localStorage.getItem(marker)) return;
  const current=()=>auth.currentUser===user && !readChatLock(user.uid);
  await navigator.locks.request(marker,async()=>{
    if(!current() || localStorage.getItem(marker)) return;
    const store=await openLinkedStore(namespace+'-'+id,user.uid,secret);
    try {
      const local=await store.update(async previous=>{
        if(!current() || (previous && !deviceKeysEqual(previous.bundle.device,device))) throw new Error('Device changed');
        const state=previous??{...await createOlmIdentity(device,key),sessions:{},conversations:{}};
        return {state,result:{bundle:state.bundle,ready:!!previous?.published,rotating:!!previous?.previousSignature}};
      });
      if(!current() || local.rotating) return;
      if(!local.ready){
        await createLifecycleClient(user).execute(await signAction(user.uid,id,revision,'prepare-linked',local.bundle,key));
        await store.update(async state=>{
          if(!current() || state?.bundle.signature!==local.bundle.signature) throw new Error('Device changed');
          return {state:{...state,published:true},result:undefined};
        });
      }
      localStorage.setItem(marker,'1');
    } finally {store.close();}
  });
}
