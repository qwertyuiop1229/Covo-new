import {readFileSync} from 'node:fs';
import {contactBinding} from '../../../src/crypto/firstContact';

// Operator must compare UID independently with the admitted user, in person.
async function main(){
  const [site,approvedUid]=process.argv.slice(2);
  const {origin,namespace,uid,fingerprint}=JSON.parse(readFileSync(0,'utf8'));
  if(!approvedUid || approvedUid!==uid || !site || site!==origin || new URL(site).origin!==site ||
    !site.startsWith('https://') || typeof namespace!=='string' || !namespace) throw Error('Unexpected site or user');
  const entry=await contactBinding(JSON.stringify([site,namespace]),uid,fingerprint);
  console.log(JSON.stringify({...entry,issued:Date.now()}));
}
main().catch(()=>{console.error('本人の公開データと承認済みUID・公開先を確認してください。');process.exitCode=1;});
