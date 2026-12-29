import test from 'node:test';
import assert from 'node:assert/strict';
import {exerciseBoundary} from '../../../src/crypto/mlsBoundary.fixture';
import {encryptMlsMessage} from '../../../src/crypto/mlsGroup';

test('Legacy server delivery at the MLS boundary',async t=>{
  const {group,device,room,state,cryptoMs,largestWire,largestWelcome}=await exerciseBoundary();
  const {createMlsGroupService}=await import('../security-server/mlsGroups');
  const rows=new Map<string,any>([['servers/test-server',{ownerId:'user0'}],['servers/test-server/channels/project',{type:'text'}],
    ['servers/test-server/channels/project/mls/state',room]]);
  for(let i=0;i<30;i++){
    const uid='user'+i;
    const deliveryDevices=room.roster.filter(p=>p.uid===uid).map(p=>p.device);
    rows.set('servers/test-server/members/'+uid,{uid});
    rows.set('deviceLifecycle/'+uid,{deliveryDevices,devices:Object.fromEntries(deliveryDevices.map(d=>[d,{revoked:false}]))});
  }
  let reads=0,writes=0,queries=0;
  const tx={
    read:async(path:string)=>{reads++;return structuredClone(rows.get(path));},
    set(path:string,data:object){writes++;rows.set(path,data);},
    create(path:string,data:object){writes++;rows.set(path,data);},
    readEvents:async()=>{queries++;return [rows.get('servers/test-server/channels/project/mls/state/events/'+id)];},
  } as unknown as import('../security-server/store').SecurityTransaction;
  const service=createMlsGroupService({transaction:async work=>work(tx)});
  const id=crypto.randomUUID();
  const msg=await encryptMlsMessage(group,state,room,id,'user0','test');
  let notified:string[]=[];
  await service.execute({uid:'user0',device,multi:true},'test-server','project',
    {op:'send',seq:room.seq,epoch:room.epoch,id,wire:msg.wire},targets=>notified=targets);
  assert.equal(new Set(notified).size,29);assert.equal(notified.length,29);
  assert.equal(reads,65);assert.equal(writes,4); // one-time legacy roster migration
  const access=rows.get('servers/test-server/channels/project/mls/receiptAccess');
  assert.ok(access);
  for(const member of room.roster.slice(1)){
    const delta=await service.read({...member,multi:true},'test-server','project',room.seq);
    assert.equal(delta.events[0].id,id);
  }
  assert.equal(reads,537);assert.equal(queries,0);
  const current=rows.get('servers/test-server/channels/project/mls/state');
  const nextId=crypto.randomUUID();
  const follow=await encryptMlsMessage(group,msg.state,current,nextId,'user0','again');
  await service.execute({uid:'user0',device,multi:true},'test-server','project',
    {op:'send',seq:current.seq,epoch:current.epoch,id:nextId,wire:follow.wire});
  assert.equal(writes-4,3);
  assert.equal(rows.get('servers/test-server/channels/project/mls/receiptAccess'),access);
  t.diagnostic(JSON.stringify({largestWire,largestWelcome,roomBytes:JSON.stringify(room).length,cryptoMs,reads,writes,queries}));
  assert.ok(largestWire<=32000 && largestWelcome<=32000);
});
