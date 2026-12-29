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
