import {Bytes,doc,onSnapshot,runTransaction} from 'firebase/firestore';
import {sealProof,verifyProof} from '../crypto/peerProof';
import {legacySignature,peerTrust,checkRoster,matchesTrust,migrateTrust,rosterStamp,type LegacyPin} from '../crypto/peerTrust';
import {notifyForMessage} from '../utils/secureMessageActions';
import {historyTransfer} from './historyTransfer';
import {transferable,mergeTransferred,type HistoryLine} from '../crypto/historyTransfer';
import {expireLocalPosts} from '../utils/secureHistory';
import {historySender,rememberHistory,type HistorySubmit} from '../utils/historyConsent';
import type { User } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { deviceKeysEqual,type DevicePublicKeys } from '../crypto/deviceKeys';
import { createOlmIdentity,refreshOlmKeys,verifyOlmBundle,type OlmBundle } from '../crypto/olmDm';
import { linkedConversation,type Directory,type LinkedRosterUpdateRequired,type openLinkedStore } from '../crypto/linkedDm';
import { securityEndpoint } from './deviceLifecycleClient';
import { fetchWithWorkerDiagnostics } from '../security/diagnostics';
import { withRequestDeadline } from './requestDeadline';
import { deliverLinkedPost,subscribeLinked } from './linkedDmTransport';
import { OlmDmAccessError } from './firestoreOlmDm';

