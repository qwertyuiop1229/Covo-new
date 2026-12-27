// Per-epoch MLS enrollment. The coordinator receives public packages only.
// The key store is local to a device, under its existing exclusive lock.
import {newMlsPackage,newMlsGroup,commitMlsChange,nextMlsRoster,acceptMlsWelcome,receiveMlsEvent,readMlsPackage} from '../../src/crypto/mlsGroup.ts';
import {groupId} from './channel-mls.mjs';
import {decode} from '../../src/crypto/deviceKeys.ts';
const bytes=x=>new TextEncoder().encode(JSON.stringify(x));
const alg={name:'ECDSA',hash:'SHA-256'};
const context=(room,kind,epoch)=>kind==='join'?['Covo offline package v1',room]:groupId(room,epoch);
export function reserve(room,device,vault,exchange){
 const work=()=>prepare(room,device,vault,exchange);
 return globalThis.navigator?.locks?navigator.locks.request('covo-next-mls/'+JSON.stringify([room,device.s.device]),work):work();
}
async function prepare(room,device,vault,exchange){
 const key='mls-pool/'+room;
 const pool=(await vault.get(key))??[];
 const now=Math.floor(Date.now()/1000);
 const current=pool.filter(p=>p.expires>now);
 // Keep allocated private material until its actual expiration. Near-expiry
 // entries may still be needed for joining but cannot count as fresh stock.
 while(current.filter(p=>p.expires>now+300).length<2){
  const pack=await newMlsPackage(device.s.uid,device.s.device);
  const value={join:pack.join,expires:now+604800};
  const sig=await device.sign(bytes([context(room,'join'),'join',value]));
  current.push({pack,expires:value.expires,item:{value,sig}});
 }
 if(current.length!==pool.length||current.some((p,index)=>p!==pool[index]))await vault.save(key,current);
 for(const p of current.filter(p=>p.expires>now+300))await exchange('reserve',p.item);
}
export async function enroll(room,view,device,vault,exchange){
 const group=groupId(room,view.epoch),key='channel-mls/'+group;
 if(!view.roster.some(m=>m.device===device.s.device&&m.uid===device.s.uid))throw Error('membership');
 let local=await vault.get(key);
 if(local?.ready)return local.ready;
 const packets=await exchange('join');
 if(!packets.length||packets.length!==view.roster.length)return null;
 const leader=packets[0].leader;
 const members=view.roster.slice().sort((a,b)=>a.device===leader?-1:b.device===leader?1:a.device<b.device?-1:1);
 if(leader!==members[0].device)throw Error('coordinator');
 const i=members.findIndex(m=>m.device===device.s.device);
 const signed=async(kind,value)=>({value,sig:await device.sign(bytes([group,kind,value]))});
 async function verify(kind,item,member){
  const pub=await crypto.subtle.importKey('spki',decode(member.pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  if(!await crypto.subtle.verify(alg,pub,decode(item.sig),bytes([context(room,kind,view.epoch),kind,item.value])))throw Error('signature');
  return item.value;
 }
 const joins=await Promise.all(members.map(async m=>{
  const p=await verify('join',packets.find(x=>x.device===m.device),m);
  if(p.join.uid!==m.uid||p.join.device!==m.device||!Number.isSafeInteger(p.expires)||p.expires<=Date.now()/1000)throw Error('expired package');
  return readMlsPackage(p.join.keyPackage,{uid:m.uid,device:m.device,packageId:p.join.packageId});
 }));
 const poolKey='mls-pool/'+room;
 const pool=await vault.get(poolKey)??[];
 const pack=pool.find(x=>x.pack.join.packageId===joins[i].packageId)?.pack;
 if(!local){
  if(!pack)throw Error('missing package');
  local={pack};
  await vault.save(key,local);
 }
 if(pack)await vault.save(poolKey,pool.filter(x=>x.pack.join.packageId!==joins[i].packageId));
 if(joins[i].packageId!==local.pack.join.packageId)throw Error('package changed');
 const {keyPackage,...founder}=joins[0];
 const g={epoch:0,revision:0,seq:0,roster:[founder],joins:[],removals:[],bans:[],closed:false};
 let state=i===0?await newMlsGroup(group,local.pack):null;
 for(let n=1;n<joins.length;n++){
  g.joins=[joins[n]];
  const roster=nextMlsRoster(g);
  let change;
  if(!i){
   if(!local.changes)local.changes=[];
   let saved=local.changes[n-1];
   if(!saved){
    const id=crypto.randomUUID(),result=await commitMlsChange(group,state,g,id);
    saved={state:result.state,item:await signed(n,{id,wire:result.wire,welcome:result.welcome})};
    local.changes.push(saved);
    await vault.save(key,local);
   }
   state=saved.state;change=saved.item;
  }
  const [item]=await exchange(String(n),change);
  if(!item)return null;
  const value=await verify(n,item,members[0]);
  if(!i&&value.id!==change.value.id)throw Error('conflicting commit');
  const event={...value,kind:'commit',author:founder.uid,authorDevice:founder.device,epoch:n,seq:n,roster};
  if(i===n)state=await acceptMlsWelcome(group,local.pack,event);
  else if(i&&i<n)state=(await receiveMlsEvent(group,state,g.roster,event)).state;
  Object.assign(g,{roster,joins:[],epoch:n,seq:n});
 }
 const ready={state,group:g};
 await vault.save(key,{ready});
 return ready;
}

export function enrollInTab(room,view,device,vault,exchange){
 return navigator.locks.request('covo-next-mls/'+JSON.stringify([room,device.s.device]),()=>enroll(room,view,device,vault,exchange));
}

// Explicit resume only. A loser of the race must refresh the signed roster too.
export async function recoverEnrollment(view,exchange,refresh){
 const next=await exchange('recover');
 const latest=await refresh();
 if(latest.epoch<view.epoch||next&&latest.epoch<next)throw Error('stale roster');
 return latest;
}
