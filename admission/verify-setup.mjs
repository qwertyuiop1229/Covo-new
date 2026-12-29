import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
export async function verifySetup(record,scope,uid,code){
 const {pin,signature}=record;
 assert.ok(scope===record.scope && uid===record.uid && /^[a-zA-Z0-9_-]{122}$/.test(pin) && /^[0-9a-f]{128}$/.test(signature));
 const body=new TextEncoder().encode(JSON.stringify(['Covo reviewer setup v1',scope,uid,pin]));
 const digest=Buffer.from(await webcrypto.subtle.digest('SHA-256',body)).toString('hex').slice(0,16).toUpperCase();
 assert.ok(code.replaceAll('-','').toUpperCase()===digest);
 const key=await webcrypto.subtle.importKey('spki',Buffer.from(pin,'base64url'),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
 assert.ok(await webcrypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,Buffer.from(signature,'hex'),body));
 return pin;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const scope=JSON.stringify(['https://covo-talk.web.app','covo-talk-(default)']);
 const pin=await verifySetup(JSON.parse(readFileSync(process.argv[2],'utf8')),scope,process.env.COVO_REVIEWER_ID,process.argv[3]);
 process.stdout.write(pin);
}
