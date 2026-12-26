import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceVault, deriveHistoryBackupKey, exportAccountMaterial } from './deviceKeys';
import { backupRows, canRestoreDmBackup, canRestoreGroupBackup, openHistoryBackup, sealHistoryBackup } from './historyBackup';
import { mergeTransferred, type HistoryLine } from './historyTransfer';
import type { MlsRoom, MlsView } from './mlsGroup';
import { encodeSecureMessageAction as action } from '../utils/secureMessageActions';

test('a new vault for the same account can recover a file without the original device', async t=>{
  const pass = 'a local fixture for encrypted histories';
  const original = await createDeviceVault('Alice',pass);
  const replacement = await createDeviceVault('Alice',pass,await exportAccountMaterial(original,pass));
  const reset = await createDeviceVault('Alice',pass);
  const key = (vault: typeof original) => (salt:Uint8Array<ArrayBuffer>,context:Uint8Array<ArrayBuffer>) =>
    deriveHistoryBackupKey(vault,pass,salt,context);
  const now = Date.now();
  const lines = Array.from({length:200}, (_,i)=>({id:crypto.randomUUID(),author:'Alice',text:'履歴の本文 '+i,confirmedAt:now}));
  const checkpoint = {linked:false,head:lines.at(-1)!.id,legacy:null};
  const bytes = await sealHistoryBackup(key(original),'Alice/room',checkpoint,lines,now);
  const file = new Blob([bytes]);
  t.diagnostic(JSON.stringify({ plainBytes: Buffer.byteLength(JSON.stringify(lines)), sealedBytes: file.size }));
  assert.equal(Buffer.from(bytes).includes('履歴の本文'),false);
  const restored=await openHistoryBackup(key(replacement),'Alice/room',file,now);
  assert.deepEqual(restored,{checkpoint,lines});
  assert.equal(mergeTransferred(restored.lines,restored.lines),restored.lines);
  await assert.rejects(openHistoryBackup(key(reset),'Alice/room',file,now),/history-file/);
  await assert.rejects(openHistoryBackup(key(replacement),'Alice/another-room',file,now),/history-file/);
  await assert.rejects(openHistoryBackup(key(replacement),'Alice/room',file,now+7*86400000),/history-expired/);
  bytes[bytes.length-1]^=1;
  await assert.rejects(openHistoryBackup(key(replacement),'Alice/room',new Blob([bytes]),now),/history-file/);
});

test('backup honors retractions, pins, membership cutoff, age and unsent messages',()=>{
  const now=Date.now(), start=now-1000;
  const post=(text:string,time=now,delivery?:string):HistoryLine=>({id:crypto.randomUUID(),author:'Alice',text,confirmedAt:time,delivery});
  const old=post('outside membership',start-1), gone=post('not visible'), kept=post('keep');
  const expired=post('expired',now-8*86400000), pending=post('unsent',now,'pending');
  const pin=post(action({type:'pin',target:kept.id,on:true}));
  const retract=post(action({type:'retract',target:gone.id}));
  const lines=backupRows([old,expired,gone,kept,pin,pending,retract],now,start);
  assert.deepEqual(lines.map(item=>item.id),[kept.id,pin.id,retract.id]);
  assert.deepEqual(mergeTransferred([],lines,[kept.id]).filter(row=>row.id===kept.id),[]);
});

test('DM restore rejects a changed stream head and accepts migration if the new stream is empty',()=>{
  const legacy={linked:false,head:'old',legacy:null};
  const migrated={linked:true,head:null,legacy:'old'};
  assert.ok(canRestoreDmBackup(legacy,legacy));
  assert.ok(canRestoreDmBackup(legacy,migrated));
  assert.ok(!canRestoreDmBackup(legacy,{...migrated,head:'retraction'}));
  assert.ok(!canRestoreDmBackup(legacy,{...migrated,legacy:'new'}));
  assert.ok(!canRestoreDmBackup(migrated,{...migrated,head:'new'}));
  assert.ok(!canRestoreDmBackup({},migrated));
});

test('a newly added group device may restore only across consecutive key updates for the same membership',()=>{
  const current={uid:'Alice',device:'new',membershipStarted:100,since:9,packageId:'new-key',signatureKey:''};
  const old={...current,device:'old',packageId:'old-key'};
  const room:MlsRoom={epoch:3,revision:8,seq:10,roster:[current],joins:[],removals:[],bans:[],closed:false,moderationSeq:1};
  const checkpoint={member:100,seq:8,moderation:1};
  const view:MlsView={room,canBan:false,canSend:true,events:[9,10].map(seq=>({
    kind:'commit',id:String(seq),seq,epoch:2,author:'Alice',wire:'',roster:seq===9?[old,current]:[current],
  }))};
  assert.ok(canRestoreGroupBackup(checkpoint,view,'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,events:view.events.slice(1)},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,events:[{...view.events[0],kind:'message'},view.events[1]]},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,room:{...room,bans:['Alice']}},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,room:{...room,removals:['Alice:new']}},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,room:{...room,moderationSeq:2}},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,room:{...room,roster:[{...current,membershipStarted:200}]}},'Alice','new'));
  assert.ok(!canRestoreGroupBackup(checkpoint,{...view,events:[{...view.events[0],roster:[]},view.events[1]]},'Alice','new'));
});
