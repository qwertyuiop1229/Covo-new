import {isolated} from '../fixture.mjs';
import {dispatch,movePrimary} from '../direct-core.mjs';
import {archiveFor} from '../direct-archive.mjs';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const local=()=>{const db=new Map();return {get:k=>structuredClone(db.get(k)),save:(k,v)=>db.set(k,structuredClone(v))}};
const file=f=>readFileSync(f,'utf8');
await isolated(async(store,mf,restart)=>{
 const schema=file('direct.sql').slice(file('direct.sql').indexOf('CREATE TABLE handles'))+'\n'+file('direct-archive.sql');
 for(const sql of schema.split(/;\s*(?=CREATE |$)/).filter(x=>x.trim()))await store.run(sql);
 const run=(...args)=>store.run(...args);
 for(const sql of [
 "INSERT INTO users(uid) VALUES('a'),('b')",
 "INSERT INTO devices(id,uid,pub) VALUES('aa','a','x'),('bb','b','y'),('cc','a','z')",
 "INSERT INTO handles VALUES('a','alice','aa'),('b','bob','bb')",
 "INSERT INTO rooms(id,epoch,frozen) VALUES('dm',1,1)",
 "INSERT INTO members(room,uid,role,since) VALUES('dm','a','member',1),('dm','b','member',1)",
 "INSERT INTO friends VALUES('dm','a','b','pair','','yes')",
 "INSERT INTO links VALUES('dm','a','cc','{}',NULL)"
 ])await run(sql);
 const base={uid:'a',device:'aa',pub:'x',parent:'aa',parentPub:'x',at:10};
 const child={...base,device:'cc',link:'cc',pub:'z'};
 let posts=0,reads=0,bytes=0,broken=false;
 const call=async(op,p)=>{
  if(op==='archive')posts++;
  else if(++reads===2&&!broken){broken=true;throw Error('offline')}
  const result=await dispatch(store,()=>{},op==='archive'?base:child,{op,...p});
  bytes+=JSON.stringify(result).length;
  return result;
 };
 const writer=archiveFor(local(),call,'a'),disk=local();
 const code=await writer.enable('dm');
 const lines=Array.from({length:210},(_,n)=>({id:crypto.randomUUID(),mine:true,body:n%2?'あ'.repeat(2000):Buffer.from(crypto.getRandomValues(new Uint8Array(1120))).toString('base64')}));
 const add=async(start,end)=>{
  for(let i=start;i<end;i+=50)await store.db.batch(lines.slice(i,Math.min(i+50,end)).map(({id},j)=>store.db.prepare("INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(?,'dm',?,'a',1,'post','','enc')").bind(i+j+(i>=210?2:1),id)));
 };
 const batch=store.db.batch.bind(store.db);
 const prepare=store.db.prepare.bind(store.db);
 store.db={prepare,batch:async q=>{
  const rows=await batch(q);
  if(q.length===2)console.log('archive D1 batch',rows.map(x=>[x.meta.rows_read,x.meta.rows_written]));
  return rows;
 }};
 await add(0,209);
 await writer.save('dm','b',lines.slice(0,209));
 const first=posts;
 await writer.save('dm','b',lines.slice(0,209));assert.equal(posts,first);
 await add(209,210);await writer.save('dm','b',lines);assert.equal(posts,first+1);
 const [{n,len}]=await run('SELECT count(*) n,sum(length(data)) len FROM dm_archive');
 assert.equal(n,200);assert.ok(len<=262144);
 await assert.rejects(archiveFor(disk,call,'a').restore('dm',code),/offline/);
 store=await restart();
 await run("INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(211,'dm','rm','a',1,'remove',?,'')",lines.at(-1).id);
 const incoming=archiveFor(disk,call,'a');
 assert.deepEqual(await incoming.restore('dm'),lines.slice(10,-1));
 console.log({n,len,posts,reads,bytes,raw:Buffer.byteLength(JSON.stringify(lines.slice(-200)))});
 const restored=archiveFor(local(),(op,p)=>dispatch(store,()=>{},{...base,replaced:'previous'},{op,...p}),'a');
 assert.deepEqual(await restored.restore('dm',code),lines.slice(10,-1));
 console.log('recovered primary archive excludes withdrawal');
 const extra=Array.from({length:120},()=>({id:crypto.randomUUID(),mine:true,body:Buffer.from(crypto.getRandomValues(new Uint8Array(1499))).toString('base64')}));
 lines.push(...extra);
 await add(210,330);
 await writer.save('dm','b',lines);
 const [cap]=await run('SELECT count(*) n,sum(length(data)) len FROM dm_archive');
 console.log('full',cap);
 assert.ok(cap.len<=262144&&cap.n<200&&cap.n>=60);
 const recent=await archiveFor(local(),call,'a').restore('dm',code);
 assert.deepEqual(recent,lines.filter((_,i)=>i!==209).slice(-cap.n));
 const [{seq,data}]=await run('SELECT seq,data FROM dm_archive ORDER BY seq DESC LIMIT 1');
 await run('UPDATE dm_archive SET data=? WHERE seq=?',(data[0]==='x'?'y':'x')+data.slice(1),seq);
 await assert.rejects(archiveFor(local(),call,'a').restore('dm',code),/code/);
 await run('UPDATE dm_archive SET data=? WHERE seq=?',data,seq);
 await run("INSERT INTO blocks VALUES('a','b')");
 await assert.rejects(incoming.restore('dm'),/denied/);
 await run('DELETE FROM blocks');await run("UPDATE devices SET revoked=1 WHERE id='cc'");
 assert.deepEqual(await incoming.restore('dm'),[]);
 console.log('offline resume, removal, block and revoke passed');
 await run("INSERT INTO devices VALUES('phone','a','phone-pub',0)");
 await run("UPDATE links SET device='aa',joined=NULL,pack=? WHERE room='dm' AND uid='a'",JSON.stringify({kept:{device:'phone',joined:2}}));
 await assert.rejects(movePrimary(store,'a','aa','bb','x',10));
 assert.equal((await run("SELECT revoked FROM devices WHERE id='aa'"))[0].revoked,0);
 await Promise.all([1,2].map(()=>movePrimary(store,'a','aa','new-main','main-pub',10)));
 assert.deepEqual(await run("SELECT device,joined FROM links WHERE room='dm'"),[{device:'phone',joined:2}]);
 assert.equal((await run("SELECT COUNT(*) n FROM devices WHERE uid='a' AND revoked=0"))[0].n,2);
 await assert.rejects(movePrimary(store,'a','aa','other','other-pub',10));
 console.log('two active devices, interrupted swap, rollback, concurrent retry and stale replacement passed');
},{restartLab:true});
