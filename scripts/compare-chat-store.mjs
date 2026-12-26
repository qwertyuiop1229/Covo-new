import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {Miniflare,convertV4MiniflareOptions}=createRequire(new URL('../cloudflare-worker/package.json',import.meta.url))('miniflare');
// This isolated fixture uses synthetic identities, never deploy it.
// Only the room object may change access or deliver notices in this model.
const relay = `
export default {
  fetch(req,env) { return env.RELAY.get(env.RELAY.idFromName("room")).fetch(req); }
};
export class Room {
  constructor(ctx,env) { this.ctx=ctx; this.db=env.DB; }
  webSocketClose(ws){ws.close();}
  async fetch(req) {
    return this.ctx.blockConcurrencyWhile(async()=>{
      const path=new URL(req.url).pathname;
      if(path.startsWith('/open/')) {
        const id=Number(path.slice(6));
        const a=await this.db.prepare('SELECT 1 FROM users u JOIN devices d ON d.uid=u.id JOIN members m ON m.uid=u.id JOIN rooms r ON r.id=m.room WHERE m.room=120 AND d.id=? AND m.allowed=1 AND u.blocked=0 AND u.cutoff<100 AND r.suspended=0 AND r.epoch=1 AND d.revoked=0').bind(id).first();
        if(!a)return new Response(null,{status:403});
        const [client,server]=Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(server,[String(id)]);
        return new Response(null,{status:101,webSocket:client});
      }
      if(path==='/exclude') {
        await this.db.prepare('UPDATE members SET allowed=0 WHERE uid=2 AND room=120').run();
        return Response.json(true);
      }
      const [event,targets]=await this.db.batch([
        this.db.prepare('SELECT id FROM posts WHERE id=? AND room=120').bind(Number(path.slice(1))),
        this.db.prepare('SELECT d.id FROM devices d JOIN members m ON d.uid=m.uid JOIN users u ON u.id=m.uid JOIN rooms r ON r.id=m.room WHERE m.room=120 AND r.suspended=0 AND r.epoch=1 AND d.revoked=0 AND u.blocked=0 AND u.cutoff<100 AND m.allowed=1')
      ]);
      if(!event.results.length)return new Response(null,{status:404});
      const allowed=new Set(targets.results.map(t=>String(t.id)));
      let count=0;
      for(const ws of this.ctx.getWebSockets()){
        const id=this.ctx.getTags(ws)[0];
        if(!allowed.has(id)) { ws.close(1008,'access'); continue; }
        if(id!=='1'){ ws.send(String(event.results[0].id)); count++; }
      }
      return Response.json({count,extraRead:event.meta.rows_read+targets.meta.rows_read});
    });
  }
}`;
const mf=new Miniflare(convertV4MiniflareOptions({cf:false,host:'127.0.0.1',modules:true,compatibilityDate:'2026-11-01',script:relay,durableObjects:{RELAY:{className:'Room',useSQLite:true}},d1Databases:['DB']}));
try {
  const d=await mf.getD1Database('DB');
  // Synthetic data only. Local D1 binding, no deployed resources or account credentials.
  const stmt=(sql,...args)=>args.length?d.prepare(sql).bind(...args):d.prepare(sql);
  const run=(...args)=>stmt(...args).run();
  const sum=rs=>rs.reduce(([r,w],{meta:m})=>[r+m.rows_read,w+m.rows_written],[0,0]);
  await d.batch([
    'CREATE TABLE rooms(id INTEGER PRIMARY KEY, epoch INT, suspended INT)',
    'CREATE TABLE users(id INTEGER PRIMARY KEY, blocked INT, cutoff INT)',
    'CREATE TABLE devices(id INTEGER PRIMARY KEY, uid INT, revoked INT)',
    'CREATE INDEX byUser ON devices(uid,revoked)',
    'CREATE TABLE members(room INT,uid INT,allowed INT,PRIMARY KEY(room,uid)) WITHOUT ROWID',
    'CREATE TABLE posts(id INTEGER PRIMARY KEY,room INT, sender INT, nonce TEXT UNIQUE, wire BLOB)',
    'CREATE INDEX byRoom ON posts(room,id)',
    'CREATE TABLE marks(post INT,uid INT,PRIMARY KEY(post,uid)) WITHOUT ROWID',
    'CREATE INDEX byReader ON marks(uid,post)',
    'CREATE TABLE spans(room INT,uid INT,first INT,last INT,PRIMARY KEY(room,uid,first)) WITHOUT ROWID',
    'CREATE INDEX byOwner ON spans(uid,room)',
  ].map(q=>stmt(q)));
  // 1000 unrelated accounts to expose accidental full scans.
  await run('WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<1000) INSERT INTO users SELECT i,0,0 FROM ids');
  await run('INSERT INTO devices SELECT id,id,0 FROM users');
  const grant = 'SELECT 1 FROM users u JOIN devices d ON d.uid=u.id JOIN members m ON m.uid=u.id JOIN rooms r ON m.room=r.id WHERE d.id=? AND u.id=? AND r.id=? AND r.epoch=? AND r.suspended=0 AND u.blocked=0 AND u.cutoff<? AND d.revoked=0 AND m.allowed=1';
  const send=(room,nonce,dev=1,uid=1,epoch=1)=>stmt('INSERT INTO posts(room,sender,nonce,wire) SELECT ?,?,?,zeroblob(512) WHERE EXISTS ('+grant+') ON CONFLICT(nonce) DO NOTHING',room,uid,nonce,dev,uid,room,epoch,100);
  const targets=room=>stmt('SELECT m.uid,d.id FROM members m JOIN users u ON u.id=m.uid JOIN devices d ON d.uid=m.uid WHERE m.room=? AND m.allowed=1 AND u.blocked=0 AND d.revoked=0',room);
  const mark=(room,uid,post)=>stmt('INSERT OR IGNORE INTO marks SELECT p.id,? FROM posts p WHERE p.room=? AND p.id=? AND p.sender<>? AND EXISTS ('+grant+')',uid,room,post,uid,uid,uid,room,1,100);
  // Lower-bound DM storage: check both grants and mutual blocks, store one
  // opaque envelope. Does not model ratchet setup, key directory or push.
  await run('CREATE TABLE blocks(uid INT,peer INT,PRIMARY KEY(uid,peer)) WITHOUT ROWID');
  await run('INSERT INTO rooms VALUES(42,1,0)');
  await run('INSERT INTO members VALUES(42,1,1),(42,2,1)');
  const dm=nonce=>stmt('INSERT INTO posts(room,sender,nonce,wire) SELECT 42,1,?,zeroblob(512) WHERE EXISTS ('+grant+
    ') AND EXISTS ('+grant+') AND NOT EXISTS(SELECT 1 FROM blocks WHERE (uid=1 AND peer=2) OR (uid=2 AND peer=1))',
    nonce,1,1,42,1,100,2,2,42,1,100);
  const sent=await dm('dm').run();
  const seen=await mark(42,2,sent.meta.last_row_id).run();
  assert.equal(seen.meta.changes,1);
  console.log({dm:sum([sent,seen])});
  for(const [u,v] of [[1,2],[2,1]]) {
    await run('INSERT INTO blocks VALUES(?,?)',u,v);
    assert.equal((await dm('blocked').run()).meta.changes,0);
    await run('DELETE FROM blocks');
  }
  const scenarios=[];
  for (const copies of [1,2]) {
    if (copies===2) await run('INSERT INTO devices SELECT 1000+id,id,0 FROM users');
    for(const n of [2,10,20,30]){
      const room=n+100*copies;
      await run('INSERT INTO rooms VALUES(?,1,0)',room);
      await run('INSERT INTO members SELECT ?,id,1 FROM users WHERE id<=?',room,n);
      const readers=Array.from({length:n-1},(_,i)=>i+2);
      const publish=await d.batch([send(room,String(room)),targets(room)]);
      assert.equal(publish[1].results.length,n*copies);
      const id=publish[0].meta.last_row_id;
      const receipt=await d.batch(readers.map(u=>mark(room,u,id)));
      assert.equal(receipt.filter(x=>x.meta.changes===1).length,n-1);
      const duplicate=await d.batch(readers.map(u=>mark(room,u,id)));
      assert.equal(sum(duplicate)[1],0);
      const [r,w]=sum([...publish,...receipt]);
      const daily=Math.floor(Math.min(5e6/r,1e5/w,1e5/n));
      scenarios.push({n,copies,publish:sum(publish),receipt:sum(receipt),duplicate:sum(duplicate),r,w,daily});
    }
  }
  console.table(scenarios);
  // Compare identical all-read groups of 20 consecutive posts with one unread hole.
  const room=120;
  const posts=await d.batch(Array.from({length:20},(_,i)=>send(room,'many'+i)));
  const ids=posts.map(x=>x.meta.last_row_id);
  const direct=await d.batch(ids.filter((_,i)=>i!==9).map(id=>mark(room,2,id)));
  const spans=await d.batch([[0,8],[10,19]].map(([a,b])=>stmt(
    'INSERT INTO spans SELECT ?,?,?,? WHERE EXISTS ('+grant+') AND (SELECT count(*) FROM posts WHERE room=? AND id BETWEEN ? AND ? AND sender<>?)=?',
    room,2,ids[a],ids[b],2,2,room,1,100,room,ids[a],ids[b],2,b-a+1)));
  const allMarks = await d.batch(readersForRoom().flatMap(uid => ids.filter((_,i)=>i!==9).map(id=>mark(room,uid,id))));
  function readersForRoom(){ return Array.from({length:18},(_,i)=>i+3); }
  const rangeRows=await d.batch(readersForRoom().flatMap(uid=>[[0,8],[10,19]].map(([a,b])=>stmt(
    'INSERT INTO spans SELECT ?,?,?,? WHERE EXISTS ('+grant+') AND (SELECT count(*) FROM posts WHERE room=? AND id BETWEEN ? AND ? AND sender<>?)=?',
    room,uid,ids[a],ids[b],uid,uid,room,1,100,room,ids[a],ids[b],uid,b-a+1))));
  for(const id of ids){
    const count=await stmt('SELECT count(*) AS n FROM spans WHERE room=? AND first<=? AND last>=?',room,id,id).first('n');
    const exact=await stmt('SELECT count(*) AS n FROM marks WHERE post=?',id).first('n');
    assert.equal(count,exact);
    assert.equal(count,id===ids[9]?0:19);
  }
  console.log({allMarks:sum([...direct,...allMarks]),allRanges:sum([...spans,...rangeRows])});
  const actual=await d.prepare('SELECT p.id FROM posts p JOIN spans s ON p.room=s.room AND p.id BETWEEN s.first AND s.last WHERE s.room=120 AND s.uid=2 ORDER BY p.id').all();
  assert.deepEqual(actual.results.map(x=>x.id),ids.filter((_,i)=>i!==9));
  console.log({single:sum(direct),spans:sum(spans)});
  // Indexed delta vs scan and empty reconnect, with unrelated history.
  await run("WITH RECURSIVE ids(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM ids WHERE i<3000) INSERT INTO posts(room,sender,nonce,wire) SELECT 102,1,'noise'||i,zeroblob(512) FROM ids");
  const delta=async (cursor,mode='')=>stmt('SELECT id,wire FROM posts '+mode+' WHERE room=? AND id>? AND EXISTS ('+grant+') ORDER BY id LIMIT 20',room,cursor,2,2,room,1,100).all();
  console.log({delta:sum([await delta(ids[16])]),scan:sum([await delta(ids[16],'NOT INDEXED')]),empty:sum([await delta(ids[19])]),bytes:(await run('SELECT 1')).meta.size_after});
  for(const [key,on,off] of [
    ['role','UPDATE members SET allowed=0 WHERE room=120 AND uid=2','UPDATE members SET allowed=1 WHERE room=120 AND uid=2'],
    ['device','UPDATE devices SET revoked=1 WHERE id=2','UPDATE devices SET revoked=0 WHERE id=2'],
    ['cutoff','UPDATE users SET cutoff=100 WHERE id=2','UPDATE users SET cutoff=0 WHERE id=2'],
    ['epoch','UPDATE rooms SET epoch=2 WHERE id=120','UPDATE rooms SET epoch=1 WHERE id=120'],
    ['suspend','UPDATE rooms SET suspended=1 WHERE id=120','UPDATE rooms SET suspended=0 WHERE id=120'],
  ]){
    await run(on);
    assert.equal((await send(room,key,2,2).run()).meta.changes,0);
    assert.equal((await mark(room,2,ids[9]).run()).meta.changes,0);
    assert.equal((await delta(ids[16])).results.length,0);
    await run(off);
    assert.equal((await delta(ids[16])).results.length,3);
  }
  const race=await Promise.all(Array.from({length:12},()=>send(room,'retry').run()));
  assert.equal(race.reduce((s,r)=>s+r.meta.changes,0),1);
  await assert.rejects(d.batch([send(room,'rollback'),stmt('INSERT INTO rooms VALUES(120,1,0)')]));
  assert.equal(await stmt("SELECT count(*) AS n FROM posts WHERE nonce='rollback'").first('n'),0);
  console.log('grant, duplicate, gap and rollback checks passed');
  const dispatch=path=>mf.dispatchFetch('http://localhost/'+path);
  const connect=id=>mf.dispatchFetch('http://localhost/open/'+id,{headers:{Upgrade:'websocket'}});
  const clients=await Promise.all(Array.from({length:40},(_,i)=>connect(i<20?i+1:i+981)));
  const received=clients.map(()=>[]);
  clients.forEach(({webSocket:ws},i)=>{
    assert.ok(ws); ws.accept();
    ws.addEventListener('message',e=>received[i].push(Number(e.data)));
    if(i===1||i===21)ws.addEventListener('close',()=>ws.close());
  });
  const once=async id=>{
    const {meta}=await send(room,id).run();
    return meta.last_row_id;
  };
  const first=await once('online');
  const firstDelivery=await (await dispatch(first)).json();
  assert.equal(firstDelivery.count,39);
  const gap=await once('missed');
  const last=await once('back');
  await dispatch(last);
  const catchup=await delta(first);
  assert.deepEqual(catchup.results.map(p=>p.id),[gap,last]);
  await dispatch('exclude');
  const denied=await connect(2);
  assert.equal(denied.status,403);
  const after=await once('after');
  const next=await (await dispatch(after)).json();
  assert.equal(next.count,37);
  assert.equal((await delta(first)).results.length,0);
  for(let i=0;i<100 && received.some((a,j)=>a.length<(j===0?0:j===1||j===21?2:3));i++)await new Promise(r=>setTimeout(r,10));
  for(const [i,events] of received.entries()){
    assert.deepEqual(events,i===0?[]:i===1||i===21?[first,last]:[first,last,after]);
    if(i!==1&&i!==21)clients[i].webSocket.close(1000);
  }
  console.log({firstDelivery,next,catchup:sum([catchup])});
} finally {await mf.dispose()}

