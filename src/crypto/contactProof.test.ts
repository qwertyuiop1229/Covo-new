import test from 'node:test';
import assert from 'node:assert/strict';
import {callCode} from './adminContact';
import {contactBinding} from './firstContact';
import {generateSigner,descriptor,signContact,verifyContact,checkFirst,lifetime} from './contactProof';

test('25A independent signer, scope, time, conflict, remote code and bootstrap',async()=>{
  const pair=await generateSigner(),scope='local',device='Z'.repeat(22),uid='Bob',fp='A'.repeat(64);
  assert.equal(pair.privateKey.extractable,false);
  const a=await descriptor(scope,'Admin',device,pair.publicKey);
  const issued=Date.now(),entry={...await contactBinding(scope,uid,fp),issued};
  const proof=await signContact(a,pair.privateKey,entry);
  const check=(p=proof,now=issued)=>verifyContact(scope,uid,fp,p,now,[a]);
  assert.equal(await check(),'verified');
  assert.equal(await check(proof,issued-1),'unknown');
  assert.equal(await check(proof,issued+lifetime),'unknown');
  assert.equal(await check({...proof,issued:issued-10}),'unknown');
  assert.equal(await verifyContact(scope,'Carol',fp,proof,issued,[a]),'unknown');
  assert.equal(await verifyContact('other',uid,fp,proof,issued,[a]),'unknown');
  assert.equal(await verifyContact(scope,uid,'B'.repeat(64),proof,issued,[a]),'conflict');
  assert.equal(await check(await signContact(a,(await generateSigner()).privateKey,entry)),'unknown');
  assert.equal(await check({...proof,binding:'a'.repeat(64)}),'unknown');
  assert.notEqual(await callCode('one'),await callCode('two'));
  let calls=0;
  const fetch=async()=>{calls++;return proof;};
  assert.equal(await checkFirst(scope,uid,fp,fetch,[]),'unknown');
  assert.equal(calls,0);
  assert.equal(await checkFirst(scope,uid,fp,async()=>{throw Error();},[a]),'unknown');
  await Promise.all(Array.from({length:20},async()=>assert.equal(await checkFirst(scope,uid,fp,fetch,[a]),'verified')));
  assert.equal(calls,20);
  console.log('25A simulated initial checks',calls,'response JSON bytes each',JSON.stringify({proof}).length);
});

test('26C an ordinary receipt cannot be changed to an invitation or vice versa',async()=>{
  const {privateKey,publicKey}=await generateSigner();
  const scope='production-fixture',uid='Invited',fingerprint='E'.repeat(64);
  const signer=await descriptor(scope,'Admin','A'.repeat(22),publicKey);
  const entry={...await contactBinding(scope,uid,fingerprint),issued:Date.now()};
  const ordinary=await signContact(signer,privateKey,entry);
  const invitation=await signContact(signer,privateKey,{...entry,inviteDevice:'B'.repeat(22)});
  const later=entry.issued+8*86400000;
  const verify=(proof:typeof invitation,time=later)=>verifyContact(scope,uid,fingerprint,proof,time,[signer]);
  assert.equal(await verify(ordinary),'unknown');
  assert.equal(await verify(invitation),'verified');
  assert.equal(await verify({...ordinary,inviteDevice:invitation.inviteDevice}), 'unknown');
  const {inviteDevice:omitted,...stripped}=invitation;
  assert.equal(await verify(stripped,entry.issued),'unknown');
  assert.equal(await verify(invitation,entry.issued-1),'unknown');
});
