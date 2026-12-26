import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8').replace(/^\uFEFF/,'');
let phase='load';
try{
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync(process.argv[2],'utf8'));
 const schema=()=>db.prepare("SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all();
 const before=schema();
 const expected=JSON.parse(read('results/schema-prod.json')).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 const norm=rows=>rows.map(({name,type,sql})=>[name,type,sql.replace(/\s+/g,' ').trim()]);
 phase='source schema';
 assert.deepEqual(norm(before),norm(expected));
 const quote=x=>'"'+x.replaceAll('"','""')+'"';
 const tables=before.filter(t=>t.type==='table');
 const queries=tables.map(t=>'SELECT '+db.prepare('pragma table_info('+quote(t.name)+')').all().map(c=>quote(c.name)).join(',')+' FROM '+quote(t.name));
 const rows=()=>queries.map(q=>db.prepare(q).all());
 const initial=rows();
 const check=()=>{
  assert.deepEqual(rows(),initial);
  assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok');
  assert.equal(db.prepare('pragma foreign_key_check').all().length,0);
  for(const v of schema().filter(t=>t.type==='view'))db.prepare('SELECT * FROM '+quote(v.name)+' LIMIT 0').all();
 };
 if(tables.length===65){
  phase='post-upgrade';
  check();
  console.log('Snapshot integrity and foreign keys verified after migration:',tables.length,'tables');
  db.close();process.exit(0);
 }
 assert.equal(tables.length,21);
 const sql=read('upgrade-10a.sql');
 phase='rollback';
 db.exec('BEGIN');db.exec(sql);check();db.exec('ROLLBACK');
 assert.deepEqual(schema(),before);check();
 phase='commit';
 db.exec('BEGIN');db.exec(sql);db.exec('COMMIT');check();
 console.log('Snapshot copy only: rollback and commit verified',tables.length,schema().filter(t=>t.type==='table').length,'retained rows',initial.reduce((n,v)=>n+v.length,0));
 db.close();
}catch{console.error('Snapshot rehearsal failed:',phase);process.exitCode=1}
