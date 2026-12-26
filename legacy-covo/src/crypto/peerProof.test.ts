import assert from 'node:assert/strict';
import test from 'node:test';
import {createDeviceVault,exportAccountMaterial,unlockDeviceVault} from './deviceKeys';
import {sealProof,verifyProof} from './peerProof';

test('24C only a sibling can receive a signed confirmation for this exact roster and conversation',async()=>{
  const password='a long fixture passphrase';
  const pc=await createDeviceVault('owner',password);
  const account=await exportAccountMaterial(pc,password);
  const phone=await createDeviceVault('owner',password,account);
  const replacement=await createDeviceVault('owner',password,account);
  const other=await createDeviceVault('owner',password);
  const main=await unlockDeviceVault(pc,password),mobile=await unlockDeviceVault(phone,password);
  const sending={local:pc.publicKeys,remote:phone.publicKeys,key:main.agreementKey,revision:2};
  const receiving={local:phone.publicKeys,remote:pc.publicKeys,key:mobile.agreementKey,revision:2};
  const scope='production-accountA-peerB-key1-roster1';
  const wire=await sealProof(sending,scope,main.deviceSigningKey);
  assert.equal(wire.byteLength,124);
  assert.ok(await verifyProof(receiving,scope,wire));
  assert.ok(!await verifyProof(sending,scope,wire));
  assert.ok(!await verifyProof({...receiving,revision:3},scope,wire));
  assert.ok(!await verifyProof({...receiving,remote:replacement.publicKeys},scope,wire));
  assert.ok(!await verifyProof({...receiving,local:replacement.publicKeys},scope,wire));
  assert.ok(!await verifyProof({...receiving,remote:other.publicKeys},scope,wire));
  await assert.rejects(sealProof({...sending,remote:other.publicKeys},scope,main.deviceSigningKey));
  for(const name of ['production','accountA','peerB','key1','roster1']){
    assert.ok(!await verifyProof(receiving,scope.replace(name,'different'),wire));
  }
  const forged=await sealProof(sending,scope,mobile.deviceSigningKey);
  assert.ok(!await verifyProof(receiving,scope,forged));
  for(const offset of [0,32,44,123]){
    const corrupt=wire.slice();corrupt[offset]^=1;
    assert.ok(!await verifyProof(receiving,scope,corrupt));
  }
  assert.ok(!await verifyProof(receiving,scope,wire.slice(0,-1)));
});
