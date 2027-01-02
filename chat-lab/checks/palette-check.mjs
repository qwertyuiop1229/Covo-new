import assert from 'node:assert/strict';
import {isolated} from '../fixture.mjs';
import {social} from '../social.mjs';
import {paint,base,hue,saturation,accent,custom,limit} from '../../src/components/palette.ts';
function lum(hex){
 return [1,3,5].reduce((sum,i,k)=>{
  const n=parseInt(hex.slice(i,i+2),16)/255;
  return sum+[.2126,.7152,.0722][k]*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
 },.05);
}
for(let id=150;id<limit;id++){
 assert.equal(custom(base(id),hue(id),saturation(id),accent(id),id%3),id);
}
console.log('roundtrip',limit);
let min=Infinity;
for(let i=0;i<limit;i+=i<64950?1:97){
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
 const preset=await send('preset',{revision:0,items:[{id:149,share:true}]});
 assert.equal(preset.book.items[0].share,false);
 assert.deepEqual((await send('viewer',{page:0})).colors,[]);
 assert.equal((await send('preset',{revision:1,items:[{id:limit,share:true}]})).error,'invalid');
 await send('custom',{revision:0,items:[{id:limit-1,share:true}]});
 assert.deepEqual((await send('viewer',{page:0})).colors,[limit-1]);
 await send('custom',{revision:1,items:[]});
 assert.deepEqual((await send('viewer',{page:0})).colors,[]);
 const items=Array.from({length:5},(_,id)=>({id,share:true}));
 for(let i=0;i<4;i++){
  const result=await send('u'+i,{revision:0,items:items.map(x=>({...x,id:150+i*4+x.id}))});
  assert.equal(result.book.revision,1);
 }
 assert.equal((await send('u0',{revision:0,items})).conflict.revision,1);
 assert.equal((await send('u0',{revision:1,items:[...items,{id:12,share:true}]})).error,'invalid');
 const page=await send('viewer',{page:0});
 assert.equal(page.colors.length,12);
 assert.deepEqual((await send('viewer',{page:page.next})).colors,[162,163,164,165,166]);
 await send('u0',{revision:1,items:[{id:1,share:false}]});
 assert.equal((await send('viewer',{page:0})).colors[0],154);
 console.log('palette paging, privacy, conflicts and slot limits passed');
});
