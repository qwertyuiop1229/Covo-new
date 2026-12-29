import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtempSync,rmSync} from 'node:fs';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../../../cloudflare-worker/package.json',import.meta.url))('miniflare');
const base=JSON.parse(readFileSync('before-10a.sql.json','utf8').replace(/^\uFEFF/,''));
const migration=readFileSync('upgrade-10a.sql','utf8').replace(/^--.*$/gm,'').split(/;\s*(?=CREATE |ALTER |DROP |$)/).filter(s=>s.trim());
assert.equal(migration.length,90);
const seed=[
 "INSERT INTO policy VALUES(1,0)",
 "INSERT INTO users(uid) VALUES('a'),('b'),('c')",
 "INSERT INTO devices(id,uid,pub) VALUES('da','a','pa'),('db','b','pb'),('dc','c','pc')",
 "INSERT INTO handles VALUES('a','alpha','da'),('b','bravo','db'),('c','charlie','dc')",
 "INSERT INTO servers(id,owner) VALUES('srv/test','a')",
 "INSERT INTO guilds(id,title) VALUES('srv/test','放課後')",
 "INSERT INTO rooms VALUES('srv/test','srv/test',1,0),('dm',NULL,1,0)",
 "INSERT INTO members VALUES('srv/test','a','owner',1),('srv/test','b','member',1),('srv/test','c','ban',1),('dm','a','owner',1),('dm','b','member',1)",
 "INSERT INTO friends VALUES('dm','a','b','a-b','offer','welcome')",
 "INSERT INTO channel_keys VALUES('da','a',1,'pa','ka',0),('db','b',1,'pb','kb',0),('dc','c',1,'pc','kc',0)",
 "INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted,pinned,reply) VALUES('srv/test',1,'pin',3,'da','encrypted','{}','sig',1,1,''),('srv/test',2,'reply',3,'db','answer','{}','sig',1,0,'pin'),('srv/test',3,'gone',3,'db','','{}','sig',1,0,'')",
 "INSERT INTO events(seq,room,raw_id,actor,epoch,kind,target,wire) VALUES(1,'dm','msg','a',1,'post','','cipher'),(2,'dm','old','a',1,'post','','cipher'),(3,'dm','del','a',1,'remove','old','removed')",
 "INSERT INTO dm_archive VALUES('dm','a',1,1,1,'sealed')"
];
const dir=mkdtempSync(join(tmpdir(),'covo-x-'));
let mf;
async function boot(){
 mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',modules:true,script:'export default {fetch(){return new Response(null,{status:403})}}',compatibilityDate:'2026-01-01',resourcePersistencePath:dir,d1Databases:['LAB','RESTORE']}));
 return mf.getD1Database('LAB')
}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const temp=new DatabaseSync(':memory:');
const original=base.map(o=>o.sql);
for(const q of original)temp.exec(q);
const tables=base.filter(o=>o.type==='table').map(o=>o.name);
const legacy=tables.map(t=>'SELECT '+temp.prepare('PRAGMA table_xinfo('+t+')').all().map(c=>'"'+c.name+'"').join(',')+' FROM '+t+' ORDER BY 1,2');
const fail="INSERT INTO policy VALUES(1,0)";
try{
 let db=await boot();
 const batch=queries=>db.batch(queries.map(q=>db.prepare(q)));
 const digest=async()=>hash((await batch(legacy)).map(r=>r.results));
 await batch([...original,...seed]);
 const baseline=await digest();
 const backup=await batch(legacy); // fixture only, never use as a production backup
 const restore=await mf.getD1Database('RESTORE');
 const recovery=base.filter(x=>x.type==='table').map(x=>restore.prepare(x.sql));
 tables.forEach((t,i)=>{
  const cols=temp.prepare('PRAGMA table_info('+t+')').all().map(x=>x.name);
  for(const row of backup[i].results){
   recovery.push(restore.prepare('INSERT INTO '+t+'('+cols.join(',')+') VALUES('+cols.map(()=>'?').join(',')+')').bind(...cols.map(k=>row[k])));
  }
 });
 recovery.push(...base.filter(x=>x.type!=='table').map(x=>restore.prepare(x.sql)));
 for(const pos of [1,17,55,migration.length]){
  await assert.rejects(batch([...migration.slice(0,pos),fail]),/UNIQUE|constraint/i);
  assert.equal(await digest(),baseline);
  assert.equal(await db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='next_profiles'").first('n'),0);
 }
 console.log('failed migrations rolled back with 21 tables intact');
 const old=db.prepare("SELECT id,body,pinned,reply FROM channel_posts WHERE room='srv/test' ORDER BY seq");
 const before=(await old.all()).results;
 const result=await batch(migration);
 assert.equal(await digest(),baseline);
 assert.deepEqual((await old.all()).results,before);
 console.log('migration rows read/written',result.reduce((n,r)=>n+r.meta.rows_read,0),result.reduce((n,r)=>n+r.meta.rows_written,0));
 await restore.batch(recovery);
 assert.equal(hash((await restore.batch(legacy.map(q=>restore.prepare(q)))).map(r=>r.results)),baseline);
 assert.equal((await restore.prepare('PRAGMA foreign_key_check').all()).results.length,0);
 assert.equal(await restore.prepare("SELECT count(*) n FROM channel_posts").first('n'),3);
 console.log('pre-update logical snapshot restored into separate D1, 21 tables verified');
 const post=(id,newer=false)=>db.prepare("INSERT OR IGNORE INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted,reply"+(newer?',likes_version':'')+") SELECT room,(SELECT MAX(seq)+1 FROM channel_posts WHERE room='srv/test'),?,epoch,device,'cipher','{}','sig',unixepoch(),''"+(newer?',0':'')+" FROM channel_roster WHERE room='srv/test' AND device=? AND role<>'reader'").bind(id,newer?'db':'da').run();
 await Promise.all([post('old-client'),post('new-client',true),post('old-client')]);
 assert.equal((await old.all()).results.length,5);
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_roster WHERE uid='c'").first('n'),0);
 await db.prepare("UPDATE devices SET revoked=1 WHERE id='db'").run();
 assert.equal((await post('invalid',true)).meta.changes,0);
 await mf.dispose();db=await boot();
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_posts").first('n'),5);
 assert.equal(await db.prepare("SELECT wire FROM events WHERE id='old'").first('wire'),'');
 assert.equal(await db.prepare("SELECT body FROM channel_posts WHERE id='gone'").first('body'),'');
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_roster WHERE uid IN ('b','c')").first('n'),0);
 assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length,0);
 // Roll back the application while retaining the upgraded DB. Never restore an
 // old snapshot over writes that arrived after the cutover.
 const preserved=await digest();
 await batch(["UPDATE guilds SET description='keep-after-rollback' WHERE id='srv/test'","INSERT INTO next_alias(room,uid,nickname) VALUES('srv/test','a','保持')"]);
 assert.equal(await digest(),preserved);
 assert.equal((await post('old-after-restart')).meta.changes,1);
 assert.equal((await post('old-after-restart')).meta.changes,0);
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_roster WHERE device='db'").first('n'),0);
 assert.equal(await db.prepare("SELECT nickname FROM next_alias WHERE uid='a'").first('nickname'),'保持');
 assert.equal(await db.prepare("SELECT description FROM guilds WHERE id='srv/test'").first('description'),'keep-after-rollback');
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_posts").first('n'),6);
 assert.equal(await db.prepare("SELECT count(*) n FROM channel_posts WHERE pinned=1 OR reply='pin'").first('n'),2);
 // Prove accidental schema reapplication is atomic even after fresh writes.
 const after=await digest();
 await assert.rejects(batch(migration),/duplicate column/i);
 assert.equal(await digest(),after);
 console.log('old client after commit, new fields and new posts preserved, rerun rejected');
 if(process.argv.includes('--published'))await (await import('./old-worker-check.mjs')).coexist(db);
 console.log('concurrent SQL, duplicate, ban, revocation, persisted restart passed');
}finally{await mf?.dispose();temp.close();rmSync(dir,{recursive:true,force:true})}
