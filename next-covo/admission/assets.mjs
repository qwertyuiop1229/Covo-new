import {existsSync,readFileSync,readdirSync,unlinkSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const file=p=>new URL(p,import.meta.url);
export const assets={};
for(const name of readdirSync(file('../../src/emoji-assets/')).filter(x=>x.endsWith('.png')||x==='catalog.json'))assets[name]='../../src/emoji-assets/'+name;
for(const name of ['LICENSE.txt','UNICODE-LICENSE.txt'])assets['twemoji-'+name]='../../public/twemoji-17/'+name;
assets['lucide-LICENSE.txt']='../../node_modules/lucide-react/LICENSE';
const codes=file('emoji-index.json');
function emojiIndex(){
 return Array.from(new Set([...Object.values(JSON.parse(readFileSync(file('../../src/emoji-assets/catalog.json')))).flat().map(x=>x[0]),...JSON.parse(readFileSync(file('../../src/emoji-assets/twemojiCodes.json')))]));
}
export function ensureEmojiIndex(){
 if(!existsSync(codes))writeFileSync(codes,JSON.stringify(emojiIndex()));
}
export function prepare(check){
 for(const name of ['test-ui.html','test-ui.css','test-ui.js']){
  const old=file('../site/'+name);
  if(check)assert.ok(!existsSync(old),name);else if(existsSync(old))unlinkSync(old);
 }
 function save(name,b){
  const out=file('../site/'+name);
  if(check)assert.ok(readFileSync(out).equals(Buffer.from(b)),name);else writeFileSync(out,b)
 }
 for(const [name,p] of Object.entries(assets))save(name,readFileSync(file(p)));
 const svg=readFileSync(file('../../public/twemoji-17.svg'),'utf8');
 const keys=emojiIndex();
 if(check)assert.deepEqual(JSON.parse(readFileSync(codes)),keys);else writeFileSync(codes,JSON.stringify(keys));
 const index=new Map(keys.map((k,i)=>[k,Math.floor(i/63)]));
 const chunks=Array.from({length:64},()=>[]);
 for(const [body,key] of svg.matchAll(/<symbol id="e-([^"]+)"[^]*?<\/symbol>/g))chunks[index.get(key)].push(body);
 assert.equal(chunks.flat().length,JSON.parse(readFileSync(file('../../src/emoji-assets/twemojiCodes.json'))).length);
 chunks.forEach((c,i)=>save('emoji-'+i+'.svg',svg.slice(0,svg.indexOf('<symbol'))+c.join('')+'</svg>'));
}
export const paths=[...Object.keys(assets),...Array.from({length:64},(_,i)=>'emoji-'+i+'.svg')];
