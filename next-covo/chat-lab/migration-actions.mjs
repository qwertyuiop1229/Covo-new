// Inventory of UI and storage entry points. A dispatch name alone does not prove feature parity.
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const root=new URL('../../src/',import.meta.url);
const read=name=>readFileSync(new URL(name,root),'utf8');
const extract=(file,regex)=>[...new Set(Array.from(read(file).matchAll(regex),m=>m[1]))].sort();
const actions=extract('state/covoReducer.ts',/type:\s*'([A-Z_]+)'/g);
const operations=extract('services/covoService.ts',/export (?:async )?function (\w+)\(/g);
const files=readdirSync(root,{recursive:true}).map(s=>s.replaceAll('\\','/')).filter(s=>/\.tsx?$/.test(s)&&!s.includes('.test.')).map(s=>[s,read(s)]);
const map=(items,skip)=>Object.fromEntries(items.map(name=>[name,files.filter(([s,body])=>s!==skip&&new RegExp('\\b'+name+'\\b').test(body)).map(([s])=>s)]));
const inventory={actions:map(actions,'state/covoReducer.ts'),operations:map(operations,'services/covoService.ts')};
const url=new URL('migration-actions.json',import.meta.url);
if(process.argv.includes('--record'))writeFileSync(url,JSON.stringify(inventory,null,2)+'\n');
assert.deepEqual(inventory,JSON.parse(readFileSync(url,'utf8')));
console.log({actions:actions.length,operations:operations.length,files:files.length});
