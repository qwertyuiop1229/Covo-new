import assert from 'node:assert/strict';
import test from 'node:test';
import {accountKeyFingerprint,createDeviceVault,unlockDeviceVault} from './deviceKeys';
import {createOlmIdentity,verifyOlmBundle} from './olmDm';
import {contactBinding,contactQr,firstContact} from './firstContact';

test('24D two validly signed first keys for one UID cannot both pass a release binding',async()=>{
  const scope='production',uid='B',pass='only a local fixture passphrase';
  async function signed(){
    const vault=await createDeviceVault(uid,pass);
    const {deviceSigningKey}=await unlockDeviceVault(vault,pass);
    const {bundle}=await createOlmIdentity(vault.publicKeys,deviceSigningKey);
    await verifyOlmBundle(bundle,uid);
    return accountKeyFingerprint(bundle.device);
  }
  const real=await signed(),fake=await signed(),issued=Date.now();
  const entry={...await contactBinding(scope,uid,real),issued};
  const list=[entry];
  assert.equal(await firstContact(scope,uid,real,list,issued),'verified');
  assert.equal(await firstContact(scope,uid,fake,list),'conflict');
  assert.equal(await firstContact(scope,uid,fake,[]),'unknown');
  assert.equal(await firstContact('test',uid,real,list),'unknown');
  assert.equal(await firstContact(scope,'C',real,list),'unknown');
  assert.equal(await firstContact(scope,uid,real,list,issued-1),'unknown');
  assert.equal(await firstContact(scope,uid,real,list,issued+7*86400000),'unknown');
  assert.equal(await firstContact(scope,uid,real,[entry,entry]),'conflict');
  const qr=await contactQr(scope,uid,'A',real);
  for(const value of [contactQr(scope,uid,'A',fake),contactQr(scope,'A',uid,real),
    contactQr(scope,uid,'C',real),contactQr('test',uid,'A',real)])assert.notEqual(await value,qr);
  const rows=await Promise.all(Array.from({length:20},async(_,i)=>({...await contactBinding(scope,'peer'+i,real),issued})));
  const start=performance.now();
  for(let j=0;j<2;j++){
    const checked=await Promise.all(rows.map((_,i)=>firstContact(scope,'peer'+i,real,rows)));
    assert.ok(checked.every(x=>x==='verified'));
  }
  console.log('24D 40 local comparisons ms',Math.round(performance.now()-start),'20 entries JSON bytes',JSON.stringify(rows).length);
});
