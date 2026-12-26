import {contactBinding} from './firstContact';
import {isDeviceId} from './deviceKeys';

const protocol='COVO-ADMIN-1';
export async function registrationQr(scope:string,uid:string,device:string,fingerprint:string,now=Date.now()){
  const {id}=await contactBinding(scope,uid,fingerprint);
  return JSON.stringify([protocol,id,device,fingerprint.replaceAll(' ',''),now]);
}

export async function parseRegistrationQr(raw:string,scope:string,uid:string,now=Date.now()){
  const fields=JSON.parse(raw);
  if(!Array.isArray(fields)||fields.length!==5)throw Error('Invalid QR');
  const [version,id,device,fingerprint,created]=fields;
  if(version!==protocol || !isDeviceId(device) || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid) ||
     typeof fingerprint!=='string' || !/^[A-F0-9]{64}$/.test(fingerprint) ||
     !Number.isSafeInteger(created) || created>now+60000 || now-created>=300000)throw Error('Invalid QR');
  const binding=await contactBinding(scope,uid,fingerprint);
  if(binding.id!==id)throw Error('Wrong account');
  return {binding,request:{op:'checkContact',uid,device,fingerprint}};
}

export async function callCode(raw:string){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('Covo live check v1 '+raw));
  return Array.from(new Uint8Array(digest,0,16),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase().match(/.{4}/g)!.join(' ');
}
