import {reserve,enrollInTab} from './channel-enrollment.mjs';
import {groupId} from './channel-mls.mjs';

// Background preparation never sends a chat message or replaces a device.
export async function prepareChannel(s,keys,sign,call,current,retry){
 const {room,epoch,roster,local}=s;
 if(!local||!current()||!roster?.length||s.running||(s.ready===epoch&&s.nextPool>Date.now()))return;
 s.running=true;
 const device={s:{uid:keys.uid,device:keys.deviceId},sign};
 const send=async(kind,item,pool)=>{
  if(!current()||epoch!==s.epoch)throw Error('changed');
  const response=await call('channel',{cmd:'keys',kind,item,room,epoch,...(pool?{pool}:{}),
   ...(kind==='join'&&s.role!=='reader'?{recoverPending:true}:{})});
  if(response.error)throw Error(response.error);
  return response;
 };
 let commits,recovery,initialPool;
 const exchange=async(kind,item)=>{
  if(!item&&commits?.[kind])return [commits[kind]];
  const pool=kind==='join'?initialPool:undefined;
  let r=await send(kind,item,pool?.pending);
  if(pool){
   if(!r.poolAccepted){
    await upload(pool);
    r=await send(kind,item);
   }else await local.save(pool.marker,pool.ids);
   initialPool=undefined;
  }
  if(r.steps)commits=r.steps;
  if(kind==='join')recovery=r.recovery;
  return r.value;
 };
 async function upload({pending,marker,ids}){
  await send('pool',pending);
  await local.save(marker,ids);
 }
 const replenish=async(bundle=false)=>{
  const pending=[];
  await reserve(room,device,local,async(_,item)=>pending.push(item));
  const ids=pending.map(p=>p.value.join.packageId);
  const marker='mls-upload/'+room;
  if(JSON.stringify(await local.get(marker))!==JSON.stringify(ids)){
   if(bundle)initialPool={pending,marker,ids};
   else await upload({pending,marker,ids});
  }
  s.nextPool=Math.min(...pending.map(p=>p.value.expires-300))*1000;
 };
 try{
  const already=await local.get('channel-mls/'+groupId(room,epoch));
  if(!already?.ready)await replenish(s.poolJoin);
  if(!current()||s.epoch!==epoch)return;
  // Ready state for this authorized epoch needs maintenance only.
  const ready=already?.ready??await enrollInTab(room,{epoch,roster},device,local,exchange);
  if(!current()||s.epoch!==epoch)return;
  await replenish();
  if(ready){clearTimeout(s.recheck);s.ready=epoch;return}
  if(!current()||s.epoch!==epoch||s.role==='reader')return;
  const r=recovery??await send('recover');
  if(r.value)retry(true);
  else if(r.delay>0){clearTimeout(s.recheck);s.recheck=setTimeout(()=>retry(false),r.delay)}
 }finally{
  s.running=false;
  if(current()&&s.epoch!==epoch)retry(false);
 }
}
