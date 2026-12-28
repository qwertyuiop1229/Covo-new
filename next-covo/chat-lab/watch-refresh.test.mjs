import assert from 'node:assert/strict';
import test from 'node:test';
import {queueWatchRefresh} from './watch-refresh.mjs';

test('pending room hints merge without merging across directory and delta events',async()=>{
 const jobs=[],updates=[];
 const notify=queueWatchRefresh(job=>jobs.push(job),rooms=>updates.push([...rooms]));
 const delta={room:'chn/a',page:[1]};
 for(const hint of ['dm/a','edit/chn/a','dm/a',null,'dm/a',delta,'dm/a'])notify(new Set([hint]));
 assert.equal(jobs.length,5);
 for(const job of jobs)await job();
 assert.deepEqual(updates,[['dm/a','edit/chn/a'],[null],['dm/a'],[delta],['dm/a']]);
});

test('a new hint during a fetch schedules another refresh',async()=>{
 const jobs=[],updates=[];
 const fetching=Promise.withResolvers();
 const notify=queueWatchRefresh(job=>jobs.push(job),async rooms=>{
  updates.push([...rooms]);
  if(updates.length===1)await fetching.promise;
 });
 for(const hint of ['dm/a','dm/b','dm/a','dm/b'])notify(new Set([hint]));
 assert.equal(jobs.length,1);
 const read=jobs.shift()();
 notify(new Set(['dm/a']));
 assert.equal(jobs.length,1);
 fetching.resolve();
 await read;
 await jobs.shift()();
 assert.deepEqual(updates,[['dm/a','dm/b'],['dm/a']]);
});

test('an expired lease burst queues one refresh and preserves a later hint during history',async()=>{
 const jobs=[],requests=[];
 const fetching=Promise.withResolvers();
 const room='srv/a',hint={room,resync:true};
 const notify=queueWatchRefresh(job=>jobs.push(job),async rooms=>{
  requests.push([...rooms]);
  if(requests.length===1)await fetching.promise;
 });
 for(let i=0;i<8;i++)notify(new Set([{...hint}]));
 assert.equal(jobs.length,1);
 const reading=jobs.shift()();
 for(let i=0;i<8;i++)notify(new Set([{...hint}]));
 const delta={room,resync:true,after:12,epoch:4,revision:1};
 notify(new Set([delta]));
 notify(new Set([hint]));
 assert.equal(jobs.length,3);
 fetching.resolve();
 await reading;
 for(const job of jobs)await job();
 assert.deepEqual(requests,[[hint],[hint],[delta],[hint]]);
});
