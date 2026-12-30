import assert from 'node:assert/strict';
import {defaultServiceStatus,maintenanceLabels,pausedOperation} from '../../src/types/serviceOperations.ts';
import {permitted,statusFor} from '../moderator.mjs';

const paths={
 all:['list'],registration:['register'],send:['send',null,'post'],attachment:['file','put'],serverCreate:['guild','create'],
 dmSend:['send',null,'post'],channelSend:['channel','publish'],reaction:['channel','like'],pins:['channel','pin'],
 friendRequests:['invite'],friendAccept:['accept'],invitations:['guild','shareCreate'],joining:['guild','joinShared'],
 channels:['guild','channelEdit'],roles:['guild','grantBatch'],events:['guild','eventAdd'],overview:['guild','overview'],
 reports:['reports'],profile:['profile'],profileNote:['profileNote',null,null,{body:'test'}],profileDetails:['profileDetails'],
 rename:['rename'],nickname:['nickname'],folders:['moveFolder'],inbox:['inbox'],mute:['mute'],readServer:['readServer'],
 dmReaction:['dmAction','heart'],dmPins:['dmAction','pin'],audit:['guild','audit'],fileGet:['file','get'],
 diagnostics:['diagnostic'],typing:['typing']
};
assert.deepEqual(Object.keys(paths).sort(),Object.keys(maintenanceLabels).sort());
for(const [key,[op,cmd,kind,data]] of Object.entries(paths)){
 const initial=defaultServiceStatus();
 const policy={...initial,maintenance:{...initial.maintenance,[key]:true},testers:['target'],maintenanceAudience:'only'};
 const request={op,cmd,event:{kind},data};
 assert.equal(permitted(policy,'target',request),false,key);
 assert.equal(permitted(policy,'other',request),true,key);
 assert.equal(permitted({...policy,maintenanceUntil:Date.now()-1},'target',request),true,key);
 assert.equal(statusFor(policy,'target').maintenance[key],true,key);
 if(!['registration','all'].includes(key)){
  assert.equal(pausedOperation(policy.maintenance,op,cmd,kind,false,data),true,key);
  assert.equal(permitted(policy,'target',{op:'list'}),true);
  assert.equal(permitted(policy,'target',{op:'dmAction',cmd:'seen'}),true);
  assert.equal(permitted(policy,'target',{op:'profileNote',data:{peer:'foo'}}),true);
 }
}
console.log(Object.keys(paths).length,'policy keys, audience, expiration and reader access passed');
