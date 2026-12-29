import assert from 'node:assert/strict';
import {
  canAddMlsDevice, acceptMlsWelcome, commitMlsChange, encryptMlsMessage, newMlsGroup, newMlsPackage,
  nextMlsRoster, receiveMlsEvent, type MlsRoom,
} from './mlsGroup';

const group = 'test-server/project';
const device = 'AAAAAAAAAAAAAAAAAAAAAA';

export async function exerciseBoundary(){
  const founder=await newMlsPackage('user0',device);
  const {keyPackage,...first}=founder.join;
  const room:MlsRoom={epoch:0,revision:0,seq:0,roster:[first],joins:[],removals:[],bans:[],closed:false};
  let state=await newMlsGroup(group,founder);
  let largestWire=0,largestWelcome=0;
  const started=performance.now();
  for(let i=1;i<60;i++){
    const uid='user'+Math.floor(i/2);
    const id=crypto.randomUUID();
    const dev=i%2?'BBBBBBBBBBBBBBBBBBBBBA':device;
    assert.ok(canAddMlsDevice(room,uid,dev));
    const next=await newMlsPackage(uid,dev);
    room.joins=[next.join];
    assert.ok(!canAddMlsDevice(room,uid,dev));
    const result=await commitMlsChange(group,state,room,id);
    largestWire=Math.max(largestWire,result.wire.length);
    largestWelcome=Math.max(largestWelcome,result.welcome!.length);
    room.roster=nextMlsRoster(room);
    room.joins=[];room.epoch++;room.seq++;
    state=result.state;
    if(i===59){
      const other=await acceptMlsWelcome(group,next,{id,seq:i,epoch:i,kind:'commit',author:'user0',roster:room.roster,wire:result.wire,welcome:result.welcome});
      const mid=crypto.randomUUID();
      const msg=await encryptMlsMessage(group,state,room,mid,'user0','60 devices');
      const event={id:mid,seq:i+1,epoch:i,kind:'message' as const,author:'user0',authorDevice:device,wire:msg.wire};
      assert.equal((await receiveMlsEvent(group,other,room.roster,event)).line?.text,'60 devices');
      await assert.rejects(receiveMlsEvent(group,other,room.roster,{...event,authorDevice:dev}));
    }
  }
  assert.equal(room.roster.length,60);
  assert.ok(!canAddMlsDevice(room,'user30',device));
  assert.ok(!canAddMlsDevice(room,'user0','third'));
  const cryptoMs=Math.round(performance.now()-started);
  assert.ok(largestWire<=32000 && largestWelcome<=32000);
  return {group,device,room,state,cryptoMs,largestWire,largestWelcome};
}
