import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canAddMlsDevice, acceptMlsWelcome, commitMlsChange, encryptMlsMessage, newMlsGroup, newMlsPackage,
  nextMlsRoster, receiveMlsEvent, validateMlsWire, type MlsEvent, type MlsRoom,
} from './mlsGroup';

const group = 'test-server/project';
const device = 'AAAAAAAAAAAAAAAAAAAAAA';

test('MLS rotates on join, leave and ban, with captured new ciphertext unreadable to former members', async () => {
  const [alice, bob, carol] = await Promise.all(['Alice', 'Bob', 'Carol'].map((uid) => newMlsPackage(uid, device)));
  const { keyPackage: _public, ...founder } = alice.join;
  const room: MlsRoom = { epoch: 0, revision: 0, seq: 0, roster: [founder], joins: [], removals: [], bans: [], closed: false };
  let author = await newMlsGroup(group, alice);
  async function change() {
    const id = crypto.randomUUID();
    const result = await commitMlsChange(group, author, room, id);
    assert.equal(validateMlsWire(group, room.epoch, 'commit', result.wire), true);
    const roster = nextMlsRoster(room);
    const event: MlsEvent = { id, seq: ++room.seq, epoch: ++room.epoch, author: 'Alice', kind: 'commit',
      wire: result.wire, roster, welcome: result.welcome };
    room.roster = roster;
    room.joins = [];
    room.removals = [];
    author = result.state;
    return event;
  }
  room.joins = [bob.join];
  const addedBob = await change();
  let bobState = await acceptMlsWelcome(group, bob, addedBob);
  const bobRoster = [...room.roster];
  room.joins = [carol.join];
  const addedCarol = await change();
  bobState = (await receiveMlsEvent(group, bobState, bobRoster, addedCarol)).state;
  let carolState = await acceptMlsWelcome(group, carol, addedCarol);
  async function message(body: string) {
    const id = crypto.randomUUID();
    const result = await encryptMlsMessage(group, author, room, id, 'Alice', body);
    author = result.state;
    assert.equal(validateMlsWire(group, room.epoch, 'message', result.wire), true);
    assert.equal(result.wire.includes(body), false);
    return { id, seq: ++room.seq, epoch: room.epoch, author: 'Alice', kind: 'message' as const, wire: result.wire };
  }
  const original = await message('three members can read');
  assert.equal((await receiveMlsEvent(group, bobState, room.roster, original)).line?.text, 'three members can read');
  carolState = (await receiveMlsEvent(group, carolState, room.roster, original)).state;
  const beforeLeave = [...room.roster];
  room.removals = ['Bob'];
  await assert.rejects(encryptMlsMessage(group, author, room, crypto.randomUUID(), 'Alice', 'must wait'));
  const exited = await change();
  carolState = (await receiveMlsEvent(group, carolState, beforeLeave, exited)).state;
  const afterLeave = await message('after voluntary exit');
  await assert.rejects(receiveMlsEvent(group, bobState, beforeLeave, afterLeave));
  carolState = (await receiveMlsEvent(group, carolState, room.roster, afterLeave)).state;
  const beforeBan = [...room.roster];
  room.removals = ['Carol'];
  room.bans = ['Carol'];
  await change();
  const afterBan = await message('after ban');
  await assert.rejects(receiveMlsEvent(group, carolState, beforeBan, afterBan));
  assert.equal(room.epoch, 4);
});

test('MLS accepts two devices per participant at the 30 person boundary',async t=>{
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
  const {createMlsGroupService}=await import('../../legacy-covo/compat/security-server/mlsGroups');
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
  } as unknown as import('../../legacy-covo/compat/security-server/store').SecurityTransaction;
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
