import assert from 'node:assert/strict';
import {generationQueue} from '../channel-push.mjs';
let reads=0;
const q=generationQueue(async()=>++reads,5);
for(let i=1;i<=60;i++){
 const r=await Promise.all(Array.from({length:30},()=>q('token',true)));
 assert.ok(r.every(v=>v===i));
}
assert.equal(reads,60);
const receipt=q('a',true);
assert.equal(await q('b',false),61);
assert.equal(await receipt,61);
let finish;
const slow=generationQueue(t=>t===1?new Promise(r=>finish=r):Promise.resolve(t),1);
const first=slow(1,true);
await new Promise(r=>setTimeout(r,10));
assert.equal(await slow(2,true),2);finish(1);assert.equal(await first,1);
const failure=generationQueue(async t=>{if(!t)throw Error('denied');return t},1);
await assert.rejects(Promise.all([failure(null,true),failure('ok',true)]),/denied/);
assert.equal(await failure('new',true),'new');
console.log('1800 simultaneous receipt checks -> 60 reads, late/failed reads isolated');
