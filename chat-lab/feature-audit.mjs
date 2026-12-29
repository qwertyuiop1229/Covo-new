// Offline change detector. No source bodies, configuration values or credentials in the inventory.
import {readdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const base=fileURLToPath(new URL('../',import.meta.url));
const files=['legacy-covo/compat/config/firebase/compat/firestore.rules','legacy-covo/compat/config/firebase/compat/database.rules.json','public/push-sw.js','legacy-covo/compat/cloudflare-worker/src/index.ts','legacy-covo/compat/cloudflare-worker/src/index.test.ts'];
for(const dir of ['src','legacy-covo/compat/security-server','legacy-covo/compat/tests/browser']){
 for(const name of readdirSync(join(base,dir),{recursive:true})){
  if(/\.(tsx?|mjs|css)$/.test(name)&&!name.includes('node_modules'))files.push(dir+'/'+name.replaceAll('\\','/'));
 }
}
const snapshot={};
for(const path of files.sort()){
 const text=readFileSync(join(base,path),'utf8').replaceAll('\r\n','\n');
 snapshot[path]=createHash('sha256').update(text).digest('hex');
}
const dest=new URL('feature-baseline.json',import.meta.url);
if(process.argv.includes('--record'))writeFileSync(dest,JSON.stringify(snapshot,null,2)+'\n');
if(!existsSync(dest))throw Error('missing baseline');
const saved=JSON.parse(readFileSync(dest,'utf8'));
const changed=[...new Set([...Object.keys(saved),...files])].filter(k=>saved[k]!==snapshot[k]);
console.log({tracked:files.length,reviewRequired:changed});
if(changed.length)process.exitCode=1;
