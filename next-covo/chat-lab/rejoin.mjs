import {recover} from './commit-repair.mjs';
import {advance,restoreVisible} from './handover.mjs';

// An approved fresh leaf, never a copy of a different endpoint's MLS state.
// prepare is interactive. Persist its sealed packets before freezing any rooms.
export async function resumeOrRejoin(store,s,room,saved,partial,prepare){
 try{return await recover(store,s,room,saved,partial)}
 catch(error){
  if(error.message!=='trusted rejoin needed'||!prepare)throw error;
 }
 const pending=await prepare();
 return installRejoin(store,s,room,pending);
}
export async function installRejoin(store,s,room,{data,key,proof}){
 const {request,packages}=data;
 const {kept,next,old,plan}=request;
 if(old!==s.device||kept.uid!==s.uid||next.uid!==s.uid||old===next.device||
    next.pub===s.pub||kept.device===old||!proof)throw Error('rejoin scope');
 const index=plan.rooms.findIndex(r=>r.room===room);
 if(index<0||new Set(plan.rooms.map(r=>r.room)).size!==plan.rooms.length)throw Error('rooms');
 for(const r of plan.rooms){
  const [removed,added]=r.changes??[];
  if(!removed||!added||[removed,added].some(c=>c.roster.some(m=>m.device===old))||
    removed.roster.some(m=>m.device===next.device)||
    !added.roster.some(m=>m.device===next.device&&m.uid===s.uid))throw Error('fresh leaf');
 }
 // Validate installation proof before changing any access, including retries.
 const {confirmation}=await import('./handover.mjs');
 const {decode}=await import('../../src/crypto/deviceKeys.ts');
 const pub=await crypto.subtle.importKey('spki',decode(next.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},pub,proof,confirmation(plan)))throw Error('installation');
 await advance(store,data);
 await advance(store,data,true,proof);
 const step=plan.rooms[index];
 const result=await restoreVisible(store,next,key,plan.id,step,packages[index].find(p=>p.device===next.device));
 return {state:result.state,group:result.group,after:step.after,lines:[],rejoined:true};
}
