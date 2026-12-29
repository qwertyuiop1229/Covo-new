import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8').replace(/^\uFEFF/,'');
const files=[...read('../chat-lab/checks/live-check.mjs').split('const schema=')[1].split('.replace(')[0].matchAll(/source\('([\w-]+\.sql)'\)/g)].map(m=>m[1]);
assert.ok(files.length>=12);
const target=new DatabaseSync(':memory:'),remote=new DatabaseSync(':memory:');
for(const file of files)target.exec(read('../chat-lab/'+file));
for(const row of JSON.parse(read('results/schema-prod.json')))remote.exec(row.sql);
if(process.argv.includes('--six')){
 assert.ok(process.argv.includes('--strict'));
 const upgrade=read('../chat-lab/six-upgrade.sql');
 remote.exec(`PRAGMA foreign_keys=ON;
 INSERT INTO users(uid) VALUES('test');
 INSERT INTO rooms VALUES('dm',NULL,1,0);
 INSERT INTO devices VALUES('a','test','first',0),('b','test','second',0);
 INSERT INTO links VALUES('dm','test','b',NULL,2);`);
 const add=id=>remote.prepare("INSERT INTO devices VALUES(?,'test','test',0)").run(id);
 assert.throws(()=>add('c'),/device limit/);
 remote.exec('BEGIN;'+upgrade+'ROLLBACK;');
 assert.throws(()=>add('c'),/device limit/);
 remote.exec('BEGIN;'+upgrade+'COMMIT;');
 for(const id of 'cdef')add(id);
 assert.throws(()=>add('g'),/device limit/);
 remote.exec("INSERT INTO links VALUES('dm','test','c',NULL,3);UPDATE devices SET revoked=1 WHERE id='c'");
 add('g');
 assert.equal(remote.prepare("SELECT joined FROM links WHERE device='b'").get().joined,2);
 assert.equal(remote.prepare("SELECT frozen FROM rooms WHERE id='dm'").get().frozen,1);
 assert.deepEqual(remote.prepare("PRAGMA foreign_key_check").all(),[]);
 console.log('populated schema rollback, retained link, six cap and swap passed');
}
const all=db=>db.prepare("SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all();
const norm=s=>s.replace(/\s+/g,' ').trim();
const existing=new Map(all(remote).map(o=>[o.name,o]));
const missing=[],changed=[];
for(const o of all(target)){
 const prev=existing.get(o.name);
 if(!prev)missing.push(o);
 else if(norm(prev.sql)!==norm(o.sql))changed.push(o);
}
console.log('required tables',all(target).filter(x=>x.type==='table').length,'missing',missing.filter(x=>x.type==='table').length,'changed',changed.map(o=>o.name));
const summary=['# 新環境D1の構造差分','', '本番の定義のみを空のSQLiteに再現。名前と定義を比較。データ内容や移行成功は未確認。','','## 未作成',...missing.map(o=>'- '+o.type+' '+o.name),'','## 定義差（表記差を含む）',...changed.map(o=>'- '+o.type+' '+o.name)];
if(!process.argv.includes('--strict'))writeFileSync(new URL('schema-audit.md',import.meta.url),summary.join('\n')+'\n');
if(process.argv.includes('--strict')){
 assert.equal(missing.length,0);
 for(const o of changed){
  assert.equal(o.type,'table');
  const cols=db=>db.prepare('PRAGMA table_info('+o.name+')').all().map(({cid,...c})=>c).sort((a,b)=>a.name.localeCompare(b.name));
  assert.deepEqual(cols(target),cols(remote));
  if(o.name==='guilds')assert.ok(o.sql.includes('CHECK(length(description)<=240)')&&existing.get(o.name).sql.includes('CHECK(length(description)<=240)'));
 }
}

if(process.argv.includes('--rehearse')){
 const sql=[];
 const columns=(db,t)=>db.prepare('PRAGMA table_info('+t+')').all();
 for(const o of changed){
  if(o.type==='table'){
   const present=columns(remote,o.name).map(c=>c.name);
   for(const col of columns(target,o.name).filter(c=>!present.includes(c.name))){
    assert.ok(['accent','description','likes_version','icon'].includes(col.name)&&col.notnull&&col.dflt_value!=null);
    sql.push('ALTER TABLE '+o.name+' ADD COLUMN '+col.name+' '+col.type+' NOT NULL DEFAULT '+col.dflt_value+(col.name==='description'?' CHECK(length(description)<=240)':''));
   }
  }else{
   assert.ok(['view','trigger','index'].includes(o.type));
   sql.push('DROP '+o.type+' '+o.name);
  }
 }
 for(const kind of ['table','index','view','trigger']){
  for(const o of missing.concat(changed.filter(c=>c.type!=='table')).filter(c=>c.type===kind))sql.push(o.sql);
 }
 remote.exec('BEGIN');
 const migration=sql.join(';\n')+';\n';
 remote.exec(migration);
 assert.deepEqual(remote.prepare('PRAGMA foreign_key_check').all(),[]);
 assert.equal(remote.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
 const sort=items=>items.sort((a,b)=>a.name.localeCompare(b.name));
 for(const item of all(target)){
  const row=all(remote).find(o=>o.name===item.name);
  assert.ok(row,item.name);
  if(item.type==='table'){
   const desc=db=>sort(columns(db,item.name).map(({cid,...rest})=>rest));
   assert.deepEqual(desc(remote),desc(target),item.name);
  }else assert.equal(norm(row.sql),norm(item.sql));
  if(item.type==='view')remote.prepare('SELECT * FROM '+item.name+' LIMIT 0').all();
 }
 remote.exec('ROLLBACK');
 writeFileSync(new URL('results/proposed-upgrade.sql',import.meta.url),'-- Local rehearsal only. Apply as one transaction after checking the source schema.\n'+migration);
 console.log('rollback rehearsal passed',sql.length);
}
