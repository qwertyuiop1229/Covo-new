import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from './fixture.mjs';
import {control,pruneDiagnostics,report} from './control.mjs';
import {authorize} from './authority.mjs';
import {parseDiagnosticSubmission} from '../../src/security/diagnosticSchema.ts';

await isolated(async ({db})=>{
 const ddl=readFileSync(new URL('./direct.sql',import.meta.url),'utf8');
 await db.batch(ddl.split(/\r?\n/).filter(line=>/^CREATE (?:TABLE IF NOT EXISTS next_(?:reports|grants)\(|INDEX IF NOT EXISTS next_expiry )/.test(line)).map(sql=>db.prepare(sql)));
 const stamp=new Date().toISOString().slice(0,16)+'Z';
 const entry={source:'javascript',code:'startup-response',firstMinute:stamp,lastMinute:stamp,count:1,
  detail:{status:403,module:'start.js',line:3,message:'Failed to fetch'}};
 const submission={id:crypto.randomUUID(),automatic:true,report:{schema:1,appVersion:'0.0.0',
  environment:{os:'ios-ipados',browser:'safari',display:'browser',network:'online',indexedDbAvailable:true,serviceWorkerControlled:false},errors:[entry],logs:[{level:'error',text:'Failed to fetch · start.js:3'}]}};
 assert.ok(parseDiagnosticSubmission(submission));
 for(const detail of [{message:'Request failed for person@example.com'},{failure:'private data'},{module:'https://example.com/private'},{status:900},{line:'x'}]){
  assert.equal(parseDiagnosticSubmission({...submission,report:{...submission.report,errors:[{...entry,detail}]}}),undefined);
 }
 const uid='applicant';
 const received=await report(db,uid,submission);
 assert.deepEqual(await report(db,uid,submission),received);
 const target={uid,id:submission.id,expiresAt:received.expires};
 const yes={booleanValue:true};
 const claims={active:yes,readDiagnostics:yes},now=Math.floor(Date.now()/1000);
 const remove={cmd:'diagnostics',data:{op:'delete',target}};
 await assert.rejects(authorize(db,'operator',now,claims,remove),/access/);
 await assert.rejects(authorize(db,'operator',now,{active:yes,manageDiagnostics:yes},remove),/access/);
 assert.ok((await authorize(db,'operator',now,{...claims,manageDiagnostics:yes},remove)).flags.manageDiagnostics);
 const send=data=>control(db,'operator',{cmd:'diagnostics',data});
 assert.deepEqual((await send({op:'list'})).entries[0].report.errors[0],entry);
 assert.deepEqual((await send({op:'export',targets:[target]})).entries[0].report.errors[0],entry);
 await assert.rejects(authorize(db,'operator',now,claims,{cmd:'diagnostics',data:{op:'export',mode:'copy',targets:[target]}}),/access/);
 assert.deepEqual((await send({op:'export',mode:'copy',targets:[target]})).entries[0].report.logs,submission.report.logs);
 await send({op:'delete',target});
 assert.equal((await send({op:'list'})).entries.length,0);
 assert.equal((await send({op:'export',targets:[target]})).entries.length,0);
 assert.deepEqual(await report(db,uid,submission),received);
 assert.deepEqual(await db.prepare('SELECT status,report FROM next_reports WHERE id=?').bind(submission.id).first(),{status:'deleted',report:'{}'});
 await assert.rejects(send({op:'delete',target}),/diagnostic-changed/);
 const other={...submission,id:crypto.randomUUID()};
 await report(db,uid,other);
 const due=Date.now()-1;
 await db.prepare('UPDATE next_reports SET expires=? WHERE id=?').bind(due,other.id).run();
 assert.equal((await send({op:'list'})).entries.length,0);
 assert.equal((await send({op:'export',targets:[{uid,id:other.id,expiresAt:due}]})).entries.length,0);
 await pruneDiagnostics(db);
 assert.deepEqual((await db.prepare('SELECT id FROM next_reports').all()).results,[{id:submission.id}]);
 console.log('diagnostic details, idempotence, export, redacted deletion and expiry cleanup passed');
});
