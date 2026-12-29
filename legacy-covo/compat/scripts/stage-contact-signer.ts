// Run locally only after checking the owner browser and its registered device ID in person.
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {descriptor} from '../../../src/crypto/contactProof';
import {contactSigners} from '../../../src/crypto/contactSigners';
import {decode,isDeviceId} from '../../../src/crypto/deviceKeys';

export async function stageSigner(source:string,raw:string,scope:string,uid:string,device:string){
  const data=JSON.parse(raw.replace(/^\uFEFF/,''));
  if(!scope || !uid || !isDeviceId(device) || data.scope!==scope || data.device!==device ||
    typeof data.key!=='string' || data.key.length>160)throw Error('Unexpected device');
  const key=await crypto.subtle.importKey('spki',decode(data.key),{name:'ECDSA',namedCurve:'P-256'},true,['verify']);
  const checked=await descriptor(scope,uid,device,key);
  if(checked.key!==data.key || checked.issuer!==data.issuer ||
     contactSigners.some(s=>s.issuer===checked.issuer || s.key===checked.key))throw Error('Review signer');
  const start=source.indexOf('[]=');
  if(start<0 || !source.trimEnd().endsWith(';') ||
    JSON.stringify(JSON.parse(source.slice(start+3,source.lastIndexOf(';'))))!==JSON.stringify(contactSigners))throw Error('Registry changed');
  return source.slice(0,start+3)+JSON.stringify([...contactSigners,checked],null,2)+';\n';
}

if(process.argv[1]?.endsWith('stage-contact-signer.ts')){
  const [origin,namespace,uid,device]=process.argv.slice(2);
  const file=fileURLToPath(new URL('../../../src/crypto/contactSigners.ts',import.meta.url));
  const source=readFileSync(file,'utf8');
  if(!namespace || new URL(origin).origin!==origin || !origin.startsWith('https://'))throw Error('Invalid environment');
  const result=await stageSigner(source,readFileSync(0,'utf8'),JSON.stringify([origin,namespace]),uid,device);
  const temp=file+'.pending';
  writeFileSync(temp,result,{flag:'wx'});
  if(readFileSync(file,'utf8')!==source)throw Error('Concurrent update');
  renameSync(temp,file);
  console.log('公開鍵を追加しました。Worker と Pages への反映が必要です。');
}
