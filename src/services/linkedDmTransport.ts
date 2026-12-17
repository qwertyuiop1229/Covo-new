import {collection,query,limit,orderBy,documentId,startAfter,Timestamp,onSnapshot,doc,getDocFromServer,serverTimestamp,setDoc,type Firestore} from 'firebase/firestore';
import type {LinkedPost,LinkedCursor} from '../crypto/linkedDm';

function samePost(a:LinkedPost,b:LinkedPost){
  return a.id===b.id && a.device===b.device && a.sender===b.sender && a.recipient===b.recipient
    && a.senderRevision===b.senderRevision && a.recipientRevision===b.recipientRevision
    && Object.keys(b.copies).length===Object.keys(a.copies).length && Object.entries(a.copies).every(([device,part])=>{
      const saved=b.copies[device];
      return saved?.ciphertext===part.ciphertext && saved.sessionId===part.sessionId && saved.messageType===part.messageType;
    });
}

// Firestore allows create only. A missing acknowledgement is resolved against the exact ciphertext.
export async function deliverLinkedPost(db:Firestore,thread:string,post:LinkedPost,
    active:()=>boolean,retrying=false) {
  const ref=doc(db,'dmThreads',thread,'linkedMessages',post.id);
  const check=()=>{if(!active()) throw new Error('Inactive delivery');};
  async function committed(){
    check();
    const snapshot=await getDocFromServer(ref);
    check();
    if(snapshot.metadata.hasPendingWrites) throw new Error('Unconfirmed delivery');
    if(!snapshot.exists()) return false;
    if(!samePost(post,snapshot.data() as LinkedPost)) throw new Error('Conflicting delivery');
    return true;
  }
  check();
  if(retrying && await committed()) return;
  try {await setDoc(ref,{...post,createdAt:serverTimestamp()});}
  catch(error){if(!await committed()) throw error;}
  check();
}

export function subscribeLinked(db:Firestore,thread:string,initial:LinkedCursor|undefined,
    consume:(post:LinkedPost,cursor:LinkedCursor)=>Promise<void>,render:(complete:boolean)=>Promise<void>,
    fail:(reason:unknown)=>void){
  let stopped=false, generation=0;
  let off:()=>void=()=>{};
  let cursor=initial;
  let serial=Promise.resolve();
  const stop=()=>{stopped=true;off();};
  function failed(reason:unknown){if(!stopped){stop();fail(reason);}}
  function open(){
    const ticket=++generation;
    // A local write acknowledgement can be visible before an earlier remote commit.
    // Deduplicate by document within this bounded page, not the newest timestamp.
    const consumed=new Set<string>();
    const ref=collection(db,'dmThreads',thread,'linkedMessages');
    const after=cursor?[startAfter(new Timestamp(cursor.seconds,cursor.nanoseconds),cursor.id)]:[];
    off=onSnapshot(query(ref,orderBy('createdAt'),orderBy(documentId()),...after,limit(40)),
      {includeMetadataChanges:true},snapshot=>{
        if(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        serial=serial.then(async()=>{
          if(stopped || ticket!==generation) return;
          for(const row of snapshot.docs){
            if(stopped) return;
            const data=row.data();
            const stamp=data.createdAt as Timestamp;
            if(data.id!==row.id || !stamp || !Number.isInteger(stamp.seconds)) throw new Error('Invalid delivery');
            const {seconds,nanoseconds}=stamp;
            if(consumed.has(row.id)) continue;
            const next={seconds,nanoseconds,id:row.id};
            await consume(data as LinkedPost,next);
            consumed.add(row.id);
            if(!cursor || seconds>cursor.seconds || (seconds===cursor.seconds &&
              (nanoseconds>cursor.nanoseconds || nanoseconds===cursor.nanoseconds && row.id>cursor.id))) cursor=next;
          }
          if(stopped) return;
          await render(snapshot.size<40);
          if(!stopped && snapshot.size===40){off();open();}
        }).catch(failed);
      },failed);
  }
  open();
  return stop;
}
