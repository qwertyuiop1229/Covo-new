import assert from 'node:assert/strict';
import test from 'node:test';
import {createDeviceVault,exportAccountMaterial,unlockDeviceVault} from './deviceKeys';
import {createOlmConversation,createOlmIdentity,verifyOlmBundle, type OlmBundle,type LocalState,type OlmStore} from './olmDm';
import {checkRoster,matchesTrust,migrateTrust,peerTrust,rosterStamp,singleStatus} from './peerTrust';

test('24B account trust survives sibling enrollment, never derives from an unknown candidate',async()=>{
  const pass='only a local fixture passphrase';
  const main=await createDeviceVault('userA',pass);
  const owner=main.publicKeys;
  const first=await createDeviceVault('userB',pass);
  const sibling=await createDeviceVault('userB',pass,await exportAccountMaterial(first,pass));
  const replacement=await createDeviceVault('userB',pass);
  async function signed(v:typeof first){
    const keys=await unlockDeviceVault(v,pass);
    return (await createOlmIdentity(v.publicKeys,keys.deviceSigningKey)).bundle;
  }
  const original=await signed(first), next=await signed(sibling), other=await signed(replacement);
  for(const b of [original,next,other]) await verifyOlmBundle(b,'userB');
  assert.equal(singleStatus(undefined,owner,other),'new');
  const old={peerSignature:original.signature};
  assert.equal(singleStatus(old,owner,other),'changed');
  assert.equal(singleStatus(old,owner,original),'confirmed');
  let reads=0;
  const read=(b:OlmBundle|null)=>async()=>{reads++;if(b)await verifyOlmBundle(b,'userB');return b;};
  assert.equal(await migrateTrust(undefined,owner,other.device,read(other)),undefined);
  const trust=peerTrust(owner,original.device,'manual');
  assert.equal(await migrateTrust({...old,trust},owner,next.device,read(other)),trust);
  assert.equal(reads,0);
  const pin=await migrateTrust(old,owner,next.device,read(original));
  assert.ok(pin);
  assert.equal(reads,1);
  assert.ok(matchesTrust(pin,owner,next.device));
  assert.ok(!matchesTrust(pin,owner,other.device));
  assert.ok(!matchesTrust(pin,{...owner,uid:'elsewhere'},next.device));
  assert.ok(!matchesTrust(pin,owner,{...next.device,uid:'elsewhere'}));
  assert.ok(!matchesTrust(pin,{...owner,accountSigningPublicKey:other.device.accountSigningPublicKey},next.device));
  assert.equal(await migrateTrust(old,owner,other.device,read(other)),undefined);
  assert.equal(await migrateTrust(old,owner,other.device,read(null)),undefined);
  await assert.rejects(migrateTrust(old,owner,next.device,read({...other,signature:original.signature})));
  assert.equal(singleStatus({...old,trust:peerTrust(owner,other.device,'manual')},owner,original),'changed');
  // Stale confirmation in another tab cannot roll back a freshly chosen key.
  let local:LocalState=await createOlmIdentity(owner,(await unlockDeviceVault(main,pass)).deviceSigningKey);
  const store:Pick<OlmStore,'update'>={async update(change){
    const result=await change(structuredClone(local));
    local=result.state;
    return result.result;
  }};
  const noNetwork=async():Promise<never>=>{throw Error('Unexpected network call');};
  const contact=(bundle:OlmBundle)=>createOlmConversation(store,{reserve:noNetwork,send:noNetwork},'userA__userB',bundle);
  await assert.rejects(contact(other).lines());
  await contact(original).confirm(false,null);
  await assert.rejects(contact(other).lines());
  await assert.rejects(contact(other).confirm());
  await contact(other).confirm(true,original.signature);
  await assert.rejects(contact(next).confirm(true,original.signature));
  await assert.rejects(contact(original).lines());
  assert.deepEqual(await contact(other).lines(),[]);
  const saved={...trust,roster:rosterStamp(5,[next,original])};
  assert.doesNotThrow(()=>checkRoster(saved,rosterStamp(5,[original,next])));
  assert.doesNotThrow(()=>checkRoster(saved,rosterStamp(6,[original])));
  assert.throws(()=>checkRoster(saved,rosterStamp(4,[original,next])));
  assert.throws(()=>checkRoster(saved,rosterStamp(5,[original])));
  assert.throws(()=>checkRoster(saved,rosterStamp(5,[original,other])));
});
