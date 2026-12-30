import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {defaultServiceStatus,maintenanceLabels,pausedOperation} from '../../src/types/serviceOperations.ts';
import {permitted,statusFor} from '../moderator.mjs';

const paths={
 dmSeen:['dmAction','seen'],channelSeen:['channel','seen'],dmRemove:['send',null,'remove'],channelRemove:['channel','remove'],
 pinList:['channel','pins'],activity:['channel','activity'],art:['channel','art',null,null,'edit'],artRead:['channel','art',null,null,'get'],
 memberAdmin:['guild','timeout'],destroy:['guild','destroy'],leave:['guild','leave'],invitePreview:['guild','sharePreview'],
 inviteDecline:['guild','decline'],friendRemove:['relation',null,null,{action:'remove'}],decline:['decline'],visibility:['visibility'],
 pushSave:['push',null,null,{op:'save'}],pushUpdate:['push',null,null,{op:'update'}],pushTest:['push',null,null,{op:'test'}],backup:['keyBackup'],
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
for(const [key,[op,cmd,kind,data,action]] of Object.entries(paths)){
 const initial=defaultServiceStatus();
 const policy={...initial,maintenance:{...initial.maintenance,[key]:true},testers:['target'],maintenanceAudience:'only'};
 const request={op,cmd,event:{kind},data,action};
 if(['attachment','fileGet','all'].includes(key)){
  assert.equal(permitted(policy,'target',{op:'linkCard'}),false);
  assert.equal(permitted(policy,'other',{op:'linkCard'}),true);
 }
 assert.equal(permitted(policy,'target',request),false,key);
 assert.equal(permitted(policy,'other',request),true,key);
 assert.equal(permitted({...policy,maintenanceUntil:Date.now()-1},'target',request),true,key);
 assert.equal(statusFor(policy,'target').maintenance[key],true,key);
 if(!['registration','all'].includes(key)){
  assert.equal(pausedOperation(policy.maintenance,op,cmd,kind,false,data,action),true,key);
  assert.equal(permitted(policy,'target',{op:'list'}),true);
  assert.equal(permitted(policy,'target',{op:'dmAction',cmd:'seen'}),key!=='dmSeen');
  assert.equal(permitted(policy,'target',{op:'push',data:{op:'remove'}}),true);
  assert.equal(permitted(policy,'target',{op:'relation',data:{action:'block'}}),true);
  assert.equal(permitted(policy,'target',{op:'profileNote',data:{peer:'foo'}}),true);
 }
}
console.log(Object.keys(paths).length,'policy keys, audience, expiration and reader access passed');

const operations=readFileSync(new URL('../../src/components/PlatformOperations.tsx',import.meta.url),'utf8');
const grouped=operations.split('const groups = {')[1].split('} as const')[0];
const toggles=[...grouped.matchAll(/'([a-zA-Z]+)'/g)].map(m=>m[1]);
assert.deepEqual(toggles.sort(),Object.keys(maintenanceLabels).sort());

// Inspect the actual handoff to channel handlers without fetching chat data.
const built=await build({entryPoints:[fileURLToPath(new URL('../direct-core.mjs',import.meta.url))],write:false,bundle:true,format:'esm',
 plugins:[{name:'handlers',setup(b){
  b.onResolve({filter:/^\./},args=>({path:args.path,namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:
   'export const channel=(_store,_notify,_session,p)=>p,guild=()=>({}),social=null,expireDirect=null,registerChannelKey=null,readMlsPackage=null,validateMlsWelcome=null,validateMlsWire=null;'}));
 }}]});
const {dispatch}=await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'));
for(const channelSeen of [true,false]){
 const store={run:async()=>[{serviceConfig:'{}'}],checkPolicy:()=>({maintenance:{channelSeen}})};
 const session={uid:'self',device:'dev',parent:'dev'};
 for(const cmd of ['history','publish','like','activity']){
  const result=await dispatch(store,()=>{},session,{op:'channel',cmd,room:'room',seen:12});
  assert.equal(result.cmd,cmd);
  assert.equal(result.seen,channelSeen?undefined:12);
 }
 const result=await dispatch(store,()=>{},session,{op:'guild',cmd:'show',room:'room',history:{room:'room',seen:12}});
 assert.equal(result.history.cmd,'history');
 assert.equal(result.history.seen,channelSeen?undefined:12);
}
console.log('All switches present once. Embedded receipts respect maintenance while history remains available.');
