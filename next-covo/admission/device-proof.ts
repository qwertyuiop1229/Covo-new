import {encode,decode} from '../../src/crypto/deviceKeys';
const algorithm={name:'ECDSA',hash:'SHA-256'};
async function body(token:string,at:number){
 const hash=encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
 return new TextEncoder().encode(JSON.stringify(['Covo 40C admission GET /ready v1',at,hash]));
}
export async function prove(key:CryptoKey,token:string,at=Date.now()){
 return at+'.'+encode(await crypto.subtle.sign(algorithm,key,await body(token,at)));
}
export async function checkDevice(proof:string,token:string,pub:string){
 if(!/^\d{13}\.[\w-]{86}$/.test(proof))return false;
 const [at,sig]=proof.split('.');
 if(Math.abs(Date.now()-Number(at))>60000)return false;
 const key=await crypto.subtle.importKey('spki',decode(pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 return crypto.subtle.verify(algorithm,key,decode(sig),await body(token,Number(at)));
}
