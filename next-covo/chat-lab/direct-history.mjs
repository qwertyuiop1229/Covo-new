import {Aes128Gcm,CipherSuite,DhkemP256HkdfSha256,HkdfSha256} from '@hpke/core';
import {encode,decode} from '../../src/crypto/deviceKeys.ts';
const suite=new CipherSuite({kem:new DhkemP256HkdfSha256(),kdf:new HkdfSha256(),aead:new Aes128Gcm()});
const bytes=value=>new TextEncoder().encode(JSON.stringify(value));
const info=bytes(['Covo direct history',1]);
const alg={name:'ECDSA',hash:'SHA-256'};
export async function sealHistory(room,recipient,commit,lines,uid,peer,sign){
 const recipientPublicKey=await crypto.subtle.importKey('spki',decode(recipient.agreement),{name:'ECDH',namedCurve:'P-256'},true,[]);
 const records=[];
 let remaining=56000;
 for(const line of lines.slice(-50).reverse()){
  if(!line.id)continue;
  const actor=line.mine?uid:peer;
  const aad=bytes([room,recipient.device,commit,line.id,actor]);
  const sender=await suite.createSenderContext({recipientPublicKey,info});
  const enc=encode(sender.enc),cipher=encode(await sender.seal(bytes(line.body),aad));
  const sig=await sign(bytes([encode(aad.buffer),enc,cipher]));
  const record={id:line.id,enc,cipher,sig};
  remaining-=JSON.stringify(record).length;
  if(remaining<0)break;
  records.push(record);
 }
 return records;
}
export async function openHistory(room,device,commit,records,uid,key,source){
 const verifier=await crypto.subtle.importKey('spki',decode(source),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 const lines=[];
 for(const {actor,id,data} of records){
  const {enc,cipher,sig}=JSON.parse(data);
  const aad=bytes([room,device,commit,id,actor]);
  if(!await crypto.subtle.verify(alg,verifier,decode(sig),bytes([encode(aad.buffer),enc,cipher])))throw Error('history signature');
  const receiver=await suite.createRecipientContext({recipientKey:key,enc:decode(enc),info});
  const body=JSON.parse(new TextDecoder().decode(await receiver.open(decode(cipher),aad)));
  if(typeof body!=='string'||body.length>2000)throw Error('history');
  lines.push({mine:actor===uid,body,id});
 }
 return lines;
}
