import {newMlsPackage} from '../../../src/crypto/mlsGroup.ts';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {dispatch as next} from '../../chat-lab/direct-core.mjs';
export async function coexist(db){
 const src=readFileSync(process.env.LOCALAPPDATA+'/Covo-dev-tools/next-10a-old.mjs','utf8');
 assert.equal(createHash('sha256').update(src).digest('hex'),'5230e6aac6499f63101dad3441c02a0aab7bff277ffacf2107543b888b127a1a');
 const code=src.split('import app from')[0]+'\nexport {Store,dispatch};';
 const {Store,dispatch:old}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
 const store=new Store(db);
 const session=uid=>({uid,at:100,parent:uid,device:uid,pub:uid,parentPub:uid});
 const run=(fn,id,op,p={})=>fn(store,()=>{},session(id),{op,...p});
 const [a,b]=['legacy','modern'];
 for(const [fn,id] of [[old,a],[next,b]]){
  await run(fn,id,'register',{name:id});
  assert.equal((await run(fn===old?next:old,id,'list')).name,id);
  const room='srv/'+crypto.randomUUID();
  const g=await run(fn,id,'guild',{cmd:'create',room,title:'Covo'});
  assert.equal(g.room,room);
  const other=await run(fn===old?next:old,id,'guild',{cmd:'show',room});
  assert.equal(other.title,'Covo');
 }
 for(const [fn,id,peer] of [[old,a,b],[next,b,a]]){
  const room='dm/multi/'+crypto.randomUUID();
  assert.ok((await run(fn,id,'invite',{name:peer,room,offer:{join:(await newMlsPackage(id,id)).join}})).ok);
  const alt=fn===old?next:old;
  assert.ok((await run(alt,peer,'list')).rows.some(r=>r.room===room));
  await run(alt,peer,'decline',{room});
  assert.ok(!(await run(fn,id,'list')).rows.some(r=>r.room===room));
 }
 await db.prepare("UPDATE users SET cutoff=101 WHERE uid='legacy'").run();
 for(const f of [old,next])assert.equal((await run(f,a,'list')).name,null);
 console.log('Deployed dispatch+Store and candidate: registration, guild create/show, bidirectional invitation/decline, session cutoff passed');
}