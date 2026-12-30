import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from '../fixture.mjs';
import {control,pruneDiagnostics,report} from '../control.mjs';
import {authorize} from '../authority.mjs';
import {diagnosticTransportReport,parseDiagnosticSubmission,scrubDiagnosticText} from '../../src/security/diagnosticSchema.ts';

await isolated(async ({db})=>{
 const ddl=readFileSync(new URL('../direct.sql',import.meta.url),'utf8');
 await db.batch(ddl.split(/\r?\n/).filter(line=>/^CREATE (?:TABLE IF NOT EXISTS next_(?:reports|grants)\(|INDEX IF NOT EXISTS next_expiry )/.test(line)).map(sql=>db.prepare(sql)));
 const stamp=new Date().toISOString().slice(0,16)+'Z';
 const entry={source:'javascript',code:'startup-response',firstMinute:stamp,lastMinute:stamp,count:1,
  detail:{status:403,module:'start.js',line:3,message:'Failed to fetch for sample private notes'}};
 const submission={id:crypto.randomUUID(),automatic:true,report:{schema:1,appVersion:'0.0.0',
  environment:{os:'ios-ipados',browser:'safari',display:'browser',network:'online',indexedDbAvailable:true,serviceWorkerControlled:false},errors:[entry],logs:[{level:'error',text:'sample private notes'}]}};
 assert.ok(parseDiagnosticSubmission(submission));
 const privateText='client_secret_value=sample';
 // Changing local preview text must not change the wire payload or its size.
 const transport=text=>JSON.stringify(diagnosticTransportReport({
  ...submission.report,logs:[{level:'error',text}],
  errors:[{...entry,detail:{...entry.detail,message:text}}]
 }));
 assert.equal(transport(privateText),transport(scrubDiagnosticText(privateText)));
 assert.ok(!transport(privateText).includes(privateText));
 assert.equal(parseDiagnosticSubmission({...submission,report:{...submission.report,
  logs:[{level:'error',text:privateText}]}}),undefined);
 assert.equal(parseDiagnosticSubmission({...submission,report:{...submission.report,
  errors:[{...entry,detail:{message:privateText}}]}}),undefined);
 for(const detail of [{message:'Request failed for person@example.com'},{failure:'private data'},{module:'https://example.com/private'},{status:900},{line:'x'}]){
  assert.equal(parseDiagnosticSubmission({...submission,report:{...submission.report,errors:[{...entry,detail}]}}),undefined);
 }
 const uid='applicant';
 const received=await report(db,uid,submission);
 assert.deepEqual(await report(db,uid,submission),received);
 const stored=(await db.prepare('SELECT report FROM next_reports WHERE uid=? AND id=?').bind(uid,submission.id).first()).report;
 assert.ok(!stored.includes('sample private notes'));
 const expected={...entry,detail:{status:403,module:'start.js',line:3}};
 assert.deepEqual(JSON.parse(stored).errors,[expected]);
 console.log('Diagnostic report bytes',Buffer.byteLength(JSON.stringify(submission.report)),'->',Buffer.byteLength(stored));
 const target={uid,id:submission.id,expiresAt:received.expires};
 const yes={booleanValue:true};
 const claims={active:yes,readDiagnostics:yes},now=Math.floor(Date.now()/1000);
 const remove={cmd:'diagnostics',data:{op:'delete',target}};
 await assert.rejects(authorize(db,'operator',now,claims,remove),/access/);
 await assert.rejects(authorize(db,'operator',now,{active:yes,manageDiagnostics:yes},remove),/access/);
 assert.ok((await authorize(db,'operator',now,{...claims,manageDiagnostics:yes},remove)).flags.manageDiagnostics);
 const send=data=>control(db,'operator',{cmd:'diagnostics',data});
 // Also omit free text from reports retained from an older client.
 await db.prepare('UPDATE next_reports SET report=? WHERE uid=? AND id=?').bind(JSON.stringify(submission.report),uid,submission.id).run();
 assert.deepEqual((await send({op:'list'})).entries[0].report.errors[0],expected);
 assert.deepEqual((await send({op:'export',targets:[target]})).entries[0].report.errors[0],expected);
 await assert.rejects(authorize(db,'operator',now,claims,{cmd:'diagnostics',data:{op:'export',mode:'copy',targets:[target]}}),/access/);
 assert.equal((await send({op:'export',mode:'copy',targets:[target]})).entries[0].report.logs,undefined);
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
 const errors=['Failed to fetch','HTTP 403 Forbidden','TypeError: Cannot read properties of undefined'].map(message=>({...entry,source:'console',code:'error',detail:{message}}));
 const manual={id:crypto.randomUUID(),report:submission.report,includeErrors:true};
 assert.equal(parseDiagnosticSubmission({...manual,automatic:true}),undefined);
 const consent=await report(db,'manual',manual);
 const manualRows=await send({op:'list',filters:{uid:'manual'}});
 assert.equal(manualRows.entries[0].report.errors[0].detail.message,entry.detail.message);
 assert.equal(manualRows.entries[0].report.logs,undefined);
 await send({op:'delete',target:{uid:'manual',id:manual.id,expiresAt:consent.expires}});
 const experiment={...submission,report:{...submission.report,errors}};
 const targets=[];
 for(const uid of ['one','two']){
  const id=crypto.randomUUID();
  const {expires}=await report(db,uid,{...experiment,id});
  targets.push({uid,id,expiresAt:expires,expected:'new'});
 }
 assert.deepEqual((await send({op:'list',filters:{source:'console',code:'error'}})).entries[0].report.errors,errors);
 assert.equal((await send({op:'list',filters:{source:'console',code:'warn'}})).entries.length,0);
 assert.deepEqual(await send({op:'versions'}),['0.0.0']);
 assert.equal((await send({op:'export',targets})).entries.length,2);
 assert.equal((await send({op:'status',status:'reviewed',targets})).changed,2);
 assert.equal((await send({op:'delete',targets})).changed,0);
 assert.equal((await send({op:'delete',targets:targets.map(t=>({...t,expected:'reviewed'}))})).changed,2);
 await assert.rejects(send({op:'delete',targets:Array(31).fill(targets[0])}));
 await assert.rejects(authorize(db,'operator',now,claims,{cmd:'people',data:{scope:'grants'}}));
 await authorize(db,'operator',now,claims,{cmd:'people',data:{scope:'diagnostics'}});
 await db.prepare('CREATE TABLE handles(uid TEXT PRIMARY KEY, name TEXT UNIQUE)').run();
 await db.prepare("INSERT INTO handles VALUES ('user1','abc'),('user2','abcd'),('user3','xyz')").run();
 const search=prefix=>control(db,'operator',{cmd:'people',data:{prefix,scope:'diagnostics'}});
 assert.deepEqual((await search('@AB')).map(r=>r.uid),['user1','user2']);
 assert.deepEqual((await search('user3')).map(r=>r.name),['xyz']);
 await assert.rejects(search(''));
 console.log('Recognized errors, bulk changes, stale selections and prefix lookup passed');
 console.log('diagnostic details, idempotence, export, redacted deletion and expiry cleanup passed');
});
