import {Bytes,doc,runTransaction,serverTimestamp,type Firestore} from 'firebase/firestore';
import {openHistory,sealHistory,type HistoryLine,type TransferPeer} from '../crypto/historyTransfer';

export type TransferAction=(send:boolean)=>Promise<number>;
type Address={kind:'dm';thread:string;peer:string}|{kind:'group';server:string;channel:string;seq:number;version:number};
export function historyTransfer(db:Firestore,pair:TransferPeer,address:Address,scope:string,
  current:()=>boolean,exportLines:()=>Promise<HistoryLine[]>,merge:(rows:HistoryLine[])=>Promise<number>):TransferAction {
  const {local,remote,revision}=pair;
  const path=doc(db,'deviceLifecycle',local.uid,'historyTransfer','current');
  const context=JSON.stringify([address,scope]);
  function check(){if(!current()) throw Error('history-changed');}
  return async send=>{
    check();
    if(send){
      const rows=await exportLines();
      if(!rows.length) throw Error('history-empty');
      const wire=Bytes.fromUint8Array(await sealHistory(pair,context,rows));
      check();
      // A queued offline write could otherwise become a fresh transfer much later.
      await runTransaction(db,async txn=>{
        check();
        txn.set(path,{address,revision,sender:local.deviceId,receiver:remote.deviceId,wire,sent:serverTimestamp()});
      },{maxAttempts:1});
      return rows.length;
    }
    const rows=await runTransaction(db,async txn=>{
      const record=(await txn.get(path)).data();
      check();
      if(!record || record.receiver!==local.deviceId || record.sender!==remote.deviceId ||
        record.revision!==revision || !Object.entries(address).every(([k,v])=>record.address[k]===v)) throw Error('history-missing');
      const lines=await openHistory(pair,context,record.wire.toUint8Array());
      check();
      txn.delete(path);
      return lines;
    });
    check();
    return merge(rows);
  };
}
