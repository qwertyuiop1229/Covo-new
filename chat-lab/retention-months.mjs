import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {setup,sweep,week} from './retention.mjs';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'covo-ret-')),results=[];
const rooms=['red/general','blue/general','green/general'],users=Array.from({length:19},(_,i)=>'u'+i);
const id=(day,i)=>createHash('sha256').update(day+'-'+i).digest('hex').slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
const dayMs=86400000;
const groups=[19,10,7].map(n=>{const a=[];for(let i=0;i<19;i+=n)a.push(JSON.stringify(users.slice(i,i+n)));return a});
function measure(delay){
 const file=join(dir,'db'),db=new DatabaseSync(file);
 try{
 db.exec('PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;'+readFileSync('schema.sql','utf8')+';'+setup+';CREATE TABLE policy(id INTEGER PRIMARY KEY,rev INTEGER);INSERT INTO policy VALUES(1,1)');
 for(const room of rooms)db.prepare('INSERT INTO rooms VALUES(?,NULL,1,0)').run(room);
 const put=db.prepare('INSERT INTO events VALUES(?,?,?,?,1,?,?,?,?,?)'),drop=db.prepare(sweep);
 const seq=[0,0,0],body=Buffer.alloc(384);
 for(let day=1;day<=90;day++){
  db.exec('BEGIN');
  for(let i=0;i<7200;i++){
   const r=i%3,k=Math.floor(i/3),post=id(day,i);
   put.run(++seq[r],rooms[r],post,'u19','post','',body,0,day*dayMs);
   for(const actors of groups[k%10===9?2:k%2])put.run(++seq[r],rooms[r],'batch:',actors,'read',post,'',1,0);
  }
  const past=day-7-delay;
  let removed=0;
  if(past>0)for(let r=0;r<3;r++)for(let k=0;k<2400;k+=300){
   const lo=(past-1)*6240+k*2.6+1;
   // Simulated unanimous eligibility. Protect one pin and one reply source per 100 posts.
   const ids=Array.from({length:300},(_,j)=>j+k).filter(x=>x%100>=2).map(x=>id(past,x*3+r));
   removed+=drop.run({'?1':JSON.stringify(ids),'?2':rooms[r],'?3':lo,'?4':lo+779,'?5':seq[r],'?6':1,'?7':day*dayMs-week}).changes;
  }
  if(past>0)assert.equal(removed,3*(6240-24*5));
  db.exec('COMMIT');
  if([7,15,30,45,60,75,90].includes(day)){
   const {bytes}=db.prepare('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size').get();
   const result={delay,day,bytes,removed};results.push(result);console.log(result);
  }
 }
 }finally{db.close();rmSync(file,{force:true})}
}
try{measure(0);measure(14);writeFileSync('retention-40k.json',JSON.stringify(results,null,2)+'\n')}
finally{rmSync(dir,{recursive:true,force:true})}

