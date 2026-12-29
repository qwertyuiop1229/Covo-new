import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isolated} from '../fixture.mjs';
import {channel} from '../channel.mjs';

const sources=['guild','channel','channel-retention','channel-replies','channel-activity','reaction-mask','channel-receipt-version','channel-receipt-dedup','channel-receipt-delta'];
await isolated(async store=>{
 const direct=readFileSync('direct.sql','utf8');
 const schema=[direct.slice(direct.indexOf('CREATE TABLE handles')),...sources.map(name=>readFileSync(name+'.sql','utf8'))].join('\n');
 const q=(sql,...args)=>store.db.prepare(sql).bind(...args);
 await store.db.batch(schema.replace(/^--.*$/gm,'').split(/;\s*(?=ALTER |CREATE |DROP |$)/).filter(sql=>sql.trim()).map(sql=>q(sql)));
 const members=Array.from({length:30},(_,index)=>'u'+index);
 const devices=(uid,count)=>Array.from({length:count},(_,slot)=>uid+'d'+slot);
 for(const uid of members)await store.db.batch([
  q('INSERT INTO users(uid) VALUES(?)',uid),
  ...devices(uid,2).map(device=>q('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',device,uid,device)),
  q('INSERT INTO handles VALUES(?,?,?)',uid,uid,devices(uid,1)[0]),
  ...devices(uid,2).map((device,slot)=>q('INSERT INTO channel_keys(device,uid,slot,pub,agreement) VALUES(?,?,?,?,?)',device,uid,slot,device,device))
 ]);
 for(const [size,readers,deviceCount] of [[4,4,1],[4,4,2],[12,12,1],[12,12,2],[30,30,1],[30,30,2],[30,4,2]]){
  const room='chn/'+crypto.randomUUID(),owner=members[0],device=devices(owner,1)[0],actor={uid:owner,device,pub:device};
  await store.db.batch([
   q('INSERT INTO servers VALUES(?,?,0)',room,owner),
   q('INSERT INTO rooms VALUES(?,?,1,0)',room,room),
   q("INSERT INTO guilds(id,title) VALUES(?,'benchmark')",room),
   ...members.slice(0,size).map((uid,index)=>q('INSERT INTO members VALUES(?,?,?,1)',room,uid,index===0?'owner':'member'))
  ]);
  const epoch=(await store.run('SELECT epoch FROM rooms WHERE id=?',room))[0].epoch;
  await store.run("INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted) VALUES(?,30,'head',?,?,'body','{}','sig',unixepoch())",room,epoch,device);
  const input={room,cmd:'history',emptyDelta:true,after:30,epoch,since:1,revision:0};
  const get=fields=>channel(store,()=>{},actor,{...input,...fields});
  await store.db.batch(members.slice(0,readers).flatMap(uid=>devices(uid,deviceCount).map(device=>
   q('INSERT INTO channel_seen VALUES(?,?,?,1,1,?,?)',room,uid,device,uid,epoch))));
  for(const changed of [...new Set([1,2,3,4,6,8,10,12,16,readers].filter(n=>n<=readers))].sort((a,b)=>a-b)){
   const snapshot=await get({receiptVersion:null,receiptSize:null});
   assert.equal(snapshot.cursors.length,readers);
   assert.deepEqual(snapshot.receiptSize,[readers*deviceCount,readers]);
   store.reset();
   await get({receiptVersion:snapshot.receiptVersion,receiptDelta:true});
   const unchanged=store.reads;
   const current=members.slice(0,changed);
   await store.db.batch(current.map(uid=>q('UPDATE channel_seen SET seq=seq+1 WHERE room=? AND uid=? AND device=?',room,uid,devices(uid,1)[0])));
   const modes={};
   for(const mode of ['full','delta','auto']){
    const receiptDelta=mode!=='full';
    store.reset();
    const v=await get({receiptVersion:snapshot.receiptVersion,receiptDelta,...(mode==='auto'?{receiptSize:snapshot.receiptSize}:{})});
    assert.equal(v.role,'owner');
    modes[mode]={reads:store.reads,cursors:v.cursors.length,partial:!!v.receiptDelta};
    assert.equal(store.writes,0);
    assert.deepEqual(v.cursors.map(cursor=>cursor.uid).sort(),(v.receiptDelta?current:members.slice(0,readers)).toSorted());
   }
   // The SQLite decision itself has a small read cost. Far from the
   // crossover it should still choose the less expensive projection.
   const {full,delta,auto}=modes;
   if(delta.partial&&Math.abs(delta.reads-full.reads)>5)assert.equal(auto.partial,delta.reads<full.reads);
   assert.ok(auto.reads<=Math.min(full.reads,delta.reads)+6,JSON.stringify({size,readers,deviceCount,changed,...modes}));
   if(size===4&&changed===2){
    const adaptive={receiptVersion:snapshot.receiptVersion,receiptSize:snapshot.receiptSize,receiptDelta:true};
    const refused=await channel(store,()=>{},{...actor,pub:'different-device-proof'},{...input,...adaptive});
    assert.equal(refused.error,'membership');
    await store.run('INSERT INTO team_timeout VALUES(?,?,unixepoch()+120)',room,owner);
    try{
     const limited=await get(adaptive);
     assert.equal(limited.role,'reader');
     assert.ok(limited.remaining>0);
     assert.equal(limited.cursors.length,auto.cursors);
    }finally{await store.run('DELETE FROM team_timeout WHERE server=? AND uid=?',room,owner)}
   }
   console.log(JSON.stringify({size,readers,deviceCount,changed,unchanged,...modes}));
  }
 }
});
