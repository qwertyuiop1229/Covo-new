// Node-only crash harness. The key is injected by the test parent, never stored here.
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
export function journal(file,key,{uid,device,at},room){
 const db=new DatabaseSync(file),scope=JSON.stringify([room,uid,device,at]);
 db.exec(`PRAGMA synchronous=FULL;
  CREATE TABLE IF NOT EXISTS entries(scope TEXT,kind TEXT,id TEXT,value BLOB,PRIMARY KEY(scope,kind,id));`);
 function put(kind,id,data){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  cipher.setAAD(Buffer.from(JSON.stringify([scope,kind,id])));
  const body=Buffer.concat([iv,cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]);
  db.prepare('INSERT OR REPLACE INTO entries VALUES(?,?,?,?)').run(scope,kind,id,body);
 }
 function list(kind){
  return db.prepare('SELECT id,value FROM entries WHERE scope=? AND kind=?').all(scope,kind).map(({id,value})=>{
   const cipher=createDecipheriv('aes-256-gcm',key,value.slice(0,12));
   cipher.setAAD(Buffer.from(JSON.stringify([scope,kind,id])));
   cipher.setAuthTag(value.slice(-16));
   return JSON.parse(Buffer.concat([cipher.update(value.slice(12,-16)),cipher.final()]).toString());
  });
 }
 const del=(kind,id)=>db.prepare('DELETE FROM entries WHERE scope=? AND kind=? AND id=?').run(scope,kind,id);
 const cursor=()=>list('cursor')[0]??0;
 return {
  cursor, list, purge:()=>db.prepare('DELETE FROM entries WHERE scope=?').run(scope),
  queue(event){
   if(event.room!==room)throw Error('room');
   put('out',event.id,event);
  },
  apply(events,interrupt=false){
   db.exec('BEGIN IMMEDIATE');
   try{
    let last=cursor();
    for(const event of events){
     const seq=Array.isArray(event)?event[0]:event.seq;
     if(seq<=last)continue;
     if(Array.isArray(event)){
      const [,id,users]=event;
      for(const actor of users){
       put('seen',actor+':'+id,{actor,target:id});
       if(actor===uid)del('out',uid+':'+id);
      }
     }else{
      if(event.actor===uid)del('out',event.id);
      if(event.kind==='remove'){
       del('post',event.target);
       for(const kind of ['seen','reaction','out'])for(const row of list(kind)){
        if(row.target===event.target)del(kind,row.id??row.actor+':'+row.target);
       }
      }else if(event.wire)put(event.kind,event.id,event);
     }
     last=seq;
    }
    if(interrupt)return; // parent kills the process before the cursor is committed
    put('cursor','last',last);
    db.exec('COMMIT');
   }catch(e){db.exec('ROLLBACK');throw e}
  }
 };
}
