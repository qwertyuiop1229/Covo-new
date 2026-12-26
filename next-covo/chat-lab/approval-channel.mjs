import {payload} from './swap.mjs';
// Only authenticated host sessions can call these methods. No public HTTP handler.
const matches=(a,b)=>['uid','device','pub','at'].every(k=>a[k]===b[k]);
export function approvalChannel(clock=Date.now){
 const pending=new Map();
 function end(t,reason){
  if(pending.get(t.id)!==t)return;
  pending.delete(t.id);clearTimeout(t.timer);t.resolve({rejoined:false,reason});
 }
 return {
  async start(session,request,deliver,install){
   const {kept,next,old}=request;
   if(!matches(session,next)||kept.uid!==next.uid||kept.device===next.device||old===kept.device)throw Error('identity');
   const id=crypto.randomUUID(),until=clock()+120000;
   const signed=structuredClone(request);
   const input=payload(signed);
   const challenge=new TextEncoder().encode(JSON.stringify([id,until,Array.from(await crypto.subtle.digest('SHA-256',input))]));
   const code=String(new DataView(await crypto.subtle.digest('SHA-256',challenge)).getUint32(0)%1000000).padStart(6,'0');
   let resolve;
   const ready=new Promise(r=>resolve=r);
   if([...pending.values()].some(t=>t.kept.uid===kept.uid))throw Error('already requested');
   const t={id,until,kept:signed.kept,next:signed.next,input,install,resolve,signed};
   pending.set(id,t);
   t.timer=setTimeout(()=>end(t,'expired'),120000);
   try{await deliver({id,code,until})}catch(e){end(t,'delivery');throw e}
   return {id,code,ready};
  },
  cancel(session,id){
   const t=pending.get(id);
   if(t&&matches(session,t.next))end(t,'cancelled');
  },
  async decide(session,id,accept,sign){
   const t=pending.get(id);
   if(!t||!matches(session,t.kept))throw Error('denied');
   if(clock()>=t.until){end(t,'expired');throw Error('expired')}
   if(accept!==true){end(t,'declined');return}
   const signature=await sign(t.input);
   if(pending.get(id)!==t||clock()>=t.until){end(t,'expired');throw Error('expired')}
   clearTimeout(t.timer);pending.delete(id);
   t.signed.proofs[0]=signature;
   try{const result=await t.install(t.signed);t.resolve({rejoined:result.rejoined===true})}
   catch(e){t.resolve({rejoined:false,reason:'changed'});throw e}
  }
 };
}
