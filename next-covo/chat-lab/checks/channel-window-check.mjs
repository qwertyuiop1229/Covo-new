import {mock} from 'node:test';
import assert from 'node:assert/strict';
import {changes} from '../channel-window.mjs';
mock.timers.enable({apis:['setTimeout','Date'],now:1});
try{
 let received=0;
 const client=changes(f=>f(),()=>{received++},Date.now);
 client.marked(60);
 for(let i=0;i<60;i++){client.changed();mock.timers.tick(10)}
 assert.equal(received,0);
 mock.timers.tick(150);assert.equal(received,1);
 mock.timers.tick(64000);assert.equal(received,1);
 client.marked(60);client.changed();client.marked(60);
 mock.timers.tick(32000);assert.equal(received,1);
 client.marked(60);client.changed();client.reset();mock.timers.tick(32000);
 assert.equal(received,1);
 client.marked(4);client.changed();assert.equal(received,2);
 let messages=0,sends=0;
 const clients=Array.from({length:60},()=>{
  const next=changes(f=>f(),()=>{messages++;next.marked(60)},Date.now);
  return next;
 });
 for(let i=0;i<7200;i++){
  clients.forEach((c,j)=>{if(i%60===j){c.marked(60);sends++}else if(i%240===0)c.changed()});
  mock.timers.tick(500);
 }
 mock.timers.tick(32001);
 console.log({sends,messages});
 assert.ok(messages<=1800);
}finally{mock.timers.reset()}
