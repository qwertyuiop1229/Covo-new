import {EmailAuthProvider,reauthenticateWithCredential,reauthenticateWithPopup,deleteUser,type User} from 'firebase/auth';
import {doc,getDocFromServer,getFirestore,writeBatch} from 'firebase/firestore';
import {openDB} from 'idb';
import {clearChatDrafts,nextChatDraftNamespace} from '../src/utils/localChatState';
import {auth,googleProvider} from '../admission/auth-bridge';
import {prove} from '../admission/device-proof';
import {openDeviceVaultStore} from '../src/crypto/deviceStore';
import {openGeneratedDeviceSecret} from '../src/crypto/generatedDeviceVault';
import {unlockDeviceVault} from '../src/crypto/deviceKeys';
export const providerFor=(u:User)=>u.providerData.some(p=>p.providerId==='password')?'password':u.providerData.some(p=>p.providerId==='google.com')?'google':null;
export async function confirmPlatformUser(u:User,password:string){
 if(providerFor(u)==='password')await reauthenticateWithCredential(u,EmailAuthProvider.credential(u.email!,password));
 else await reauthenticateWithPopup(u,googleProvider);
}
export async function finishRemoval(u:User,confirmation:string){
 const project=auth.app.options.projectId;
 if(auth.currentUser!==u||!project||(project!=='covo-talk'&&!(project.startsWith('demo-')&&location.hostname==='127.0.0.1'))||confirmation!=='アカウントを削除')throw Error('invalid');
 const ns=project+'-(default)',store=openDeviceVaultStore(ns),key='next-removal/'+u.uid;
 const db=getFirestore(auth.app),ref=doc(db,'applications',u.uid);
 if((await getDocFromServer(ref)).exists()){
  const vault=await store.read(u.uid);
  if(!vault)throw Error('device');
  const unlocked=await unlockDeviceVault(vault,await openGeneratedDeviceSecret(ns,vault));
  const token=await u.getIdToken(true),body=JSON.stringify({op:'erase',data:{confirmation}});
  const proof=await prove(unlocked.deviceSigningKey,JSON.stringify(['friends-v1',token,body]));
  localStorage.setItem(key,'pending');
  let alternate=false;
  const pagesStartup='https://covo-talk.pages.dev/_chat/startup';
  const request=(endpoint:string)=>fetch(endpoint,{
   method:'POST',body,headers:{Authorization:'Bearer '+token,'X-Device':proof},
   cache:'no-store',redirect:'error',signal:AbortSignal.timeout(30000)
  });
  for(let batchIndex=0;;batchIndex++){
   const endpoint=project==='covo-talk'?'https://covo-next-chat.astro-fray-server.workers.dev/direct':'/direct';
   const backup=project==='covo-talk'?pagesStartup.replace(/\/startup$/,'/direct'):'/direct?via=alternate';
   let res;
   try{res=await request(alternate?backup:endpoint)}
   catch(error){
    if(alternate||auth.currentUser!==u||!navigator.onLine||
       !(error instanceof TypeError||error instanceof DOMException&&error.name==='TimeoutError'))throw error;
    // Erase can be committed even when the response is lost. The server
    // recognizes an already-erased account and resumes attachment cleanup.
    alternate=true;
    res=await request(backup);
   }
   if(!res.ok)throw Error('retry');
   const result=await res.json();
   if(result.more){if(batchIndex>=7)throw Error('retry');continue}
   if(!result.ok){localStorage.removeItem(key);throw Error(result.error)}
   break;
  }
  const batch=writeBatch(db);
  batch.delete(doc(db,'keyRecovery',u.uid));batch.delete(doc(db,'secondDevice',u.uid));batch.delete(ref);
  try{await batch.commit();}
  catch(error){
   // A lost commit reply or another tab may already have cleared the registration.
   if((await getDocFromServer(ref).catch(()=>null))?.exists()!==false)throw error;
  }
 }else if(!localStorage.getItem(key))throw Error('missing');
 await clearChatDrafts(nextChatDraftNamespace,u.uid);
 await store.remove!(u.uid);
 if(!indexedDB.databases||(await indexedDB.databases()).some(d=>d.name==='covo-next-direct')){
  const local=await openDB('covo-next-direct');
  if(local.objectStoreNames.contains('local')){
   const tx=local.transaction('local','readwrite');
   const prefix='['+JSON.stringify(u.uid)+',';
   for(const id of await tx.store.getAllKeys())if(typeof id==='string'&&(id.startsWith(prefix)||id.startsWith('key/'+prefix)))await tx.store.delete(id);
   await tx.done;
  }
  local.close();
 }
 for(const k of Object.keys(localStorage))if(k.startsWith('next-')&&k!==key&&(k.endsWith('/'+u.uid)||k.includes('/['+JSON.stringify(u.uid)+',')))localStorage.removeItem(k);
 await deleteUser(u);localStorage.removeItem(key);
}
