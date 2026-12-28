// Both timestamps originate at Firestore. Compare full precision, not
// browser clocks or rounded milliseconds. Unknown formats fail closed.
export function current(checked,generation){
 const stamp=t=>typeof t==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(t)?t.slice(0,-1).replace('.','').padEnd(28,'0'):null;
 const start=stamp(checked),change=stamp(generation);
 return start&&(generation==='initial'||(change&&change<=start));
}
// Never forward the full set of recipient boxes or trust a client supplied recipient.
export function channelRecipient(a,packet){
 return a.room===packet.room&&packet.valid===true&&(!a.linked||!!current(a.generation,packet.generation))&&
  a.epoch===packet.row.epoch&&Object.hasOwn(packet.boxes,a.device);
}
export function delivery(a,packet,now){
 const {room,revision,row,boxes}=packet;
 if(a.room!==room)return null;
 if(!channelRecipient(a,packet)||!(a.until>now))return {room,resync:true};
 return {room,revision,row:{...row,box:boxes[a.device]}};
}

// A burst of committed receipts needs one global revocation timestamp.
// Detach the batch BEFORE starting the read. Later commits always wait for
// a newer read, even if the previous request is still in flight.
export function generationQueue(read,ms=45){
 let batch;
 return function afterCommit(token,receipt){
  if(!batch&&!receipt)return read(token);
  if(!batch){
   const entry=batch={};
   entry.promise=new Promise((resolve,reject)=>{
    entry.flush=()=>{
     if(batch!==entry)return;
     batch=undefined;
     clearTimeout(entry.timer);
     Promise.resolve().then(()=>read(token)).then(resolve,reject);
    };
    entry.timer=setTimeout(entry.flush,ms);
   });
  }
  const pending=batch;
  if(!receipt)pending.flush();
  return pending.promise;
 };
}

export function unpackReceiptFrame(frame){
 const batch=frame?.receiptBatch;
 if(!Array.isArray(batch?.changes))return [frame];
 const {room,epoch,revision,changes,resync}=batch;
 const messages=changes.map(({change,ackDevice})=>({room,epoch,revision,change,ackDevice}));
 if(resync)messages.push({room,resync:true});
 return messages;
}
