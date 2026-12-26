import {decode} from '../../src/crypto/deviceKeys.ts';
const alg={name:'ECDSA',hash:'SHA-256'};
export function payload({kept,old,next,revision,plan}){
 return new TextEncoder().encode(JSON.stringify(['Covo lab swap v1',kept.uid,kept.device,
  kept.pub,kept.at,old,next.uid,next.device,next.pub,next.at,revision,plan??null]));
}
// Only the test harness has both synthetic signers. A deployed client would
// sign on each device separately after checking the selected device and key.
export async function approve(keeper,old,next,revision,plan=null){
 const request={kept:keeper.session,old:old.session.device,next:next.session,revision,plan};
 const bytes=payload(request);
 return {...request,proofs:await Promise.all([keeper,next].map(c=>crypto.subtle.sign(alg,c.key,bytes)))};
}
export async function verifySwap(request){
 const {kept,old,next,revision,proofs}=request;
 if(kept.uid!==next.uid||kept.pub===next.pub||next.at!==kept.at)throw Error('identity');
 for(const [i,s] of [kept,next].entries()){
  const key=await crypto.subtle.importKey('spki',decode(s.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify(alg,key,proofs[i],payload(request)))throw Error('proof');
 }
 return [old,kept.uid,kept.device,kept.pub,kept.at,next.device,next.pub,revision];
}
export async function swap(store,request){
 const args=await verifySwap(request);
 await store.run('INSERT INTO swap_command VALUES(?,?,?,?,?,?,?,?,?)',...args,request.plan?JSON.stringify(request.plan):null);
}
