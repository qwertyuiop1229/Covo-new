// Standalone storage experiment: authenticated, deduplicated receipt waves in cursor order.
import {isolated} from './fixture.mjs';
import assert from 'node:assert/strict';
import {writeFileSync,readFileSync} from 'node:fs';
await isolated(async s=>{
 await s.run('CREATE TABLE waves(room TEXT,page INTEGER,items TEXT,PRIMARY KEY(room,page)) WITHOUT ROWID');
 const rows=[],q=s.db.prepare("INSERT INTO waves VALUES(?,?,json_array(json(?))) ON CONFLICT(room,page) DO UPDATE SET items=json_insert(items,'$[#]',json_extract(excluded.items,'$[0]'))");
 for(let r=0;r<3;r++){
  let n=0;
  for(let post=1;post<=2400;post++){
   const actors=Array.from({length:29},(_,i)=>'u'+i);
   for(const group of post%10?[actors]:[actors.slice(0,15),actors.slice(15)]){
    const page=Math.floor(n++/32);
    rows.push(q.bind(r,page,JSON.stringify({post,n,group})));
   }
  }
 }
 for(let i=0;i<rows.length;i+=80)for(const result of await s.db.batch(rows.slice(i,i+80))){
  s.writes+=result.meta.rows_written;s.reads+=result.meta.rows_read;
 }
 const append=s.writes;
 await s.run("UPDATE waves SET items=(SELECT json_group_array(json(value)) FROM json_each(waves.items) WHERE json_extract(value,'$.post')%50=0)");
 await s.run("DELETE FROM waves WHERE items='[]'");
 const cleanup=s.writes-append;
 const saved=await s.run("SELECT room,items FROM waves ORDER BY room,page");
 for(let i=0;i<3;i++){
  const lines=saved.filter(r=>Number(r.room)===i).flatMap(r=>JSON.parse(r.items));
  assert.equal(lines.length,96);
  for(let j=1;j<=48;j++){
   const ids=lines.filter(l=>l.post===50*j).flatMap(l=>l.group);
   assert.equal(new Set(ids).size,29);
  }
 }
 const report=JSON.parse(readFileSync('quick-40k10-report.json'));
 const estimate=report.estimate.writes-7056+cleanup+append-report.measured.sample.receiptRows*40;
 const result={append,cleanup,reads:s.reads,estimate,scope:'storage-only model; excludes new cursor integration and lookup costs'};
 writeFileSync('receipt-pages10.json',JSON.stringify(result));console.log(result);
});
