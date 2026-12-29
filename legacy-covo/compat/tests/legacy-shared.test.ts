import test from 'node:test';
import assert from 'node:assert/strict';
import fs, {readFileSync} from 'node:fs';
import path from 'node:path';
import {generateSigner,descriptor} from '../../../src/crypto/contactProof';
import {stageSigner} from '../scripts/stage-contact-signer';

test('24E release staging accepts only a recent, bounded contact, never executable data',async()=>{
  const {stage}=await import('../scripts/stage-contact');
  const {verifiedPeers}=await import('../../../src/crypto/verifiedPeers');
  const source='export const verifiedPeers: X[]='+JSON.stringify(verifiedPeers)+';';
  const entry={id:'d'.repeat(64),binding:'e'.repeat(64),issued:100000};
  assert.ok(stage(source,JSON.stringify(entry),100001).includes(entry.id));
  assert.throws(()=>stage(source,JSON.stringify(entry),400000));
  assert.throws(()=>stage(source,JSON.stringify({...entry,extra:'bad'}),100001));
  assert.throws(()=>stage(source,JSON.stringify({...entry,binding:'invalid'}),100001));
  assert.throws(()=>stage('broken',JSON.stringify(entry),100001));
});

test('25A stage signer',async()=>{
  const pair=await generateSigner(),scope='local',device='Z'.repeat(22),uid='Bob',fp='A'.repeat(64);
  assert.equal(pair.privateKey.extractable,false);
  const a=await descriptor(scope,'Admin',device,pair.publicKey);
  const source=readFileSync('src/crypto/contactSigners.ts','utf8');
  const raw=JSON.stringify(a);
  assert.ok((await stageSigner(source,raw,scope,'Admin',device)).includes(a.key));
  await assert.rejects(stageSigner(source,raw,scope,'Other',device));
});

const rtdbRulesRaw = fs.readFileSync(path.resolve(process.cwd(), 'legacy-covo/compat/config/firebase/compat/database.rules.json'), 'utf8');
const rtdbRules = JSON.parse(rtdbRulesRaw) as {
  rules: Record<string, unknown>;
};

test('Phase 0 denies legacy RTDB access without child permissions', () => {
  assert.equal(rtdbRules.rules['.read'], false);
  assert.equal(rtdbRules.rules['.write'], false);
  assert.deepEqual(Object.keys(rtdbRules.rules).filter(key => !key.startsWith('.')), ['presenceV2']);
});
