import {prepareHistory,roomCode} from '../history-key.ts';
import assert from 'node:assert/strict';
import {createDeviceVault,exportAccountMaterial,unlockDeviceVault,verifyDevicePublicKeys} from '../../../src/crypto/deviceKeys.ts';
import {createRecoveryBackup,openRecoveryBackup} from '../../../src/crypto/deviceLifecycle.ts';

const uid='test-user',secret=crypto.randomUUID(),pass=crypto.randomUUID();
const original=await createDeviceVault(uid,secret);
const material=await exportAccountMaterial(original,secret);
const seed=await prepareHistory(uid,material.root);
assert.equal(seed.extractable,false);
const code=await roomCode(seed,uid,'one');
assert.notEqual(code,await roomCode(seed,uid,'two'));
assert.notEqual(code,await roomCode(seed,'other','one'));
const {backup,recoveryCode}=await createRecoveryBackup(uid,material,pass);
for(const value of [secret,pass,recoveryCode,material.root,material.signingKey])assert.ok(!JSON.stringify(backup).includes(value));
for(const [method,value] of [['code',recoveryCode],['passphrase',pass]]){
 const result=await openRecoveryBackup(uid,material.publicKey,backup,method,value);
 assert.deepEqual(result.material,material);
 assert.equal(code,await roomCode(await prepareHistory(uid,result.material.root),uid,'one'));
 const key=crypto.randomUUID();
 const fresh=await createDeviceVault(uid,key,result.material);
 assert.equal(fresh.publicKeys.accountSigningPublicKey,original.publicKeys.accountSigningPublicKey);
 for(const field of ['deviceId','deviceSigningPublicKey','agreementPublicKey'])assert.notEqual(fresh.publicKeys[field],original.publicKeys[field]);
 assert.ok(await verifyDevicePublicKeys(fresh.publicKeys));
 assert.ok(await unlockDeviceVault(fresh,key));
}
await assert.rejects(openRecoveryBackup('wrong',material.publicKey,backup,'code',recoveryCode));
await assert.rejects(openRecoveryBackup(uid,material.publicKey,{...backup,id:crypto.randomUUID()},'code',recoveryCode));
await assert.rejects(openRecoveryBackup(uid,material.publicKey,backup,'passphrase',crypto.randomUUID()));
console.log('backup, passphrase and code, new device keys, account binding and invalid inputs passed');
