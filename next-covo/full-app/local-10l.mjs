import {covoReducer,INITIAL_STATE} from '../../src/state/covoReducer.ts';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const bridge=readFileSync('bridge.tsx','utf8').split('const local=new Set(')[1].split(');')[0];
let s={...INITIAL_STATE,muted:false,deafened:false,cameraOn:false,screenShareOn:false,connectedVoiceChannelId:'test',showMemberList:true};
for(const [op,key,v] of [
 ['TOGGLE_MEMBER_LIST','showMemberList',false],
 ['TOGGLE_MUTE','muted',true],['TOGGLE_DEAFEN','deafened',true],
 ['TOGGLE_MUTE','deafened',false],['SET_VOICE_VIEW_OPEN','voiceChannelViewOpen',true],
 ['TOGGLE_CAMERA','cameraOn',true],['TOGGLE_SCREENSHARE','screenShareOn',true],
 ['DISCONNECT_VOICE','connectedVoiceChannelId',null]
]){
 assert.ok(bridge.includes("'"+op+"'"));
 s=covoReducer(s,{type:op,open:true});
 assert.equal(s[key],v);
}
assert.ok(!s.muted&&!s.cameraOn&&!s.screenShareOn&&!s.voiceChannelViewOpen);
console.log('local seven reducer transitions passed');
