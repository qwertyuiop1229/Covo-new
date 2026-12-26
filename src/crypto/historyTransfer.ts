import { decode, verifyDevicePublicKeys, type DevicePublicKeys } from './deviceKeys';
import { expireLocalPosts, trimSecureHistory } from '../utils/secureHistory';
import { readSecureMessageActions, decodeSecureMessageAction } from '../utils/secureMessageActions';

export type HistoryLine={id:string;text:string;author:string;confirmedAt?:number;delivery?:string};
export type TransferPeer={local:DevicePublicKeys;remote:DevicePublicKeys;key:CryptoKey;revision:number};
const utf=new TextEncoder();
export const maxHistoryBytes=800000;

export function transferable(lines:HistoryLine[], hidden:string[]=[]){
  const safe=expireLocalPosts(lines.filter(l=>!l.delivery),l=>l.author,hidden);
  const {removed,messages}=readSecureMessageActions(safe,l=>l.author,hidden);
  const visible=new Set(messages.map(m=>m.id));
  return safe.filter(line=>{
    const action=decodeSecureMessageAction(line.text);
    if(!action || action.type==='reply') return !removed.has(line.id);
    return action.type==='retract' || visible.has(action.target);
  }).map(({id,text,author,confirmedAt})=>({id,text,author,confirmedAt}));
}

// Both ends must be at the same cursor. Keep the local order and local
// moderation decisions. Only fill gaps before a common event or at the start.
export function mergeTransferred(local:HistoryLine[],incoming:HistoryLine[],hidden:string[]=[],expired:string[]=[]){
  const known=new Map(local.map(l=>[l.id,l]));
  const excluded=new Set([...hidden,...expired,...readSecureMessageActions(local,l=>l.author,hidden).removed]);
  const source=transferable(incoming);
  const before=new Map<string,HistoryLine[]>();
  let next='',added=0;
  for(let i=source.length-1;i>=0;i--){
    const item=source[i],prior=known.get(item.id);
    if(prior){
      if(prior.author!==item.author || prior.text!==item.text) throw Error('History mismatch');
      next=item.id;
    }else if(!excluded.has(item.id)){
      const bucket=before.get(next)??[];
      bucket.push(item);before.set(next,bucket);added++;
    }
  }
  if(!added) return local;
  const merged=local.flatMap(l=>[...(before.get(l.id)??[]).reverse(),l]);
  // A transfer may include only old, pre-enrollment messages.
  const tail=(before.get('')??[]).reverse();
  if(next) merged.push(...tail);
  else merged.unshift(...tail);
  return trimSecureHistory(expireLocalPosts(merged,l=>l.author,hidden),l=>l.author,{hidden});
}

export async function material(pair:TransferPeer,sending:boolean,scope:string,salt:Uint8Array<ArrayBuffer>,purpose:'Covo history v1'|'Covo peer proof v1'='Covo history v1'){
  const {local,remote,key,revision}=pair;
  if(local.uid!==remote.uid || local.deviceId===remote.deviceId ||
    local.accountSigningPublicKey!==remote.accountSigningPublicKey ||
    !await verifyDevicePublicKeys(remote) || !await verifyDevicePublicKeys(local)) throw Error('Unapproved pair');
  const info=utf.encode(JSON.stringify([purpose,local.uid,local.accountSigningPublicKey,revision,
    sending?local.deviceId:remote.deviceId,sending?remote.deviceId:local.deviceId,scope]));
  const publicKey=await crypto.subtle.importKey('spki',decode(remote.agreementPublicKey),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const secret=await crypto.subtle.deriveBits({name:'ECDH',public:publicKey},key,256);
  const base=await crypto.subtle.importKey('raw',secret,'HKDF',false,['deriveKey']);
  new Uint8Array(secret).fill(0);
  return crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt,info},base,{name:'AES-GCM',length:256},false,[sending?'encrypt':'decrypt']);
}

// Only compress the display snapshot, before encryption. Bound expansion
// before allocating the decoded JSON, even for authenticated input.
const maxPlainBytes=8*1024*1024;
export async function packHistory(value: unknown){
  const plain=utf.encode(JSON.stringify(value));
  if(plain.length>maxPlainBytes) throw Error('history-size');
  let payload=plain;
  if(plain.length>=1024 && typeof CompressionStream!=='undefined'){
    const stream=new Blob([plain]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed=new Uint8Array(await new Response(stream).arrayBuffer());
    if(compressed.length<plain.length) payload=compressed;
  }
  const body=new Uint8Array(payload.length+1);
  body[0]=payload===plain?0:1;
  body.set(payload,1);
  return body;
}

export async function unpackHistory(buffer:ArrayBuffer){
  if(new Uint8Array(buffer)[0]===0){
    if(buffer.byteLength-1>maxPlainBytes)throw Error('history-size');
    return buffer.slice(1);
  }
  if(new Uint8Array(buffer)[0]!==1)throw Error('Invalid history encoding');
  let total=0;
  const bounded=new TransformStream<Uint8Array,Uint8Array>({
    transform(part,controller){
      total+=part.length;
      if(total>maxPlainBytes)throw Error('history-size');
      controller.enqueue(part);
    }
  });
  const stream=new Blob([buffer.slice(1)]).stream().pipeThrough(new DecompressionStream('gzip')).pipeThrough(bounded);
  return new Response(stream).arrayBuffer();
}
export async function sealHistory(pair:TransferPeer,scope:string,lines:HistoryLine[]){
  const body=await packHistory(lines);
  if(body.length+60>maxHistoryBytes) throw Error('history-size');
  const salt=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await material(pair,true,scope,salt);
  const data=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,body);
  const bytes=new Uint8Array(data.byteLength+44);
  bytes.set(salt);bytes.set(iv,32);bytes.set(new Uint8Array(data),44);
  return bytes;
}
export async function openHistory(pair:TransferPeer,scope:string,bytes:Uint8Array){
  if(bytes.length<62 || bytes.length>maxHistoryBytes) throw Error('Invalid history');
  const key=await material(pair,false,scope,bytes.slice(0,32));
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(32,44)},key,bytes.slice(44));
  const rows: unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await unpackHistory(plain)));
  return validateHistoryRows(rows);
}
export function validateHistoryRows(rows: unknown): HistoryLine[] {
  if(!Array.isArray(rows) || rows.some(l=>!l || typeof l.id!=='string'||!l.id || typeof l.text!=='string' ||
    typeof l.author!=='string' || !l.author || l.delivery || (l.confirmedAt!==undefined && !Number.isSafeInteger(l.confirmedAt))) ||
    new Set(rows.map(l=>l.id)).size!==rows.length) throw Error('Invalid history');
  return rows;
}
