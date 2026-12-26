import {openDB} from 'idb';
import {decode,encode} from '../../src/crypto/deviceKeys';
const utf8=new TextEncoder();
const derive=(key:CryptoKey,uid:string,context:string)=>crypto.subtle.deriveBits({
 name:'HKDF',hash:'SHA-256',salt:utf8.encode('covo-talk/history/v1/'+uid),info:utf8.encode(context)
},key,256);
const importKey=(raw:ArrayBuffer)=>crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveBits']);
export async function prepareHistory(uid:string,root:string){
 const raw=decode(root);
 try{return await importKey(await derive(await importKey(raw.buffer as ArrayBuffer),uid,'archive-root'))}
 finally{raw.fill(0)}
}
export async function rememberHistory(uid:string,device:string,key:CryptoKey){
 const db=await openDB('covo-next-direct',1,{upgrade(d){d.createObjectStore('local')}});
 try{await db.put('local',key,JSON.stringify([uid,device])+'history-key')}finally{db.close()}
}
export async function roomCode(key:CryptoKey,uid:string,room:string){
 return encode(await derive(key,uid,'dm/'+room));
}
