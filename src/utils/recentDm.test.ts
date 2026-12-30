import assert from 'node:assert/strict';
import test from 'node:test';
import {recentDmUsers,recordDmPost} from './recentDm';

test('recent DM contacts are limited to three visible rooms per account, newest first',()=>{
 const data=new Map<string,string>();
 const old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
 const threads=['a','b','c','d','e'].map(userId=>({id:'dm/'+userId,userId}));
 try {
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
   setItem:(key:string,value:string)=>data.set(key,value),getItem:(key:string)=>data.get(key)
  }});
  for(const [index,thread] of threads.entries())recordDmPost('me',thread.id,index+1);
  recordDmPost('me','dm/b',8);
  recordDmPost('me','dm/b',2);
  assert.deepEqual(recentDmUsers('me',threads),['b','e','d']);
  assert.deepEqual(recentDmUsers('me',threads.filter(t=>t.userId!=='e')),['b','d','c']);
  assert.deepEqual(recentDmUsers('other',threads),['a','b','c']);
  assert.deepEqual(recentDmUsers('me',[]),[]);
  data.set('next-recent-dms/me','broken');
  assert.deepEqual(recentDmUsers('me',threads),['a','b','c']);
 } finally {
  if(old) Object.defineProperty(globalThis,'localStorage',old);
  else Reflect.deleteProperty(globalThis,'localStorage');
 }
});
