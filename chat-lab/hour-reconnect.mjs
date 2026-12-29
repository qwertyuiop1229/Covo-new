import {readFileSync,writeFileSync} from 'node:fs';
import {relay} from './socket.mjs';
import {seed} from './fixture.mjs';
import {install} from './expiry.mjs';
import assert from 'node:assert/strict';
const results=JSON.parse(readFileSync('hour-40k4.json','utf8'));
const clients=Array.from({length:60},(_,i)=>({session:{uid:'u'+i%30,device:'dev'+i,pub:'pub'+i,at:100}}));
const day=86400000;
await relay(clients,results.map(r=>r.room),true,async({store:s,command,open})=>{
 const clock=Date.now();
 for(const [i,{room}] of results.entries()){
  await seed(s,clients.slice(0,30),room,59);
  if(!i)for(const {session:c} of clients.slice(30))await s.run('INSERT INTO devices(id,uid,pub) VALUES(?,?,?)',c.device,c.uid,c.pub);
  await s.run('INSERT INTO servers VALUES(?,?,0)',room,'u0');
  await s.run('UPDATE rooms SET server=? WHERE id=?',room,room);
  await install(s,room);
 }
 async function populate(d){
  for(const {count,room} of results){
   const events=count*2+Math.floor(count/2);
   await s.run(`WITH RECURSIVE series(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM series WHERE i<?1),
   combinations AS (SELECT i,k,printf('%08x-1234-4321-8123-%012d',i,i+?2) mid FROM series CROSS JOIN
    (SELECT 0 k UNION ALL SELECT 1 UNION ALL SELECT 2) WHERE k<2 OR i%2=0)
   INSERT INTO events SELECT row_number() OVER(ORDER BY i,k)+?3,?4,CASE WHEN k=0 THEN mid ELSE 'batch:' END,
   CASE WHEN k=0 THEN 'u0' ELSE '["u1"]' END,59,CASE WHEN k=0 THEN 'post' ELSE 'read' END,
   CASE WHEN k=0 THEN '' ELSE mid END,CASE WHEN k=0 THEN 'sample' ELSE '' END,k>0,?5,k=0 AND i%50=1 FROM combinations`,
   count,d*count,d*events,room,clock+day*d);
  }
 }
 const start=[];
 for(const {room} of results){
  const peers=await Promise.all(clients.map((_,i)=>open(i,room)));
  start.push(await command(room,'metrics'));
  for(const p of peers)p.ws.terminate();
 }
 await populate(0);
 const end=[];
 for(const {room,count} of results){
  const peers=await Promise.all(clients.map((_,i)=>open(i,room,2*count+Math.floor(count/2))));
  for(const p of peers)assert.equal(p.events.length,0);
  end.push(await command(room,'metrics'));
 }
 console.log({start,end});
 writeFileSync('hour-40k4-reconnect.json',JSON.stringify({start,end},null,2));
});