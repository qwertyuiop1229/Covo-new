import {decode,encode,type DevicePublicKeys} from '../../../src/crypto/deviceKeys';

export async function createRegistrationReceiptKey(secret:string, scope:string){
  const material=new TextEncoder().encode(JSON.stringify(['Covo verified registration MAC v1',scope,secret]));
  const hash=await crypto.subtle.digest('SHA-256',material);
  material.fill(0);
  return crypto.subtle.importKey('raw',hash,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}

export function registrationReceiptBody(uid:string,email:string,at:number,keys:DevicePublicKeys){
  return new TextEncoder().encode(JSON.stringify(['Covo verified registration v1',uid,email,at,keys.version,keys.uid,
    keys.deviceId,keys.accountSigningPublicKey,keys.deviceSigningPublicKey,keys.agreementPublicKey,
    keys.accountSignature,keys.deviceSignature]));
}

export async function sealRegistration(key:CryptoKey,uid:string,email:string,at:number,keys:DevicePublicKeys){
  return encode(await crypto.subtle.sign('HMAC',key,registrationReceiptBody(uid,email,at,keys)));
}

export function verifyRegistration(key:CryptoKey,receipt:string,uid:string,email:string,at:number,keys:DevicePublicKeys){
  return typeof receipt==='string' && /^[A-Za-z0-9_-]{43}$/.test(receipt) &&
    crypto.subtle.verify('HMAC',key,decode(receipt),registrationReceiptBody(uid,email,at,keys));
}
