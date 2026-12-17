import {decode} from './deviceKeys';
import {material,type TransferPeer} from './historyTransfer';

const utf=new TextEncoder();
const signature={name:'ECDSA',hash:'SHA-256'};

// A signature of the exact expected context, not a transferable account credential.
function challenge(pair:TransferPeer,sending:boolean,scope:string){
  const {local,remote,revision}=pair;
  return utf.encode(JSON.stringify(['Covo verified peer v1',local.uid,local.accountSigningPublicKey,
    revision,sending?local.deviceId:remote.deviceId,sending?remote.deviceId:local.deviceId,scope]));
}
export async function sealProof(pair:TransferPeer,scope:string,signer:CryptoKey){
  const salt=crypto.getRandomValues(new Uint8Array(32));
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await material(pair,true,scope,salt,'Covo peer proof v1');
  const signed=await crypto.subtle.sign(signature,signer,challenge(pair,true,scope));
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,signed);
  return new Uint8Array([...salt,...iv,...new Uint8Array(encrypted)]);
}
export async function verifyProof(pair:TransferPeer,scope:string,wire:Uint8Array){
  if(wire.length!==124) return false;
  try{
    const key=await material(pair,false,scope,wire.slice(0,32),'Covo peer proof v1');
    const signed=await crypto.subtle.decrypt({name:'AES-GCM',iv:wire.slice(32,44)},key,wire.slice(44));
    const sender=await crypto.subtle.importKey('spki',decode(pair.remote.deviceSigningPublicKey),
      {name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    return await crypto.subtle.verify(signature,sender,signed,challenge(pair,false,scope));
  }catch{return false;}
}
