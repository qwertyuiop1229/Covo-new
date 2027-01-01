import {zip} from './direct-archive.mjs';
import {Aes128Gcm,CipherSuite,DhkemP256HkdfSha256,HkdfSha256} from '@hpke/core';
import {encode,decode} from '../src/crypto/deviceKeys.ts';
const suite=new CipherSuite({kem:new DhkemP256HkdfSha256(),kdf:new HkdfSha256(),aead:new Aes128Gcm()});
const bytes=x=>new TextEncoder().encode(JSON.stringify(x));
const info=bytes(['Covo server post',1]);
const alg={name:'ECDSA',hash:'SHA-256'};
const publicKey=spki=>crypto.subtle.importKey('spki',decode(spki),{name:'ECDH',namedCurve:'P-256'},true,[]);
const metadata=(room,e)=>['Covo general v1',room,e.epoch,e.id,e.uid,e.device,...(e.reply?['reply',e.reply]:[])];
export async function sealPost(room,epoch,roster,keys,sign,message,reply='',id=crypto.randomUUID()){
 const post={reply,epoch,id,uid:keys.uid,device:keys.deviceId};
 const raw=crypto.getRandomValues(new Uint8Array(32));
 const content=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 const context=metadata(room,post);
 const iv=crypto.getRandomValues(new Uint8Array(12));
 let plain=new TextEncoder().encode(message);
 if(plain.length>=200&&typeof CompressionStream!=='undefined'&&typeof DecompressionStream!=='undefined'){
  const zipped=await zip(plain,new CompressionStream('gzip'));
  if(zipped.length+1<plain.length)plain=new Uint8Array([255,...zipped]);
 }
 const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:bytes(context)},content,plain);
 post.body=encode(new Uint8Array([...iv,...new Uint8Array(data)]).buffer);
 try{
  post.boxes=Object.fromEntries(await Promise.all(roster.map(async r=>{
   const sender=await suite.createSenderContext({recipientPublicKey:await publicKey(r.agreement),info});
   const wrapped=await sender.seal(raw,bytes([...context,r.uid,r.device]));
   return [r.device,encode(new Uint8Array([...new Uint8Array(sender.enc),...new Uint8Array(wrapped)]).buffer)];
  })));
 }finally{raw.fill(0)}
 post.sig=await sign(bytes([...context,post.body]));
 return post;
}
const verificationKey=spki=>crypto.subtle.importKey('spki',decode(spki),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
export function postKeyCache(){
 const senders=new Map();
 let recipient;
 return {
  sender(spki){
   if(!senders.has(spki))senders.set(spki,verificationKey(spki));
   return senders.get(spki);
  },
  recipient(spki){return recipient??=publicKey(spki)}
 };
}
export async function openPost(room,e,keys,agreement,cache){
 const context=metadata(room,e);
 const pub=await (cache?cache.sender(e.pub):verificationKey(e.pub));
 if(!await crypto.subtle.verify(alg,pub,decode(e.sig),bytes([...context,e.body])))throw Error('signature');
 const box=decode(e.box);
 const recipientKey={privateKey:agreement,publicKey:await (cache?cache.recipient(keys.agreementPublicKey):publicKey(keys.agreementPublicKey))};
 const receiver=await suite.createRecipientContext({recipientKey,enc:box.slice(0,65),info});
 const raw=await receiver.open(box.slice(65),bytes([...context,keys.uid,keys.deviceId]));
 const content=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);
 new Uint8Array(raw).fill(0);
 const data=decode(e.body);
 const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:bytes(context)},content,data.slice(12)));
 const text=new TextDecoder('utf-8',{fatal:true}).decode(plain[0]===255?await zip(plain.slice(1),new DecompressionStream('gzip')):plain);
 if(!text.trim()||text.length>2000)throw Error('length');
 return text;
}

// Rewrap a single per-post key, without transferring any device secret or reading the message.
export async function rewrapPage(room,page,keys,agreement,target,recipient){
 const recipientKey={privateKey:agreement,publicKey:await publicKey(keys.agreementPublicKey)};
 const recipientPublicKey=await publicKey(recipient);
 const items=[];
 for(const row of page){
  const context=metadata(room,row),box=decode(row.box);
  const source=await suite.createRecipientContext({recipientKey,enc:box.slice(0,65),info});
  const raw=await source.open(box.slice(65),bytes([...context,keys.uid,keys.deviceId]));
  try{
   const sender=await suite.createSenderContext({recipientPublicKey,info});
   const wrapped=await sender.seal(raw,bytes([...context,keys.uid,target]));
   items.push({seq:row.seq,id:row.id,box:encode(new Uint8Array([...new Uint8Array(sender.enc),...new Uint8Array(wrapped)]).buffer)});
  }finally{new Uint8Array(raw).fill(0)}
 }
 return items;
}
