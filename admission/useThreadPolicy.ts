import {useState,useEffect} from 'react';
export function useThreadPolicy(uid:string){
 const read=()=>{
  const current=(window as Window & {covoThreadPolicy?:{uid:string;received:number;service?:Pick<import('../src/types/serviceOperations').ServicePolicy,'maintenance'|'maintenanceUntil'|'serverNow'>}}).covoThreadPolicy;
  return current?.uid===uid?current:undefined;
 };
 const [status,setStatus]=useState(read);
 useEffect(()=>{
  const sync=()=>setStatus(read());
  sync();
  window.addEventListener('covo-thread-policy',sync);
  return ()=>window.removeEventListener('covo-thread-policy',sync);
 },[uid]);
 useEffect(()=>{
  const service=status?.service;
  if(!service?.maintenanceUntil)return;
  let timer:number;
  const expire=()=>{
   const left=service.maintenanceUntil!-(service.serverNow??Date.now())-(performance.now()-status!.received);
   if(left<=0)setStatus(undefined);
   else timer=window.setTimeout(expire,Math.min(left,2147483647));
  };
  expire();return ()=>clearTimeout(timer);
 },[status]);
 return status?.uid===uid?status.service?.maintenance:undefined;
}
