import {certified} from './standby';
const delegates=new WeakMap<CryptoKey,string>();
export async function installStandby(scope:string,uid:string,pair:CryptoKeyPair&{cert:string}){
 const db=await openDB('covo-admission',1,{upgrade(d){d.createObjectStore('signers')}});
 try{await db.put('signers',pair,JSON.stringify([scope,uid]))}finally{db.close()}
}
import {encode,decode,verifyDevicePublicKeys,type DevicePublicKeys} from '../src/crypto/deviceKeys';
import {openDB} from 'idb';
import type {Timestamp} from 'firebase/firestore';

export type Entry={keys:DevicePublicKeys, email:string, provider:string, created:Timestamp,
  status:'pending'|'approved', signature?:string, deviceName?:string};
export type Grant=Entry & {method:'admin'|'device',parentId:string,old?:string,slot?:string,prior?:string};
export function grantScope(scope:string,p:Grant){
 return JSON.stringify(['Covo link v1',scope,p.method,p.parentId,...(p.old?[p.old]:[]),...(p.slot?[p.slot,p.prior??'']:[])]);
}
// Keep only the signed public grant, never a mutable directory or private key.
// A later replacement must not break devices that were legitimately added earlier.
export function grantRecord(p:Grant):Grant{
 const {keys,email,provider,created,status,signature,method,parentId,old,slot,prior}=p;
 return {keys,email,provider,created,status,signature,method,parentId,...(old?{old}:{}),...(slot?{slot}:{}),...(prior?{prior}:{})};
}
export async function validGrant(pin:string,scope:string,uid:string,parent:Entry,p:Grant&{chain?:Grant[]}){
 const chain=p.chain??[];
 if(!Array.isArray(chain)||chain.length>12||chain.length&&p.method!=='device')return false;
 const seen=new Set([parent.keys.deviceId]);
 let signer=parent.keys.deviceSigningPublicKey;
 for(const [i,g] of [...chain,p].entries()){
  if(!g||g.email!==parent.email||g.parentId!==parent.keys.deviceId||seen.has(g.keys.deviceId))return false;
  if(g.method==='admin'?i!==0:g.method!=='device'||g.signature?.length!==86)return false;
  if(!await valid(g.method==='admin'?pin:signer,grantScope(scope,g),uid,g))return false;
  signer=g.keys.deviceSigningPublicKey;
  seen.add(g.keys.deviceId);
 }
 return true;
}
const algorithm={name:'ECDSA',namedCurve:'P-256'};
const signing={name:'ECDSA',hash:'SHA-256'};

export async function reviewerKey(scope:string,uid:string,create=false){
  const db=await openDB('covo-admission',1,{upgrade(d){d.createObjectStore('signers')}});
  try{
    const id=JSON.stringify([scope,uid]);
    if(create && !await db.get('signers',id)){
      await db.add('signers',await crypto.subtle.generateKey(algorithm,false,['sign','verify']),id);
    }
    const pair:CryptoKeyPair&{cert?:string}=await db.get('signers',id);
    if(!pair || pair.privateKey.extractable)throw Error('signer');
    const pin=encode(await crypto.subtle.exportKey('spki',pair.publicKey));
    if(pair.cert)delegates.set(pair.privateKey,pin+'.'+pair.cert+'.');
    return {key:pair.privateKey,pin,chain:pair.cert?'.'+pin+'.'+pair.cert:''};
  }finally{db.close()}
}
async function payload(scope:string,uid:string,a:Entry){
  const k=a.keys;
  if(k.uid!==uid || !await verifyDevicePublicKeys(k))throw Error('binding');
  return new TextEncoder().encode(JSON.stringify(['Covo admission v1',scope,uid,a.email,a.provider,
    a.created.seconds,a.created.nanoseconds,k.version,k.deviceId,k.accountSigningPublicKey,
    k.deviceSigningPublicKey,k.agreementPublicKey,k.accountSignature,k.deviceSignature]));
}
export async function sign(key:CryptoKey,scope:string,uid:string,a:Entry){
  return (delegates.get(key)??'')+encode(await crypto.subtle.sign(signing,key,await payload(scope,uid,a)));
}
export async function valid(pin:string,scope:string,uid:string,a:Entry){
  if(a.status!=='approved'||!a.signature||!pin)return false;
  try{
    let signature=a.signature;
    if(signature.length!==86){
     if(signature.length>1766)return false;
     const parts=signature.split('.'),delegate=parts.shift()!,value=parts.pop()!,cert=parts.join('.');
     if(!/^[\w-]{122}$/.test(delegate)||!/^[\w-]{86}$/.test(value))return false;
     if(!await certified(pin,delegate,cert))return false;
     pin=delegate;signature=value;
    }
    const key=await crypto.subtle.importKey('spki',decode(pin),algorithm,false,['verify']);
    return await crypto.subtle.verify(signing,key,decode(signature),await payload(scope,uid,a));
  }catch{return false}
}
