import {isolated} from '../fixture.mjs';
import {setup,week,eligible,agreed,batch} from '../retention.mjs';
import assert from 'node:assert/strict';
const now=2*week;
const visible=Array.from({length:106},(_,i)=>({id:String(i),posted:week}));
visible[0].pinned=true;visible[1].posted=0;visible[2].posted++;visible[100].replyTo='3';
const ids=eligible([...visible,{id:'x',pending:true},{id:'y',removed:true}],now);
assert.deepEqual([...ids],['4','5']);
const state={ids,revision:1,head:106,complete:true};
const votes=new Map([['a',state],['b',{...state,ids:new Set(['4'])}]]);
assert.deepEqual(agreed(['a','b'],votes,1,106),['4']);
for(const args of [[['a','b','c'],1,106],[['a','b'],2,106],[['a','b'],1,107]])assert.deepEqual(agreed(args[0],votes,...args.slice(1)),[]);
await isolated(async s=>{
 await s.run(setup);
 await s.run("INSERT INTO rooms VALUES('test',NULL,1,0)");
 for(let start=0;start<4;start++)await s.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<300),
 posts AS (SELECT i+?1 AS id FROM n), offsets AS (SELECT 0 AS k UNION ALL SELECT 1 UNION ALL SELECT 2)
 INSERT INTO events SELECT (id-1)*3+k+1,'test',CASE WHEN k=0 THEN printf('%036d',id) ELSE 'batch:' END,
 CASE WHEN k=0 THEN 'a' ELSE '["b"]' END,1,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
 CASE WHEN k=0 THEN '' ELSE printf('%036d',id) END,CASE WHEN k=0 THEN 'wire' ELSE '' END,k>0,?2 FROM posts CROSS JOIN offsets`,start*300,week);
 const approved=Array.from({length:300},(_,i)=>String(i+1).padStart(36,'0'));
 const rev=(await s.run('SELECT rev FROM policy'))[0].rev;
 async function expire(head=3600,version=rev,time=now,list=approved,lo=1){
  for(const [sql,args] of batch(list,'test',lo,lo+899,head,version,time))await s.run(sql,...args);
 }
 s.reset();
 await expire(3599);await expire(3600,rev-1);await expire(3600,rev,now-1);
 await expire(3600,rev,now,[String(1101).padStart(36,'0')],2701);
 assert.equal(s.writes,0);
 s.reset();await expire();
 console.log('D1: 300 expired posts + 600 reads',s.reads,s.writes);
 assert.equal((await s.run('SELECT count(*) n FROM events'))[0].n,2700);
 s.reset();await expire();assert.equal(s.writes,0);
 console.log('pin, reply, recent 100, age, unknown timestamp, votes, stale role and cursor, replay OK');
});

await isolated(async s=>{
 await s.run(setup);
 await s.run("INSERT INTO rooms VALUES('test',NULL,1,0)");
 for(let i=0;i<3;i++)await s.run(`WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<300),
 p AS (SELECT n+?1 AS id FROM series), off(k) AS (VALUES(0),(1),(2),(3)),
 numbered AS (SELECT id,k,row_number() OVER(ORDER BY id,k)+?2 AS seq FROM p CROSS JOIN off
 WHERE k<=CASE WHEN id%10=0 THEN 3 WHEN id%2=1 THEN 1 ELSE 2 END)
 INSERT INTO events SELECT seq,'test',CASE WHEN k=0 THEN printf('%036d',id) ELSE 'batch:' END,
 CASE WHEN k=0 THEN 'a' ELSE '["b"]' END,1,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
 CASE WHEN k=0 THEN '' ELSE printf('%036d',id) END,CASE WHEN k=0 THEN 'wire' ELSE '' END,k>0,?3 FROM numbered`,i*300,i*780,week);
 const rev=(await s.run('SELECT rev FROM policy'))[0].rev;
 const list=Array.from({length:300},(_,i)=>i).filter(i=>i%100>=2).map(i=>String(i+1).padStart(36,'0'));
 s.reset();
 for(const [sql,args] of batch(list,'test',1,780,2340,rev,now))await s.run(sql,...args);
 console.log('matched window 294 posts + receipts',s.reads,s.writes,'per day x24',s.reads*24,s.writes*24);
 assert.equal((await s.run("SELECT count(*) n FROM events WHERE seq<=780"))[0].n,15);
});
import {agree} from '../../legacy-covo/compat/security-server/historyRetention.ts';
for(const size of [24,25,30,40]){
 const devices=Array.from({length:size},(_,i)=>['u'+i,'d'+i]);
 const tx={read:async()=>null};
 const run=()=>agree(tx,'local',devices,'u0',[crypto.randomUUID()],200,undefined,'d0');
 if(size===24)assert.equal(await run(),true);
 else await assert.rejects(run(),/Invalid retention scope/);
 console.log('existing consent scope checked',size);
}
