import {openDeviceVaultStore} from './deviceStore';
import {openDB} from 'idb';
import {generateSigner,descriptor} from './contactProof';
import {contactSigners} from './contactSigners';

export async function localSigner(scope:string,uid:string,create=false){
  const vault=await openDeviceVaultStore(JSON.parse(scope)[1]).read(uid);
  if(!vault?.registered || vault.uid!==uid){
    if(create)throw Error('Device required');
    return;
  }
  const device=vault.publicKeys.deviceId;
  const db=await openDB('covo-contact-signing',1,{upgrade(db){db.createObjectStore('keys');}});
  try{
    const id=JSON.stringify([scope,uid,device]);
    let pair:CryptoKeyPair=await db.get('keys',id);
    if(!pair && create){
      pair=await generateSigner();
      await db.add('keys',pair,id);
      pair=await db.get('keys',id);
    }
    if(!pair)return;
    const signer=await descriptor(scope,uid,device,pair.publicKey);
    const trusted=contactSigners.some(a=>a.scope===scope && a.issuer===signer.issuer && a.device===device && a.key===signer.key);
    if(trusted && create){
      // Local, domain-separated probe. Never produce a usable contact approval.
      const challenge=new TextEncoder().encode('Covo local signer test v1 '+crypto.randomUUID());
      const algorithm={name:'ECDSA',hash:'SHA-256'};
      if(pair.privateKey.extractable)throw Error('Unsafe signing key');
      const signature=await crypto.subtle.sign(algorithm,pair.privateKey,challenge);
      if(!await crypto.subtle.verify(algorithm,pair.publicKey,signature,challenge))throw Error('Signing key mismatch');
    }
    return {signer,trusted,key:pair.privateKey};
  }finally{db.close();}
}
