// Local SQLite growth experiment. Same synthetic identifiers and ciphertext sizes.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
const dir=mkdtempSync(join(tmpdir(),'chat-growth-'));
const sql=readFileSync('schema.sql','utf8'),results=[];
const readers=Array.from({length:20},(_,i)=>'u'+i);
const receipts=[19,10,7].map(n=>{
 const chunks=[];
 for(let i=0;i<19;i+=n)chunks.push(JSON.stringify(readers.slice(i,Math.min(19,i+n))));
 return chunks;
});
function run(binary){
 const db=new DatabaseSync(join(dir,'growth.db'));
 try{
 db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;'+sql);
 const insert=db.prepare('INSERT INTO events VALUES(?,?,?,?,1,?,?,?,?)');
 const payload=binary?Buffer.alloc(384):Buffer.alloc(384).toString('base64url');
 const rooms=['red/general','blue/general','green/general'];
 for(const room of rooms)db.prepare('INSERT INTO rooms VALUES(?,NULL,1,0)').run(room);
 const seq=[0,0,0];
 for(let day=1;day<=90;day++){
  db.exec('BEGIN');
  for(let i=0;i<7200;i++){
   const r=i%3,room=rooms[r],k=Math.floor(i/3);
   const id=createHash('sha256').update(day+'-'+i).digest('hex').slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
   insert.run(++seq[r],room,id,'u19','post','',payload,0);
   for(const actors of receipts[k%10===9?2:k%2])insert.run(++seq[r],room,'batch:',actors,'read',id,'',1);
  }
  db.exec('COMMIT');
  const bytes=db.prepare('SELECT page_count*page_size AS size FROM pragma_page_count,pragma_page_size').get().size;
  const first=bytes>=500e6&&!results.some(x=>x.binary===binary&&x.bytes>=500e6);
  if(first||[1,15,30,45,60,75,90].includes(day)){
   const result={binary,day,posts:day*7200,events:seq.reduce((a,b)=>a+b),bytes};
   results.push(result);console.log(result);
  }
 }
 }finally{db.close();rmSync(join(dir,'growth.db'),{force:true})}
}
try{run(false);run(true);writeFileSync('months-40j.json',JSON.stringify(results,null,2)+'\n')}
finally{rmSync(dir,{recursive:true,force:true})}
