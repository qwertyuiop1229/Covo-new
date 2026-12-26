// Local MLS catch-up. The client retains only its own starting snapshot.
// The lab supplies authenticated commit records separately from the D1 events.
import {receiveMlsEvent} from '../../src/crypto/mlsGroup.ts';
import {expiring} from './expiry-scope.mjs';
import {resume} from './expiry.mjs';
export async function catchUp(store,s,room,saved,commits,clock=Date.now()){
 if(!expiring(room)||room.startsWith('dm/expiry/'))throw Error('unsupported');
 const current=async()=>{
  const [a]=await store.run(`SELECT a.epoch,a.since,(SELECT rev FROM policy WHERE id=1) rev,
   (SELECT head FROM room_head WHERE room=a.room) head
   FROM access a WHERE a.room=? AND a.device=? AND a.uid=? AND a.pub=? AND a.cutoff<? AND a.frozen=0`,
   room,s.device,s.uid,s.pub,s.at);
  if(!a)throw Error('denied');
  return a;
 };
 const start=await current();
 const {group,lines=[],state:initial,after=0}=structuredClone(saved);
 let state=initial,cursor=after,index=0;
 const mine=roster=>roster.some(m=>m.device===s.device&&m.uid===s.uid);
 if(!mine(group.roster)||group.epoch<start.since||group.epoch>start.epoch||cursor>start.head||
   saved.pending||commits.length!==start.epoch-group.epoch)throw Error('fresh state required');
 const cache=new Map(lines.map(l=>[l.seq,l]));
 async function advanceTo(epoch){
  if(epoch<group.epoch||epoch>start.epoch)throw Error('epoch');
  while(group.epoch<epoch){
   const c=commits[index++];
   if(!c||c.kind!=='commit'||c.epoch!==group.epoch+1||c.seq!==group.seq+1||!mine(c.roster))throw Error('key history');
   const next=await receiveMlsEvent(room,state,group.roster,c);
   state=next.state;
   Object.assign(group,{epoch:c.epoch,seq:c.seq,roster:next.roster});
  }
 }
 while(cursor<start.head){
  const page=await store.pull(s,room,cursor,start.epoch);
  if(!page.length)break;
  for(const e of page){
   if(e.seq<=cursor||e.seq>start.head)throw Error('sync changed');
   cursor=e.seq;
   if(!e.wire||!['post','reaction'].includes(e.kind))continue;
   await advanceTo(e.epoch);
   const envelope=room.startsWith('dm/multi/')?JSON.parse(e.wire):null;
   const next=await receiveMlsEvent(room,state,group.roster,{...e,kind:'message',
    wire:envelope?.mls??e.wire,author:e.actor,authorDevice:envelope?.device});
   state=next.state;
   if(e.kind==='post')cache.set(e.seq,{seq:e.seq,id:e.id,text:next.line.text});
  }
  if(page.length<50)break;
 }
 await advanceTo(start.epoch);
 const active=await store.run('SELECT device,uid FROM access WHERE room=?',room);
 if(active.length!==group.roster.length||active.some(a=>!group.roster.some(m=>m.uid===a.uid&&m.device===a.device)))throw Error('roster');
 await resume(store,s,room,cache,clock);
 const end=await current();
 if(end.epoch!==start.epoch||end.rev!==start.rev||end.head!==start.head)throw Error('sync changed');
 return {state,group,after:start.head,lines:[...cache.values()]};
}
