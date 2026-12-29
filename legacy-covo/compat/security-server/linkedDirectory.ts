import { isDeviceId, deviceKeysEqual } from '../../../src/crypto/deviceKeys';
import type {DeviceLifecycle} from '../../../src/crypto/deviceLifecycle';
import {prekeysOf,verifyOlmBundle,type OlmBundle} from '../../../src/crypto/olmDm';
import type { SecurityStore } from './store';
import {requireServiceAccess} from './serviceOperations';

export class LinkedDenied extends Error {}
function check(condition:unknown):asserts condition { if(!condition) throw new LinkedDenied(); }
function roster(value:unknown) {
  const state=value as DeviceLifecycle;
  check(state?.deliveryDevices && [1,2].includes(state.deliveryDevices.length) && state.deliveryDevices.every(id=>state.devices[id]?.revoked===false));
  return state;
}
const directoryPath=(uid:string,id:string)=>'deviceLifecycle/'+uid+'/linkedKeys/'+id;

// The verified custom token identifies the requesting device. Only the Worker writes key slots.
export async function linkedDirectory(store:SecurityStore,uid:string,id:unknown,revision:unknown,input:unknown) {
  check(isDeviceId(id) && Number.isSafeInteger(revision) && input && typeof input==='object');
  const body=input as Record<string,unknown>;
  return store.transaction(async tx=>{
    const own=roster(await tx.read('deviceLifecycle/'+uid));
    check(own.revision===revision && own.deliveryDevices!.includes(id));
    if(body.op==='publish') {
      const device=own.devices[id].keys;
      const bundle=body.bundle as OlmBundle;
      check(bundle?.device && deviceKeysEqual(bundle.device,device) && typeof bundle.prekeys==='string'
        && bundle.prekeys.length<2048 && typeof bundle.signature==='string' && bundle.signature.length<=100);
      const safe={version:bundle.version,identity:bundle.identity,device,signature:bundle.signature,prekeys:bundle.prekeys};
      try { await verifyOlmBundle(safe,uid); } catch {throw new LinkedDenied();}
      const path=directoryPath(uid,id);
      const existing=await tx.read(path);
      if(existing && existing.bundle.signature!==safe.signature){
        check(body.previousSignature===existing.bundle.signature && existing.bundle.identity===safe.identity
          && existing.claims.length>=24 && prekeysOf(safe).every(k=>!prekeysOf(existing.bundle).includes(k)));
        tx.set(path,{bundle:safe,claims:[]});
      }else if(existing) check(existing.bundle.signature===safe.signature);
      else tx.create(path,{bundle:safe,claims:[]});
      return {published:true};
    }
    const peer=body.peer;
    check((body.op==='directory'||body.op==='reserve') && typeof peer==='string' && peer!==uid && /^[a-zA-Z0-9_-]{1,128}$/.test(peer));
    const thread=[uid,peer].sort().join('__');
    const [dm,blocked,reverse,settings]=await Promise.all([tx.read('dmThreads/'+thread),
      tx.read('users_private/'+uid+'/blocked/'+peer),tx.read('users_private/'+peer+'/blocked/'+uid),tx.read('registrationSettings/current')]);
    check(!blocked && !reverse && dm?.participantIds?.length===2 && dm.participantIds.includes(uid) && dm.participantIds.includes(peer));
    requireServiceAccess(settings,peer,'dm');
    const peerState=await tx.read('deviceLifecycle/'+peer);
    if(body.op==='directory' && !peerState?.deliveryDevices) return {waiting:'peer'};
    const other=roster(peerState);
    const devices=[own,other].flatMap(state=>state.deliveryDevices!.map(key=>state.devices[key].keys));
    check(new Set(devices.map(d=>d.deviceId)).size===devices.length);
    if(body.op==='directory') {
      let refill=false;
      const bundles=await Promise.all(devices.map(async device=>{
        const entry=await tx.read(directoryPath(device.uid,device.deviceId));
        if(!entry) return undefined;
        check(deviceKeysEqual(entry.bundle.device,device));
        if(device.deviceId===id && entry.claims.length>=24) refill=true;
        return entry.bundle as OlmBundle;
      }));
      const missing=bundles.findIndex(b=>!b);
      if(missing>=0) return {waiting:devices[missing].uid===uid?'own':'peer'};
      check(bundles.every(b=>b!==undefined));
      return {refill,own:{uid,revision:own.revision,bundles:bundles.slice(0,own.deliveryDevices!.length)},
        peer:{uid:peer,revision:other.revision,bundles:bundles.slice(own.deliveryDevices!.length)}};
    }
    check(body.peerRevision===other.revision && Array.isArray(body.targets) && body.targets.length>0 &&
      body.targets.length<=3 && new Set(body.targets).size===body.targets.length);
    const requests=await Promise.all(body.targets.map(async key=>{
      const device=devices.find(d=>d.deviceId===key);
      check(device && key!==id);
      const path=directoryPath(device.uid,device.deviceId);
      const doc=await tx.read(path);
      check(doc && deviceKeysEqual(doc.bundle.device,device));
      const claims=doc.claims as string[];
      const owner=JSON.stringify([uid,id,thread]);
      const prior=claims.indexOf(owner);
      const index=prior<0 ? claims.length : prior;
      const slot=prekeysOf(doc.bundle)[index];
      check(slot);
      return {path,doc,key,slot,owner,prior};
    }));
    for(const r of requests) if(r.prior<0) tx.set(r.path,{bundle:r.doc.bundle,claims:[...r.doc.claims,r.owner]});
    const revisions=body.revisions as Record<string,string>|undefined;
    const replacements=requests.filter(r=>revisions && revisions[r.key]!==r.doc.bundle.signature);
    return {keys:Object.fromEntries(requests.map(r=>[r.key,r.slot])),
      replacements:replacements.map(r=>r.doc.bundle)};
  });
}