export async function connectLinkedDm(user:User,db:Firestore,current:()=>boolean,signal:AbortSignal,
    device:DevicePublicKeys,signer:CryptoKey,store:Awaited<ReturnType<typeof openLinkedStore>>,
    peer:string,notify:(id:string)=>void,submit:HistorySubmit,agreementKey?:CryptoKey,minimum?:LinkedRosterUpdateRequired) {
  const directoryRequest={op:'directory',peer};
  const active=()=>!signal.aborted && current() && user.uid===device.uid;
  function check(){if(!active()) throw new Error('Linked session ended');}
  async function call<T>(body:object){
    check();
    return withRequestDeadline(signal,async deadline=>{
      const bearer=await user.getIdToken();
      check();
      deadline.throwIfAborted();
      const result=await fetchWithWorkerDiagnostics(securityEndpoint('linked-dm'),{
        method:'POST',body:JSON.stringify(body),signal:deadline,cache:'no-store',credentials:'omit',redirect:'error',
        headers:{Authorization:'Bearer '+bearer,'Content-Type':'application/json'}
      });
      check();
      if(!result.ok) {
        if(minimum && body===directoryRequest && (result.status===401 || result.status===403)) {
          throw new OlmDmAccessError(result.status);
        }
        throw new Error('Device directory unavailable');
      }
      return result.json() as Promise<T>;
    });
  }
  check();
  const local=await store.update(async previous=>{
    check();
    if(previous && !deviceKeysEqual(previous.bundle.device,device)) throw new Error('Wrong device store');
    const state=previous??{...await createOlmIdentity(device,signer),sessions:{},conversations:{}};
    return {state,result:{bundle:state.bundle,published:!!previous?.published,previousSignature:previous?.previousSignature}};
  });
  async function publish(){
    const reply=await call<{published:boolean}>({op:'publish',bundle:local.bundle,previousSignature:local.previousSignature});
    if(!reply.published) throw new Error('Publication incomplete');
    await store.update(async state=>{
      check();
      if(state?.bundle.signature!==local.bundle.signature) throw new Error('Identity changed');
      return {state:{...state,published:true,previousSignature:undefined},result:undefined};
    });
  }
  if(!local.published) await publish();
  const dir=await call<{refill?:boolean;waiting?:string;own:Directory;peer:Directory}>(directoryRequest);
  if(dir.waiting) throw new Error(dir.waiting==='own'?'Awaiting sibling':'Awaiting peer');
  if(dir.peer.uid!==peer || dir.own.uid!==device.uid) throw new Error('Unexpected DM participants');
  if(minimum && (dir.own.revision<minimum.ownRevision || dir.peer.revision<minimum.peerRevision)) {
    throw new Error('Device directory did not catch up');
  }
  if(dir.refill){
    const next=await store.update(async state=>{
      check();
      if(!state || state.bundle.signature!==local.bundle.signature) throw new Error('Key update in progress');
      const refreshed=await refreshOlmKeys(state.bundle,state.account,signer);
      return {state:{...state,...refreshed,previousSignature:state.bundle.signature,published:false},result:refreshed.bundle};
    });
    local.previousSignature=local.bundle.signature;
    local.bundle=next;
    await publish();
    dir.own.bundles=dir.own.bundles.map(b=>b.device.deviceId===device.deviceId?next:b);
  }
  const thread=[user.uid,peer].sort().join('__');
  const candidate=dir.peer.bundles[0].device.accountSigningPublicKey;
  // The signed directory is a candidate only. A new account fingerprint needs explicit confirmation.
  const room=await linkedConversation(thread,store,local.bundle,dir.own,dir.peer,
    {own:device.accountSigningPublicKey,peer:candidate},active);
  const reserve=async(targets:OlmBundle[])=>{
    const reply=await call<{keys:Record<string,string>;replacements?:OlmBundle[]}>({
      op:'reserve',peer,peerRevision:dir.peer.revision,targets:targets.map(b=>b.device.deviceId),
      revisions:Object.fromEntries(targets.map(b=>[b.device.deviceId,b.signature]))
    });
    for(const replacement of reply.replacements??[]){
      const original=targets.find(b=>b.device.deviceId===replacement.device.deviceId);
      if(!original || !deviceKeysEqual(original.device,replacement.device) || original.identity!==replacement.identity)
        throw new Error('Unrecognized device');
      await verifyOlmBundle(replacement,original.device.uid);
      original.prekeys=replacement.prekeys;
      original.signature=replacement.signature;
    }
    return reply.keys;
  };
  let sending=false;
  async function deliver(send?:{text:string;id:string}){
    requireConfirmation();
    if(sending) throw new Error('Delivery in progress');
    sending=true;
    try {
      const post=send ? await room.prepare(send.text,send.id,reserve) : await room.pending();
      if(!post) return;
      await deliverLinkedPost(db,thread,post,active,!send);
      await room.confirm(post.id);
      const text=send?.text??(await room.snapshot()).lines.find(l=>l.id===post.id)?.text;
      if(active() && text && notifyForMessage(text)) notify(post.id);
      return post.id;
    } finally { sending=false; }
  }
  const submitExpired=historySender(submit,async ids=>{
    if(active()) await room.edit(r=>({...r,historyCandidates:r.historyCandidates?.filter(([id])=>!ids.includes(id))}));
  });
  const lines=async()=> (await room.snapshot()).lines;
  const snapshot=await room.snapshot();
  const peerDevice=dir.peer.bundles[0].device;
  const stamp=rosterStamp(dir.peer.revision,dir.peer.bundles);
  let confirmed=false;
  let changed=false;
  let expected=snapshot.pin;
  const manual={...peerTrust(device,peerDevice,'manual'),roster:stamp};
  function requireConfirmation(){check();if(!confirmed) throw new Error('Verify account fingerprint first');}
  async function deliverNext(permitted:()=>boolean){
    if(!permitted()) return;
    const pending=await room.pending();
    if(pending) await deliver();
    else {
      const {waiting}=await room.snapshot();
      if(!waiting || !permitted()) return;
      await deliver(waiting);
    }
    return lines();
  }
  async function importLocal(read:()=>Promise<{lines:Awaited<ReturnType<typeof lines>>;pin?:LegacyPin}>,
      readVerified:()=>Promise<OlmBundle|null>){
    const needPin=!snapshot.pin && !snapshot.trust && !snapshot.trustChecked;
    const legacy=!snapshot.imported || needPin ? await read() : undefined;
    const migrated=legacy && needPin
      ? await migrateTrust(legacy.pin,device,peerDevice,readVerified) : undefined;
    check();
    const currentTrust=snapshot.trust;
    checkRoster(currentTrust,stamp);
    if(snapshot.imported && !snapshot.review && snapshot.pin===candidate && currentTrust &&
      matchesTrust(currentTrust,device,peerDevice) && currentTrust.roster?.revision===stamp.revision){
      confirmed=true;
      room.enforceTrust();
      return;
    }
    await room.edit(r=>{
      checkRoster(r.trust,stamp);
      if(r.pin!==snapshot.pin && r.pin!==candidate) throw new Error('Fingerprint changed');
      let next=r;
      if(!r.imported && legacy){
        const known=new Set([...r.lines,...(r.waiting??[])].map(l=>l.id));
        const archive=legacy.lines.filter(l=>!known.has(l.id)).map(l=>({...l,confirmedAt:l.confirmedAt??0}));
        next={...r,imported:true,lines:[...archive,...r.lines]};
      }
      if(!r.pin && !r.trust && !r.trustChecked && legacy){
        next={...next,trustChecked:true};
        if(migrated && matchesTrust(migrated,device,peerDevice)) next={...next,pin:candidate,trust:migrated};
        else if(migrated || (legacy.pin && legacySignature(legacy.pin.peerSignature))) next={...next,review:true};
      }
      expected=next.pin;
      confirmed=!next.review && next.pin===candidate && (!next.trust || matchesTrust(next.trust,device,peerDevice));
      changed=!confirmed && !!(next.review || next.pin || next.trust);
      if(!confirmed) return next;
      const trust=next.trust??peerTrust(device,peerDevice,'legacy-pin');
      return {...next,trust:{...trust,roster:stamp}};
    });
    if(confirmed) room.enforceTrust();
  }
  const sibling=dir.own.bundles.find(b=>b.device.deviceId!==device.deviceId)?.device;
  const transfer=sibling && agreementKey ? async(send:boolean)=>{
    requireConfirmation();
    const snap=await room.snapshot();
    const stamp=JSON.stringify([candidate,snap.cursor?.seconds,snap.cursor?.nanoseconds,snap.cursor?.id]);
    type Row=Parameters<Parameters<typeof room.edit>[0]>[0];
    function validate(r:Row){
      requireConfirmation();
      if(r.pin!==candidate || r.pending || r.waiting?.length ||
        stamp!==JSON.stringify([candidate,r.cursor?.seconds,r.cursor?.nanoseconds,r.cursor?.id]))throw Error('history-changed');
    }
    return historyTransfer(db,{local:device,remote:sibling,key:agreementKey,revision:dir.own.revision},
      {kind:'dm',thread,peer},stamp,active,async()=>{
        if(snap.lines.some(l=>l.delivery==='pending'||l.delivery==='queued'))throw Error('history-changed');
        return transferable(snap.lines.map(l=>({...l,author:l.sender})));
      },async incoming=>{
        if(incoming.some(l=>l.author!==device.uid && l.author!==peer))throw Error('Invalid author');
        let count=0;
        await room.edit(r=>{
          validate(r);
          const local=r.lines.map(l=>({...l,author:l.sender}));
          const merged=mergeTransferred(local,incoming,r.hidden,r.historyCandidates?.map(([id])=>id));
          if(merged===local)return r;
          count=merged.length;
          return {...r,lines:merged.map(({author,...line})=>({...line,sender:author})) as typeof r.lines};
        });
        return count;
      })(send);
  }:undefined;
  async function backupHistory(input?: { head:string|null; lines: HistoryLine[]; current: () => boolean }) {
    requireConfirmation();
    const current = await room.snapshot();
    const queued = current.lines.some(line => line.delivery === 'pending' || line.delivery === 'queued');
    if (queued) throw Error('history-changed');
    if (!input) {
      // Imported legacy text may predate the final legacy inbox snapshot.
      const native = new Set(current.lines.filter(line=>line.backupSource==='linked').map(line=>line.id));
      const lines = transferable(current.lines.map(line=>({...line,author:line.sender})))
        .filter(line=>native.has(line.id));
      return {head:current.cursor?.id??null,lines,added:0};
    }
    let added = 0;
    await room.edit(latest => {
      requireConfirmation();
      if (!input.current()) throw Error('history-changed');
      if (latest.pending || latest.waiting?.length || input.head !== (latest.cursor?.id ?? null)) throw Error('history-changed');
      const local = latest.lines.map(line => ({...line, author: line.sender}));
      const merged = mergeTransferred(local,input.lines,latest.hidden,latest.historyCandidates?.map(([id])=>id));
      const existing = new Map(latest.lines.map(line => [line.id,line]));
      added = merged.filter(line => !existing.has(line.id)).length;
      if (!added) return latest;
      return {...latest,lines:merged.map(({author,id,text,confirmedAt})=>existing.get(id) ?? ({sender:author,id,text,confirmedAt}))};
    });
    return {head:input.head, lines:[], added};
  }
  const pair=sibling && agreementKey ? {local:device,remote:sibling,key:agreementKey,revision:dir.own.revision}:undefined;
  const proofRef=doc(db,'deviceLifecycle',device.uid,'peerProofs',thread);
  const scope=JSON.stringify([location.origin,db.app.options.projectId,peer,candidate,stamp.revision,stamp.devices]);
  const shareId=JSON.stringify([pair?.revision,sibling?.deviceId,scope]);
  let publishing=false;
  async function publishProof(){
    if(!pair || !confirmed || publishing || snapshot.shared===shareId) return;
    publishing=true;
    try{
      const r=await room.snapshot();
      if(r.shared===shareId || r.trust?.source==='sibling') return;
      const wire=Bytes.fromUint8Array(await sealProof(pair,scope,signer));
      await runTransaction(db,async tx=>{
        requireConfirmation();
        tx.set(proofRef,{sender:device.deviceId,receiver:pair.remote.deviceId,revision:pair.revision,wire});
      },{maxAttempts:1});
      await room.edit(row=>({...row,shared:shareId}));
    }catch{
      // Local confirmation stands. Never queue an offline proof. Retry on next open.
    }finally{publishing=false;}
  }
  function watchProof(accepted:()=>void,unavailable:()=>void){
    if(!pair || confirmed || changed) return;
    let live=true;
    const stop=onSnapshot(proofRef,{includeMetadataChanges:true},snap=>{
      if(!live || confirmed || !active() || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
      const value=snap.data();
      if(!value || value.sender!==pair.remote.deviceId || value.receiver!==device.deviceId ||
        value.revision!==pair.revision || !(value.wire instanceof Bytes)) return;
      void (async()=>{
        if(!await verifyProof(pair,scope,value.wire.toUint8Array())) return;
        if(!live || confirmed || !active()) return;
        await room.edit(r=>{
          if(!live || r.review || r.pin || r.trust || r.pending || r.waiting?.length) throw Error('Local review required');
          return {...r,pin:candidate,trust:{...manual,source:'sibling'}};
        });
        if(!live || !active()) return;
        confirmed=true;
        room.enforceTrust();
        accepted();
      })().catch(()=>{if(live && active() && !confirmed) unavailable();});
    },()=>{if(live && active() && !confirmed) unavailable();});
    return ()=>{live=false;stop();};
  }
  return {thread,lines,importLocal,transfer,watchProof,publishProof,get confirmed(){return confirmed;},get changed(){return changed;},peer:dir.peer.bundles[0],
    async confirm(replacePeerKey=false,source:'manual'|'qr'|'release'='manual'){
      if(source!=='manual' && (changed || replacePeerKey || expected)) throw Error('Existing confirmation');
      if(changed && !replacePeerKey) throw new Error('Peer key change requires explicit confirmation');
      await room.edit(r=>{
        checkRoster(r.trust,stamp);
        if(r.pin!==expected && r.pin!==candidate) throw new Error('Fingerprint changed');
        if(r.pin===candidate && !r.review && r.trust && matchesTrust(r.trust,device,peerDevice)) return r;
        if((r.pin || r.review || r.trust) && !replacePeerKey) throw new Error('Confirmation changed in another tab');
        if(r.pin || r.review || r.trust) return {...r,pin:candidate,trust:manual,review:false,pending:undefined,waiting:[],
          lines:[...r.lines,...(r.waiting??[])].map(line=>line.delivery==='queued'||line.id===r.pending?.id?{...line,delivery:'stopped'}:line)};
        return {...r,pin:candidate,trust:{...manual,source}};
      });
      confirmed=true;
      room.enforceTrust();
    },
    async hide(id:string){await room.edit(r=>({...r,hidden:[...(r.hidden??[]),id]}));},
    backupHistory,
    enqueue:(text:string,id:string)=>{requireConfirmation();return room.enqueue(text,id);},deliverNext,
    enqueueMany:(posts:{text:string;id:string}[])=>{requireConfirmation();return room.enqueueMany(posts);},
    subscribe(update:(data:Awaited<ReturnType<typeof lines>>,ready:boolean)=>void,failed:(error:unknown)=>void){
      requireConfirmation();
      let stop:(()=>void)|undefined,live=true;
      void room.snapshot().then(start=>{
        if(!active()||!live) return;
        update(start.lines,false);
        stop=subscribeLinked(db,thread,start.cursor,async(post,cursor)=>{
          if(!active()||!live) throw new Error('Closed inbox');
          if(post.device!==device.deviceId) await room.receive(post,true);
          await room.edit(r=>{
            const prev=r.cursor;
            const latest=prev && (prev.seconds>cursor.seconds || prev.seconds===cursor.seconds &&
              (prev.nanoseconds>cursor.nanoseconds || prev.nanoseconds===cursor.nanoseconds && prev.id>=cursor.id)) ? prev:cursor;
            const ordered=r.lines.filter(l=>l.id!==post.id);
            const line=r.lines.find(l=>l.id===post.id);
            if(!line && post.device!==device.deviceId && !Object.hasOwn(post.copies,device.deviceId)) return {...r,cursor:latest};
            if(!line) throw new Error('Missing local delivery');
            const saved={...line,confirmedAt:cursor.seconds*1000+Math.floor(cursor.nanoseconds/1000000),backupSource:'linked' as const};
            const pos=ordered.findIndex(l=>l.confirmedAt===undefined || l.confirmedAt>saved.confirmedAt);
            ordered.splice(pos<0?ordered.length:pos,0,saved);
            return {...r,lines:ordered,cursor:latest};
          });
        },async ready=>{
          if(ready && active() && live){
            await room.compact(r=>{
              if(r.pending || r.waiting?.length) return r;
              const lines=expireLocalPosts(r.lines,l=>l.sender,r.hidden);
              if(lines===r.lines) return r;
              const next={...r,lines};
              rememberHistory(next,r.lines,lines,l=>l.sender,r.hidden);
              return next;
            });
          }
          const data=await room.snapshot();
          if(active() && live){
            update(data.lines,ready);
            if(ready) submitExpired(data);
          }
        },failed);
      }).catch(reason=>{if(live && active()) failed(reason);});
      return ()=>{live=false;stop?.();};
    },
    send:(text:string,id:string=crypto.randomUUID())=>deliver({text,id}),retry:()=>deliver(),receive:room.receive,pending:room.pending};
}
