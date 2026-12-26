import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agree, confirmDmHistory, validBatch } from './historyRetention';
import type { SecurityStore, SecurityTransaction } from './store';

test('consent cannot survive a device change or a block and replays are idempotent', async () => {
  const id = crypto.randomUUID();
  const root = 'dmThreads/Alice__Bob';
  const msg = root + '/encryptedMessages/' + id;
  const member = (key: string) => ({ activeDeviceId: key, devices: { [key]: { revoked: false } } });
  const timestamp = Date.now() - 900000000;
  const rows = new Map<string,any>([[root, {participantIds:['Alice','Bob']}],
    ['deviceLifecycle/Alice', member('a')], ['deviceLifecycle/Bob', member('b')],
    [msg, { id, sender:'Bob', recipient:'Alice', createdAt:{toMillis: () => timestamp}, messageType:1 }]]);
  let writes = 0;
  const txn = {read: async (path:string) => rows.get(path), hasNewerDm: async () => true,
    set(path:string,data:object){ writes++; rows.set(path,data); },
    delete(path:string){ writes++; rows.delete(path); }} as unknown as SecurityTransaction;
  const db: SecurityStore = { transaction: async work => work(txn) };
  const approve = (uid:string, device:string) => confirmDmHistory(db,'Alice__Bob',uid,device,[id]);
  assert.ok(await approve('Alice','a'));
  assert.ok(await approve('Alice','a'));
  assert.equal(writes,1);
  rows.set('deviceLifecycle/Alice',member('replacement'));
  assert.equal(await approve('Alice','a'), false);
  assert.ok(await approve('Bob','b'));
  assert.ok(rows.has(msg));
  rows.set('users_private/Bob/blocked/Alice',{});
  assert.equal(await approve('Alice','replacement'),false);
  rows.delete('users_private/Bob/blocked/Alice');
  rows.get('deviceLifecycle/Bob').devices.b.revoked=true;
  assert.equal(await approve('Alice','replacement'),false);
  assert.ok(rows.has(msg));
  rows.get('deviceLifecycle/Bob').devices.b.revoked=false;
  assert.ok(await approve('Alice','replacement'));
  assert.equal(rows.has(msg),false);
  assert.equal(rows.has(root+'/retention/v1'),false);
  assert.equal(validBatch([id,id]),false);
  assert.equal(validBatch(['../bad']),false);
  assert.equal(validBatch(Array.from({length:25},()=>crypto.randomUUID())),false);
});

test('membership rotation discards earlier approval and sequence floor protects recent group history', async () => {
  const id = crypto.randomUUID();
  const msg = 'room/events/' + id;
  const rows = new Map<string, any>([[msg, { id, kind:'message', confirmedAt:1, seq:10 }]]);
  const txn = { read:async (path:string)=>rows.get(path), set:(path:string,data:object)=>rows.set(path,data),
    delete:(path:string)=>rows.delete(path) } as unknown as SecurityTransaction;
  const roster = [['alice','d1','one'],['bob','d2','two']];
  await agree(txn,'room',roster,'alice',[id],110);
  roster[0][2]='other';
  await agree(txn,'room',roster,'bob',[id],110);
  await agree(txn,'room',roster,'alice',[id],109);
  assert.ok(rows.has(msg));
  await agree(txn,'room',roster,'alice',[id],110);
  assert.ok(!rows.has(msg));
  rows.set(msg,{id,kind:'message',confirmedAt:1,seq:10});
  const pair=[['alice','pc','one'],['alice','phone','two']];
  for(let i=0;i<2;i++) await agree(txn,'room',pair,'alice',[id],110,undefined,'pc');
  assert.ok(rows.has(msg));
  await agree(txn,'room',pair,'alice',[id],110,undefined,'phone');
  assert.ok(!rows.has(msg));
});

test('linked retention waits for all three devices and the newer message floor',async()=>{
  const root='dmThreads/Alice__Bob', id=crypto.randomUUID(), path=root+'/linkedMessages/'+id;
  const roster=(...deliveryDevices:string[])=>({revision:5,deliveryDevices,
    devices:Object.fromEntries(deliveryDevices.map(key=>[key,{revoked:false}]))});
  const item={id,sender:'Alice',recipient:'Bob',device:'pc',copies:{phone:{},bob:{}},createdAt:{toMillis:()=>1}};
  const rows=new Map<string,any>([[root,{participantIds:['Alice','Bob'],linkedDelivery:true}],
    ['deviceLifecycle/Alice',roster('pc','phone')],['deviceLifecycle/Bob',roster('bob')],[path,item]]);
  let enough=false;
  const tx={read:async(k:string)=>rows.get(k),set:(k:string,v:object)=>rows.set(k,v),delete:(k:string)=>rows.delete(k),
    hasNewerDm:async(_root:string,_at:Date,linked:boolean)=>{assert.equal(linked,true);return enough;}} as unknown as SecurityTransaction;
  const db:SecurityStore={transaction:fn=>fn(tx)};
  const vote=(device:string,revision=5)=>confirmDmHistory(db,'Alice__Bob',device==='bob'?'Bob':'Alice',device,[id],revision);
  assert.equal(await vote('phone',4),false);
  assert.equal(await vote('pc'),true);
  assert.equal(await vote('pc'),true);
  assert.equal(await vote('bob'),true);
  assert.ok(rows.has(path));
  assert.equal(await vote('phone'),'deferred');
  assert.ok(rows.has(path));
  enough=true;
  assert.equal(await vote('phone'),true);
  assert.ok(!rows.has(path));
});
