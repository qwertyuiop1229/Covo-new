// Staged server-channel transport. Caller owns the per-device MLS state
// and must persist the returned state before sending a second message.
import {encryptMlsMessage,receiveMlsEvent,validateMlsWire} from '../../src/crypto/mlsGroup.ts';
import {sealPost,openPost} from './channel-crypto.mjs';
const binding=(room,epoch)=>JSON.stringify(['Covo channel MLS v1',room,epoch]);
export const groupId=binding;
function checkRoster(group,view){
 const allowed=new Set(view.roster.map(r=>JSON.stringify([r.uid,r.device])));
 if(allowed.size!==group.roster.length||!group.roster.every(r=>allowed.delete(JSON.stringify([r.uid,r.device]))))
  throw Error('MLS membership changed');
}
export async function stageChannelMessage(room,view,local,keys,sign,text){
 checkRoster(local.group,view);
 const group=groupId(room,view.epoch);
 const id=crypto.randomUUID();
 const inner=await encryptMlsMessage(group,local.state,local.group,id,keys.uid,text);
 const payload=JSON.stringify([id,local.group.epoch,inner.wire]);
 if(payload.length>2000)throw Error('MLS transport limit');
 const post=await sealPost(room,view.epoch,view.roster,keys,sign,payload);
 return {state:inner.state,post};
}
export async function receiveChannelMessage(room,view,local,keys,agreement,row){
 checkRoster(local.group,view);
 if(row.epoch!==view.epoch)throw Error('MLS membership changed');
 const [id,epoch,wire]=JSON.parse(await openPost(room,row,keys,agreement));
 const group=groupId(room,view.epoch);
 if(epoch!==local.group.epoch||!validateMlsWire(group,epoch,'message',wire))throw Error('MLS epoch');
 return receiveMlsEvent(group,local.state,local.group.roster,{kind:'message',author:row.uid,authorDevice:row.device,id,epoch,wire});
}
