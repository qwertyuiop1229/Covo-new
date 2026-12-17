import {encode,decode,isDeviceId} from './deviceKeys';
import {contactBinding,firstContact} from './firstContact';
import {contactSigners} from './contactSigners';

export type Signer=typeof contactSigners[number];
export type Proof={id:string;binding:string;issuer:string;issued:number;signature:string; inviteDevice?:string};
export type ProofEntry=Pick<Proof,'id'|'binding'|'issued'|'inviteDevice'>;
const algorithm={name:'ECDSA',namedCurve:'P-256'};
const signing={name:'ECDSA',hash:'SHA-256'};
export const lifetime=7*86400000;
export const generateSigner=()=>crypto.subtle.generateKey(algorithm,false,['sign','verify']) as Promise<CryptoKeyPair>;
export async function issuerId(scope:string,uid:string){
  const issuer=encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['Covo signer v1',scope,uid]))));
  return issuer;
}
export async function descriptor(scope:string,uid:string,device:string,key:CryptoKey){
  return {scope,device,issuer:await issuerId(scope,uid),key:encode(await crypto.subtle.exportKey('spki',key))};
}
function message(scope:string,p:Omit<Proof,'signature'>){
  const fields=[scope,p.issuer,p.id,p.binding,p.issued];
  return new TextEncoder().encode(JSON.stringify(p.inviteDevice===undefined
    ? ['Covo initial DM trust v1',...fields]
    : ['Covo invited DM trust v2',...fields,p.inviteDevice]));
}
export async function signContact(signer:Signer,key:CryptoKey,entry:ProofEntry){
  const p={...entry,issuer:signer.issuer};
  return {...p,signature:encode(await crypto.subtle.sign(signing,key,message(signer.scope,p)))};
}
export function proofLifetimeAllows(proof:Proof,now:number){
  return proof?.inviteDevice===undefined ? now-proof?.issued<lifetime : isDeviceId(proof.inviteDevice);
}
export async function verifyContact(scope:string,uid:string,fingerprint:string,p:Proof,now=Date.now(),anchors=contactSigners){
  try{
    if(!p || !Number.isSafeInteger(p.issued) || p.issued>now || !proofLifetimeAllows(p,now) ||
      !/^[A-Za-z0-9_-]{86}$/.test(p.signature) || !/^[a-f0-9]{64}$/.test(p.binding))return 'unknown';
    const matches=anchors.filter(a=>a.scope===scope && a.issuer===p.issuer);
    if(matches.length!==1)return 'unknown';
    const entry=await contactBinding(scope,uid,fingerprint);
    if(entry.id!==p.id)return 'unknown';
    const key=await crypto.subtle.importKey('spki',decode(matches[0].key),algorithm,true,['verify']);
    if(!await crypto.subtle.verify(signing,key,decode(p.signature),message(scope,p)))return 'unknown';
    return entry.binding===p.binding?'verified':'conflict';
  }catch{return 'unknown';}
}
export async function checkFirst(scope:string,uid:string,fingerprint:string,fetchProof:()=>Promise<Proof>,anchors=contactSigners){
  const local=await firstContact(scope,uid,fingerprint);
  if(local!=='unknown'||!anchors.some(a=>a.scope===scope))return local;
  try{return await verifyContact(scope,uid,fingerprint,await fetchProof(),Date.now(),anchors);}
  catch{return 'unknown';}
}
