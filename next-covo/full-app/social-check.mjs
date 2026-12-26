import {reviewerIdentity} from '../admission/gate.ts';
import {social} from '../chat-lab/social.mjs';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const fetch0=globalThis.fetch;
let fields={active:{booleanValue:true}};
globalThis.fetch=async()=>Response.json({fields});
const token='a.'+Buffer.from(JSON.stringify({sub:'tester'})).toString('base64url')+'.b';
try{
 for(const [cmd,op,permission] of [['diagnostics','list','readDiagnostics'],['diagnostics','status','manageDiagnostics'],['diagnostics','export','exportDiagnostics'],['restrict',null,'manageAccounts']]){
  await assert.rejects(reviewerIdentity(token,cmd,op));
  fields[permission]={booleanValue:true};
  assert.equal(await reviewerIdentity(token,cmd,op),'tester');
 }
 fields.active.booleanValue=false;
 await assert.rejects(reviewerIdentity(token,'restrict'));
}finally{globalThis.fetch=fetch0}
const db=new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../chat-lab/direct.sql',import.meta.url),'utf8'));
const room='dm/multi/'+crypto.randomUUID();
db.exec(`INSERT INTO users(uid) VALUES('u'),('v');
 INSERT INTO devices(id,uid,pub) VALUES('pc','u','k'),('phone','v','l'),('other','v','m');
 INSERT INTO rooms VALUES('${room}',NULL,1,0);
 INSERT INTO members VALUES('${room}','u','member',1),('${room}','v','member',1);`);
const typing=async()=>{
 const sent=[];
 await social({run:(sql,...a)=>db.prepare(sql).all(...a)},(uid,e)=>sent.push([uid,e]),{uid:'u',device:'pc',pub:'k'},{op:'typing',data:{room}});
 return sent;
};
assert.deepEqual(await typing(),[['v',{typing:room,uid:'u'}]]);
db.exec(`INSERT INTO next_profiles VALUES('u',1,'{"status":"offline"}')`);
assert.deepEqual(await typing(),[]);
db.exec("DELETE FROM next_profiles;INSERT INTO blocks VALUES('v','u')");
assert.deepEqual(await typing(),[]);
db.exec("DELETE FROM blocks;UPDATE devices SET revoked=1 WHERE id='pc'");
assert.deepEqual(await typing(),[]);
console.log('Reviewer permissions isolated. Typing dedup, hidden status, block and revocation passed.');
