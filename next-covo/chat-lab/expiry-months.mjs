import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {extension,cleanup} from './expiry.mjs';
import assert from 'node:assert/strict';
const dir=mkdtempSync(join(tmpdir(),'covo-ret-')),results=[];
const estimate=process.argv.includes('--estimate');
const full=estimate||process.argv.includes('--full');
const waves=estimate?[0,1,2].map(()=>Array.from({length:2400},(_,i)=>i%10===9?2:1)):full?[...'abc'].map(k=>JSON.parse(readFileSync(`full-40k8-waves-${k}.json`,'utf8'))):null;
const thirty=full||process.argv.includes('--thirty');
const perDay=full?waves.map(w=>w.reduce((sum,n)=>sum+n,2400)):Array(3).fill(thirty?6000:6240);
const batches=Array.from({length:29},(_,n)=>Array.from({length:n+1},(_,k)=>JSON.stringify(
 Array.from({length:29},(_,i)=>'u'+i).filter((_,i)=>i%(n+1)===k))));
const rooms=['red/general','blue/general','green/general'],users=Array.from({length:thirty?29:19},(_,i)=>'u'+i);
const id=(day,i)=>createHash('sha256').update(day+'-'+i).digest('hex').slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
// These synthetic rows exercise the same canonical ID conversion as the D1 lab.
const dayMs=86400000;
const groups=(thirty?[29,15]:[19,10,7]).map(n=>{const a=[];for(let i=0;i<users.length;i+=n)a.push(JSON.stringify(users.slice(i,i+n)));return a});
function measure(delay){
 const file=join(dir,'db'),db=new DatabaseSync(file);
 try{
 db.exec('PRAGMA journal_mode=OFF;PRAGMA synchronous=OFF;'+readFileSync('schema.sql','utf8')+';'+extension.join(';')+';CREATE TABLE policy(id INTEGER PRIMARY KEY,rev INTEGER);INSERT INTO policy VALUES(1,1)');
 for(const room of rooms)db.prepare('INSERT INTO rooms VALUES(?,NULL,1,0)').run(room);
 const put=db.prepare('INSERT INTO events VALUES(?,?,?,?,1,?,?,?,?,?,?)');
 for(const room of rooms)db.prepare('INSERT INTO maintenance(room) VALUES(?)').run(room);
 const seq=[0,0,0],body=Buffer.alloc(384);
 for(let day=1;day<=90;day++){
  db.exec('BEGIN');
  for(let i=0;i<7200;i++){
   const r=i%3,k=Math.floor(i/3),post=id(day,i);
   put.run(++seq[r],rooms[r],Buffer.from(post.replaceAll('-',''),'hex'),thirty?'u29':'u19','post','',body,0,day*dayMs,+(k%50===0));
   for(const actors of full?batches[waves[r][k]-1]:groups[!thirty&&k%10===9?2:k%2])put.run(++seq[r],rooms[r],'batch:',actors,'read',post,'',1,0,0);
  }
  const past=day-7-delay;
  let removed=0;
  if(past>0)for(let r=0;r<3;r++){
   // Apply real cleanup SQL to the blocks intersecting the aging day's rows.
   for(let pos=Math.floor((past-1)*perDay[r]/4096)*4096;pos<past*perDay[r];pos+=4096){
    for(const [i,[sql,args]] of cleanup(rooms[r],pos,(day-delay)*dayMs,seq[r]).entries()){
     let n=0;const values=[];
     const simple=sql.replace(/\?(\d*)/g,(_,index)=>{n=index?Number(index):n+1;values.push(args[n-1]);return '?'});
     const changes=db.prepare(simple).run(...values).changes;
     if(!i)removed+=changes;
    }
   }
  }
  if(past>0)assert.equal(removed,7056);
  db.exec('COMMIT');
  if([7,15,30,45,60,75,90].includes(day)){
   const count=db.prepare("SELECT count(*) n FROM events WHERE typeof(raw_id)='blob' AND wire='' AND length(raw_id)=16").get().n;
   assert.equal(count,Math.max(0,past)*7056);
   const {bytes}=db.prepare('SELECT page_count*page_size AS bytes FROM pragma_page_count,pragma_page_size').get();
   const result={delay,day,bytes,removed};results.push(result);console.log(result);
  }
 }
 }finally{db.close();rmSync(file,{force:true})}
}
try{measure(0);measure(14);writeFileSync(estimate?'expiry-40k8-estimate.json':full?'expiry-40k8.json':thirty?'expiry-40k4-thirty.json':'expiry-40k4.json',JSON.stringify(results,null,2)+'\n')}
finally{rmSync(dir,{recursive:true,force:true})}

