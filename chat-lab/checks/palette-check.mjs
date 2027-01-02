import assert from 'node:assert/strict';
import {isolated} from '../fixture.mjs';
import {social} from '../social.mjs';
import {paint} from '../../src/components/palette.ts';
function lum(hex){
 return [1,3,5].reduce((sum,i,k)=>{
  const n=parseInt(hex.slice(i,i+2),16)/255;
  return sum+[.2126,.7152,.0722][k]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
 },.05);
}
let min=Infinity;
for(let i=0;i<64950;i++){
 const p=paint(i);
 for(const [key,bg] of Object.entries(p))if(key.startsWith('--dc-bg-')&&bg.length===7){
  for(const t of ['primary','secondary','link','muted']){
   const r=lum(bg)/lum(p['--dc-text-'+t]);
   min=Math.min(min,Math.max(r,1/r));
  }
 }
}
console.log({min});
assert(min>=4.5);
await isolated(async store=>{
 await store.run('CREATE TABLE IF NOT EXISTS next_folders(uid TEXT,id TEXT,collapsed INTEGER,definition TEXT,PRIMARY KEY(uid,id)) WITHOUT ROWID');
 const send=(uid,data)=>social(store,()=>{},{uid},{op:'palette',data});
 const items=Array.from({length:5},(_,id)=>({id,share:true}));
 for(let i=0;i<4;i++){
  const result=await send('u'+i,{revision:0,items:items.map(x=>({...x,id:i*4+x.id}))});
  assert.equal(result.book.revision,1);
 }
 assert.equal((await send('u0',{revision:0,items})).conflict.revision,1);
 assert.equal((await send('u0',{revision:1,items:[...items,{id:12,share:true}]})).error,'invalid');
 const page=await send('viewer',{page:0});
 assert.equal(page.colors.length,12);
 assert.deepEqual((await send('viewer',{page:page.next})).colors,[12,13,14,15,16]);
 await send('u0',{revision:1,items:[{id:1,share:false}]});
 assert.equal((await send('viewer',{page:0})).colors[0],4);
 console.log('palette paging, privacy, conflicts and slot limits passed');
});
