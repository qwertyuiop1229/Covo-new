import {isolated} from '../fixture.mjs';
import {retireDevice} from '../retire-linked.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
await isolated(async store=>{
 const run=(...args)=>store.run(...args);
 const schema=readFileSync('direct.sql','utf8');
 for(const sql of (schema.slice(schema.indexOf('CREATE TABLE handles'))+'\n'+readFileSync('direct-freeze.sql','utf8')).split(/;\s*(?=ALTER |CREATE |DROP |$)/).filter(x=>x.trim()))await run(sql);
 await run('CREATE TABLE channel_keys(device TEXT,uid TEXT,retired INTEGER,slot INTEGER)');
 await run("INSERT INTO users(uid) VALUES('a'),('b')");
 await run("INSERT INTO devices VALUES('aa','a','x',0),('bb','b','y',0),('cc','a','z',0)");
 await run("INSERT INTO handles VALUES('a','a','aa'),('b','b','bb')");
 for(const room of ['pending','joined','both']){
  await run('INSERT INTO rooms VALUES(?,NULL,1,1)',room);
  await run("INSERT INTO members VALUES(?,'a','member',1),(?,'b','member',1)",room,room);
  const roster=[{uid:'a',device:'aa'},{uid:'b',device:'bb'}];
  if(room!=='pending')roster.push({uid:'a',device:'cc'});
  await run("INSERT INTO friends VALUES(?,'a','b',?,NULL,?)",room,room,JSON.stringify({event:{roster}}));
  await run("INSERT INTO links VALUES(?,'a','cc',NULL,?)",room,room==='joined'?1:null);
 }
 await retireDevice(store.db,'a','cc');
 await retireDevice(store.db,'a','cc');
 assert.deepEqual(await run('SELECT id FROM rooms WHERE frozen=0'),[{id:'pending'}]);
 assert.equal((await run('SELECT * FROM links')).length,0);
 console.log('abandoned pending join released, committed roster remains frozen until rotation');
});
