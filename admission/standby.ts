import {encode,decode} from '../src/crypto/deviceKeys';
const algo={name:'ECDSA',namedCurve:'P-256'};
const sig={name:'ECDSA',hash:'SHA-256'};
const msg=(...args:string[])=>new TextEncoder().encode(JSON.stringify(['Covo reviewer recovery v1',...args]));
const pub=(pin:string)=>crypto.subtle.importKey('spki',decode(pin),algo,true,['verify']);
const sign=async(key:CryptoKey,data:Uint8Array<ArrayBuffer>)=>encode(await crypto.subtle.sign(sig,key,data));
export type Standby={pin:string;cert:string;iv:string;box:string};
export async function certified(root:string,pin:string,cert:string){
 if(!/^[\w-]{86}(?:\.[\w-]{122}\.[\w-]{86}){0,7}$/.test(cert))return false;
 const parts=cert.split('.');
 for(let i=0;i<parts.length;i+=2){
  const parent=parts[i+1]??root;
  if(!await crypto.subtle.verify(sig,await pub(parent),decode(parts[i]),msg('delegate',pin)))return false;
  pin=parent;
 }
 return true;
}
export async function prepare(root:CryptoKey,uid:string,chain=""){
 const pair=await crypto.subtle.generateKey(algo,true,['sign','verify']);
 const pin=encode(await crypto.subtle.exportKey('spki',pair.publicKey));
 const cert=await sign(root,msg('delegate',pin))+chain;
 const secret=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
 const k=await crypto.subtle.importKey('raw',secret,'AES-GCM',false,['encrypt']);
 const pk=new Uint8Array(await crypto.subtle.exportKey('pkcs8',pair.privateKey));
 try{
  const box=encode(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:msg(uid,pin,cert)},k,pk));
  return {code:encode(secret.buffer),backup:{pin,cert,iv:encode(iv.buffer),box}};
 }finally{pk.fill(0);secret.fill(0)}
}
export async function recover(root:string,uid:string,b:Standby,code:string){
 const {pin,cert,iv,box}=b;
 if(!await certified(root,pin,cert)||!/^[\w-]{43}$/.test(code))throw Error('code');
 const k=await crypto.subtle.importKey('raw',decode(code),'AES-GCM',false,['decrypt']);
 const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(iv),additionalData:msg(uid,pin,cert)},k,decode(box)));
 try{
  const privateKey=await crypto.subtle.importKey('pkcs8',bytes,algo,false,['sign']);
  const publicKey=await pub(pin);
  if(!await crypto.subtle.verify(sig,publicKey,await crypto.subtle.sign(sig,privateKey,msg(uid)),msg(uid)))throw Error('binding');
  return {privateKey,publicKey,cert};
 }finally{bytes.fill(0)}
}
const payload=(uid:string,token:string,mode:string,b:Standby,previous="")=>msg(mode,uid,token,b.pin,b.cert,b.iv,b.box,...(previous?[previous]:[]));
export function authorizeChange(key:CryptoKey,uid:string,token:string,mode:string,b:Standby,previous=""){return sign(key,payload(uid,token,mode,b,previous))}
export async function verifyChange(root:string,uid:string,token:string,p:any,active=root){
 const {mode,backup:b,proof}=p;
 const ok=(s:unknown,n:number)=>typeof s==='string'&&s.length===n&&/^[a-zA-Z0-9_-]+$/.test(s);
 if(!['save','activate','add'].includes(mode)||!b||Object.keys(b).length!==4||!ok(b.pin,122)||typeof b.cert!=="string"||b.cert.length>1556||p.previous!==undefined&&!ok(p.previous,16)||!ok(b.iv,16)||typeof b.box!=='string'||!/^[\w-]{100,512}$/.test(b.box)||!ok(proof,86))return false;
 if(mode==='save'&&(b.cert.split('.')[1]??root)!==active)return false;
 return await certified(root,b.pin,b.cert)&&crypto.subtle.verify(sig,await pub(mode==='save'?active:b.pin),decode(proof),payload(uid,token,mode,b,p.previous));
}
