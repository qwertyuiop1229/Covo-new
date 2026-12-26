import {arrival,busy,receiptInterval} from './channel-traffic.mjs';
import assert from 'node:assert/strict';
import {delivery} from './channel-push.mjs';
export async function measure({store,room,a,extra,packet,api,full}){
 // Fill a separate load interval with equal-sized synthetic envelopes.
 // Measure query plans and payload sizes, not 7200 distinct signatures.
 const n=7200,devices=full.roster.length;
 const base=full.last+1;
 let writes=0;
 for(let i=0;i<n;i+=100){
  const r=await store.db.prepare(`WITH RECURSIVE series(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM series WHERE x<100)
   INSERT INTO channel_posts(room,seq,id,epoch,device,body,boxes,sig,posted)
   SELECT ?1,?2+x,lower(hex(randomblob(16))),?3,?4,?5,?6,?7,unixepoch() FROM series`)
   .bind(room,base+i,packet.epoch,packet.device,packet.body,JSON.stringify(packet.boxes),packet.sig).run();
  writes+=r.meta.rows_written;
 }
 await store.run('INSERT OR REPLACE INTO channel_seen SELECT room,r.uid,r.device,since,?,h.name,epoch FROM channel_roster r JOIN handles h ON r.uid=h.uid WHERE room=?',base+n-1,room);
 const page=async(size)=>{
  store.reset();
  const r=await api(extra,'history',{since:1,epoch:full.epoch,after:base+n-size});
  assert.equal(r.page.length,size);
  return {reads:store.reads,bytes:JSON.stringify(r).length};
 };
 const single=await page(1),bulk=await page(60);
 const since=full.since;
 const second=await a.seal(full,'あ'.repeat(2000));
 store.reset();
 await api(a,'publish',{post:second,epoch:full.epoch,since,after:base+n});
 const publish=store.reads;
 store.reset();
 await api(extra,'history',{since:1,epoch:full.epoch,after:base+n,seen:base+n});
 const seenReads=store.reads-single.reads;
 const seenWrites=store.writes;
 console.log('read cursor cost',seenReads,seenWrites);
 // Run the serving code with a virtual clock. No WAN or browser latency in this test.
 const {boxes,...row}=packet;
 const event={valid:true,room,boxes,row:{...row,pub:a.s.pub,name:'user0',seq:base+1,pinned:0},revision:full.revision};
 const sample={roster:full.roster};
 for(const now of [100,600,1100])arrival(sample,now);
 const interval=receiptInterval(sample,1100);
 if(devices===180)assert.equal(interval,120000);
 const slots=full.roster.map(r=>({...r,room,epoch:full.epoch,until:240000}));
 assert.deepEqual(delivery({...slots[0],device:'retired'},event,0),{room,resync:true});
 assert.equal(delivery({...slots[0],room:null},event,0),null);
 assert.ok(delivery({...slots[0],epoch:0},event,0).resync);
 assert.equal(await extra.open(delivery(slots.find(r=>r.device===extra.s.device),event,0).row),'あ'.repeat(2000));
 for(const senders of (devices===180?[1,2,6,30,60,180]:[1,2,6,60])){
  const seats=structuredClone(slots);
  const accounts=new Map();
  for(const seat of seats){
   if(!accounts.has(seat.uid))accounts.set(seat.uid,[]);
   accounts.get(seat.uid).push(seat);
  }
  let fetches=0,pushed=0,bytes=0;
  for(let i=0;i<n;i++){
   event.row.seq=base+i+1;
   const now=i*500;
   // Successful visible reads only. No publisher or reader extends an idle socket.
   if(devices===180&&i%(interval/500)===5)for(const list of accounts.values()){
    list[Math.floor(i*500/interval)%list.length].until=now+240000;
   }
   for(let d=0;d<devices;d++){
    const seat=seats[d];
    if(i%senders===d){seat.until=now+240000;continue}
    const msg=delivery(seat,event,now);
    if(msg.resync){fetches++;seat.until=now+240000;continue}
    assert.equal(msg.row.box,boxes[seat.device]);
    assert.ok(!msg.row.boxes);
    bytes+=Buffer.byteLength(JSON.stringify(msg));pushed++;
   }
  }
  assert.equal(pushed+fetches,n*(devices-1));
  if(devices===180){
   // One room, one visible primary per person, other replicas consume its receipts.
   // Budget one cursor sync every two minutes for each sender, and one reconnect.
   const ack=30*Math.ceil(3600000/interval),setup=devices*7,renew=fetches+devices;
   const workers=setup+n+renew+ack+devices*5;
   // Verified account: secondary channel reads include its parent and the reviewer.
   // The first device needs its application and reviewer, plus generation for delivery.
   // Keep the original upper envelope for auth, independent of which devices post.
   const previous=3*n+n+3*(setup+renew)+4*ack+devices*5*4;
   // Reconnect assumptions: watch/list/guild/pull/dmAction. Two reads for
   // a primary, three for a linked device with a signed parent certificate.
   const reconnectSavings=5*150+5*30*2;
   const firestore=previous-reconnectSavings;
   // Separate scenarios, not guaranteed savings. No certificate discount
   // for enrollment. Count one generation read per simultaneous minute.
   const wave=firestore-ack+ack/30;
   const primaryWave=wave-Math.floor(n*Math.min(30,senders)/senders);
   // One typing event per post is possible for many alternating senders,
   // but a single client is throttled to one event per five seconds.
   const typed=firestore+Math.min(n,720*senders)*3;
   // Separate estimate for short drafts cancelled before the fallback.
   // Budget three cold starts per sender, plus the first draft of a sole
   // publisher who cannot observe a burst from other people.
   const quick=firestore+3*(senders===1?720:3*senders);
   const fallback=firestore+3*((devices-senders)*14-fetches);
   const returning=firestore-3*setup;
   const d1=(publish+3+seenReads)*n+(single.reads+seenReads)*renew+devices*550+single.reads*30*senders+ack*(seenReads+30);
   const written=writes+seenWrites*(n+renew+ack);
   console.log('180 model',JSON.stringify({senders,pushed,fetches,bytes,writes,publish,single,seenReads,d1,written,workers,previous,firestore,wave,primaryWave,quick,typed,fallback,returning}));
   continue;
  }
  const enrollment=devices*6+59; // pool, joins, recovery, refill and coordinating commits
  const workers=enrollment+n+fetches+devices*5+devices; // include one trailing acknowledgement per device
  const d1=(publish+3+seenReads)*n+(single.reads+seenReads)*fetches+devices*500+devices*50+single.reads*30*senders;
  // One active reviewer. The second-device read rechecks the parent and reviewer.
  const firestore=Math.ceil(2.5*n+n+2.5*enrollment+2.5*fetches+3.5*devices*5+devices*4);
  const primaryOnly=firestore-n*0.5+Math.ceil(fetches/118),linkedOnly=firestore+n*0.5+Math.ceil(fetches/118);
  const reconnectAll=linkedOnly+devices*5*5;
  const intermittent=reconnectAll+59*59*4; // up to one extra ack/minute per receiver, heavy room
  assert.ok(intermittent<50000);
  console.log('stream',JSON.stringify({senders,n,pushed,fetches,bytes,writes,writesWithSeen:writes+seenWrites*(n+fetches+devices),publish,single,bulk,d1,workers,firestore,primaryOnly,linkedOnly,reconnectAll,intermittent}));
  assert.ok(d1<5000000&&writes+seenWrites*(n+fetches+devices)<100000&&workers<100000&&firestore<50000);
 }
}
