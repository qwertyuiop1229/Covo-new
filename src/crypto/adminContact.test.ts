import test from 'node:test';
import assert from 'node:assert/strict';
import {registrationQr,parseRegistrationQr} from './adminContact';
import {firstContact,contactQr} from './firstContact';

test('24E QR is scoped to the admitted UID and environment and yields the same release binding as DM',async()=>{
  const site='site',uid='applicant',device='B'.repeat(22),fingerprint='D'.repeat(64),now=Date.now();
  const code=await registrationQr(site,uid,device,fingerprint,now);
  const {binding,request}=await parseRegistrationQr(code,site,uid,now);
  assert.deepEqual(request,{op:'checkContact',uid,device,fingerprint});
  const entries=[{...binding,issued:now}];
  assert.equal(await firstContact(site,uid,fingerprint,entries,now),'verified');
  assert.equal(await firstContact(site,uid,'E'.repeat(64),entries,now),'conflict');
  const dm=await contactQr(site,uid,'other',fingerprint);
  const invalid=[
    parseRegistrationQr(code,site,'different',now),parseRegistrationQr(code,'other',uid,now),
    parseRegistrationQr(code,site,uid,now+300000),parseRegistrationQr(code,site,uid,now-60001),
    parseRegistrationQr(code.replace(device,'invalid'),site,uid,now),
    parseRegistrationQr(dm,site,uid,now)
  ];
  await Promise.all(invalid.map(p=>assert.rejects(p)));
  console.log('24E payload bytes',code.length,JSON.stringify(request).length,JSON.stringify({checked:true,at:now}).length);
});

test('24E release staging accepts only a recent, bounded contact, never executable data',async()=>{
  const {stage}=await import('../../legacy-covo/compat/scripts/stage-contact');
  const {verifiedPeers}=await import('./verifiedPeers');
  const source='export const verifiedPeers: X[]='+JSON.stringify(verifiedPeers)+';';
  const entry={id:'d'.repeat(64),binding:'e'.repeat(64),issued:100000};
  assert.ok(stage(source,JSON.stringify(entry),100001).includes(entry.id));
  assert.throws(()=>stage(source,JSON.stringify(entry),400000));
  assert.throws(()=>stage(source,JSON.stringify({...entry,extra:'bad'}),100001));
  assert.throws(()=>stage(source,JSON.stringify({...entry,binding:'invalid'}),100001));
  assert.throws(()=>stage('broken',JSON.stringify(entry),100001));
});
