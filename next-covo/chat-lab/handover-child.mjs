// Crash-test coordinator. The parent represents the remote DB and devices.
import {DatabaseSync} from 'node:sqlite';
import {serialize,deserialize} from 'node:v8';
const db=new DatabaseSync(process.argv[2]);
db.exec('PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS staged(id INTEGER PRIMARY KEY,packet BLOB)');
function step(label,packet){process.send({label,packet})}
process.on('message',({op,packet})=>{
 if(op==='prepare'){
  db.exec('BEGIN IMMEDIATE');
  db.prepare('INSERT INTO staged VALUES(1,?)').run(serialize(packet));
  step('writing');
 }else if(op==='commit'){
  db.exec('COMMIT');step('durable');
 }else if(op==='resume'){
  const row=db.prepare('SELECT packet FROM staged WHERE id=1').get();
  if(!row)return step('empty');
  step('swap',deserialize(row.packet));
 }else if(op==='publish'){
  step('activate',deserialize(db.prepare('SELECT packet FROM staged WHERE id=1').get().packet));
 }
});
