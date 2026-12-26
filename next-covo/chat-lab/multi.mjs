// Independent experiment: one two-account MLS group, one leaf per device.
// Identity and membership distribution are controlled by the test fixture.
import {encryptMlsMessage,receiveMlsEvent} from '../../src/crypto/mlsGroup.ts';
export function endpoint(room,client,{group,state}){
 const {uid,device}=client.session;
 const multiplicity=new Map();
 for(const r of group.roster)multiplicity.set(r.uid,(multiplicity.get(r.uid)??0)+1);
 if(!room.startsWith('dm/multi/')||multiplicity.size!==2||Math.max(...multiplicity.values())>2||
    !group.roster.some(m=>m.uid===uid&&m.device===device))throw Error('roster');
 let chain=Promise.resolve();
 const serial=fn=>{
  const task=chain.then(fn);
  chain=task.catch(()=>{});
  return task;
 };
 return {
  send(text){return serial(async()=>{
   const id=crypto.randomUUID(),next=await encryptMlsMessage(room,state,group,id,uid,text);
   const packet=await client.event(room,'post','',JSON.stringify({device,mls:next.wire}),id,group.epoch);
   state=next.state;
   return packet;
  })},
  read(event){return serial(async()=>{
   if(event.kind!=='post'||!event.wire||event.epoch!==group.epoch)throw Error('unexpected post');
   const packet=JSON.parse(event.wire);
   if(!group.roster.some(m=>m.uid===event.actor&&m.device===packet.device))throw Error('sender');
   const next=await receiveMlsEvent(room,state,group.roster,{...event,wire:packet.mls,author:event.actor,
    authorDevice:packet.device,kind:'message'});
   state=next.state;
   return next.line.text;
  })}
 };
}
