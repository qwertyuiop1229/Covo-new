import {verifiedPeers} from './verifiedPeers';
import {bytesToHex} from '@noble/hashes/utils.js';

const day=86400000;
async function digest(parts:string[]){
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(parts)))));
}

export async function contactBinding(scope:string,uid:string,fingerprint:string){
  const key=fingerprint.replaceAll(' ','');
  if(!scope || !uid || !/^[0-9A-F]{64}$/.test(key)) throw Error('Invalid public identity');
  const id=await digest(['Covo contact v1',scope,uid]);
  return {id,binding:await digest(['Covo account v1',id,key])};
}

// Called only for verified bundles and rooms without prior evidence.
// A release can bootstrap trust, never replace a local confirmation.
export async function firstContact(scope:string,uid:string,fingerprint:string,entries=verifiedPeers,now=Date.now()){
  if(!entries.length) return 'unknown';
  const candidate=await contactBinding(scope,uid,fingerprint);
  const matches=entries.filter(e=>e.id===candidate.id);
  if(!matches.length) return 'unknown';
  const entry=matches[0];
  if(matches.length!==1 || entry.binding!==candidate.binding) return 'conflict';
  if(!Number.isSafeInteger(entry.issued) || entry.issued>now || now-entry.issued>=7*day) return 'unknown';
  return 'verified';
}

// Direction matters: scanning your own screen cannot confirm the other account.
export async function contactQr(scope:string,from:string,to:string,fingerprint:string){
  if(!to || from===to) throw Error('Invalid recipient');
  const {binding}=await contactBinding(scope,from,fingerprint);
  return 'COVO-DM-1:'+await digest(['Covo direct QR v1',binding,to]);
}
