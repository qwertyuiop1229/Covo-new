import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const sql=readFileSync('schema.sql','utf8');
const ids=Array.from({length:7200},()=>crypto.randomUUID());
const users=Array.from({length:19},(_,i)=>'u'+i);
const fullReceiptPages=sql.replace("substr(target,1,8)||printf('%02d',(seq-1)%64)",'json_array(target,actor)');
const fullReceiptIndex=fullReceiptPages
 .replace('substr(target,1,8) prefix','target prefix')
 .replace('GROUP BY substr(target,1,8)','GROUP BY target');
assert.notEqual(fullReceiptPages,sql,'receipt page comparison needs a full-ID baseline');
assert.notEqual(fullReceiptIndex,fullReceiptPages,'receipt block comparison needs a full-ID baseline');
function measure(schema){
 const db=new DatabaseSync(':memory:');
 db.exec(schema);
 db.exec("INSERT INTO rooms VALUES('test',NULL,1,0); BEGIN");
 const insert=db.prepare("INSERT INTO events VALUES(?,'test',?,?,1,?,?,?,?)");
 let seq=0;
 for(const [i,id] of ids.entries()){
  insert.run(++seq,id,'sender','post','','x'.repeat(512),0);
  const size=i%10===9?1:i%2===0?19:5;
  for(let j=0;j<19;j+=size)insert.run(++seq,'batch:',JSON.stringify(users.slice(j,j+size)),'read',id,'',1);
 }
 db.exec('COMMIT');
 const size=db.prepare('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size').get().bytes;
 const lookup=db.prepare('SELECT (SELECT sum(length(items)) FROM receipt_pages)+(SELECT sum(length(items)) FROM receipt_blocks) AS bytes').get().bytes;
 db.close();return {seq,size,lookup};
}
const before=measure(fullReceiptIndex),after=measure(sql);
assert.equal(before.seq,after.seq);assert.ok(after.size<before.size);
console.log({before,after});
