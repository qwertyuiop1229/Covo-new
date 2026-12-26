import {validateChanges} from './commit-repair.mjs';
// Lab: each endpoint keeps its own non-exportable wrapping key outside the
// disposable coordinator. Only ciphertext is included in the restart file.
import {decode} from '../../src/crypto/deviceKeys.ts';
import {verifySwap,swap} from './swap.mjs';
const utf=new TextEncoder();
const hex=bytes=>Buffer.from(bytes).toString('hex');
const digest=async data=>hex(await crypto.subtle.digest('SHA-256',data));
function aad(id,room,device,epoch){
 return utf.encode(JSON.stringify(['covo-40i',id,room,device,epoch]));
}
export async function sealEndpoint(key,id,room,device,snapshot){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const additionalData=aad(id,room,device,snapshot.group.epoch);
 const body=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},key,utf.encode(JSON.stringify(snapshot)));
 const bytes=Buffer.concat([iv,Buffer.from(body)]);
 return {device,hash:await digest(bytes),bytes};
}
export async function restoreEndpoint(key,id,{room,before},packet){
 const additionalData=aad(id,room,packet.device,before+2);
 const data=await crypto.subtle.decrypt({name:'AES-GCM',iv:packet.bytes.slice(0,12),additionalData},key,packet.bytes.slice(12));
 const snapshot=JSON.parse(new TextDecoder().decode(data));
 if(snapshot.group.epoch!==before+2||!snapshot.group.roster.some(m=>m.device===packet.device))throw Error('state');
 return snapshot;
}
const alg={name:'ECDSA',hash:'SHA-256'};
export function confirmation(plan){
 return utf.encode(JSON.stringify(['Covo lab installed v1',plan]));
}
export async function confirmDevice(client,key,{request,packages}){
 const {plan,next}=request;
 if(client.session.device!==next.device)throw Error('wrong device');
 for(const [i,room] of plan.rooms.entries()){
  const packet=packages[i].find(p=>p.device===next.device);
  if(!packet||await digest(packet.bytes)!==room.leaves.find(l=>l.device===next.device)?.hash)throw Error('snapshot integrity');
  const {group}=await restoreEndpoint(key,plan.id,room,packet);
  const devices=group.roster.map(m=>m.device).sort();
  if(JSON.stringify(devices)!==JSON.stringify(room.leaves.map(l=>l.device).sort()))throw Error('unverified roster');
 }
 return crypto.subtle.sign(alg,client.key,confirmation(plan));
}
export async function advance(store,{request,packages},publish=false,proof){
 await verifySwap(request);
 const plan=request.plan;
 if(!plan?.rooms.length||packages.length!==plan.rooms.length)throw Error('missing snapshot');
 for(const [i,step] of plan.rooms.entries()){
  validateChanges(step);
  if(!Number.isSafeInteger(step.after)||step.after<0)throw Error('invalid cursor');
  if(packages[i].length!==step.leaves.length)throw Error('missing device');
  for(const [j,leaf] of step.leaves.entries()){
   const p=packages[i][j];
   if(p.device!==leaf.device||await digest(p.bytes)!==leaf.hash)throw Error('snapshot integrity');
  }
 }
 const lookup=async()=>(await store.run('SELECT plan,done FROM rotations WHERE id=?',plan.id))[0];
 let row=await lookup();
 if(!row&&!publish){
  const rooms=await store.run("SELECT room,epoch,frozen FROM access WHERE device=? ORDER BY room",request.kept.device);
  if(rooms.length!==plan.rooms.length)throw Error('rooms');
  for(const [i,r] of rooms.entries()){
   const step=plan.rooms[i];
   if(step.room!==r.room||step.before!==r.epoch||r.frozen)throw Error('room version');
   const roster=await store.run('SELECT device FROM access WHERE room=?',r.room);
   const expected=roster.map(m=>m.device===request.old?request.next.device:m.device).sort();
   if(JSON.stringify(expected)!==JSON.stringify(step.leaves.map(d=>d.device).sort()))throw Error('roster');
  }
  await swap(store,request);
  row=await lookup();
 }
 if(row?.plan!==JSON.stringify(plan))throw Error('mismatch');
 if(!publish||row.done)return row.done?'done':'frozen';
 const key=await crypto.subtle.importKey('spki',decode(request.next.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 if(!proof||!await crypto.subtle.verify(alg,key,proof,confirmation(plan)))throw Error('installation unconfirmed');
 await store.run('UPDATE rotations SET done=1,guard=NULL WHERE id=? AND done=0',plan.id);
 return 'done';
}

/** Only return history after publication and a fresh check of the target device. */
export async function restoreVisible(store,session,key,id,step,packet){
 const {expiring}=await import('./expiry-scope.mjs');
 const {resume}=await import('./expiry.mjs');
 if(!expiring(step.room)||session.device!==packet.device)throw Error('scope');
 const [record]=await store.run('SELECT plan FROM rotations WHERE id=? AND done=1',id);
 const signed=record&&JSON.parse(record.plan).rooms.find(r=>r.room===step.room);
 if(!signed||signed.before!==step.before||
   signed.leaves.find(l=>l.device===session.device)?.hash!==await digest(packet.bytes))throw Error('snapshot');
 const snapshot=await restoreEndpoint(key,id,signed,packet);
 const cache=new Map((snapshot.lines??[]).map(({seq,id,text})=>[seq,{id,text}]));
 await resume(store,session,step.room,cache);
 const [access]=await store.run('SELECT epoch FROM access WHERE device=? AND room=? AND uid=? AND pub=? AND cutoff<? AND frozen=0',
  session.device,step.room,session.uid,session.pub,session.at);
 if(access?.epoch!==signed.before+2)throw Error('rotation');
 return {group:snapshot.group,state:snapshot.state,lines:Array.from(cache,([seq,p])=>({seq,...p}))};
}
