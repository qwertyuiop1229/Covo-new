import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cp,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const origin='https://covo-talk.web.app';
const source=fileURLToPath(new URL('../site/',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'covo-hosting-'));
const prepare=join(root,'prepare'),final=join(root,'final');
await Promise.all([cp(source,prepare,{recursive:true}),cp(source,final,{recursive:true})]);

async function publicFile(name){
 const response=await fetch(origin+'/'+name,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
 assert.equal(response.status,200,name);
 if(name.endsWith('.js'))assert.match(response.headers.get('content-type')??'',/javascript/,name);
 const content=Buffer.from(await response.arrayBuffer());
 assert.ok(content.length<=1024*1024,name);
 return content;
}

const stable=['release.json','index.html','admission.html','start.js','admission.css',
 'account.css','login.css','welcome.css','shell.css','next-push.js','manifest.webmanifest'];
const previous=new Map(await Promise.all(stable.map(async name=>[name,await publicFile(name)])));
const release=JSON.parse(previous.get('release.json').toString());
assert.match(release.revision,/^[a-f0-9]{64}$/);
for(const html of ['index.html','admission.html']){
 assert.ok(previous.get(html).toString().includes('name="covo-release" content="'+release.revision+'"'),html);
}
assert.equal((await publicFile('release.json')).toString(),previous.get('release.json').toString(),'Another Hosting release is in progress');

// Rapid follow-up releases can retain the preceding inventory during the same rollout.
const inventory=process.argv[2]?JSON.parse(await readFile(process.argv[2],'utf8')):[];
assert.ok(Array.isArray(inventory)&&Array.isArray(release.publicModules??[]),'Invalid public module inventory');
const retained=[...new Set([...(release.publicModules??[]),...inventory])];
assert.ok(retained.length>0&&retained.length<=40&&retained.every(name=>typeof name==='string'&&/^app-[A-Z0-9]{8}\.js$/.test(name)),
 'The preceding Hosting version must list its public modules');
await Promise.all(retained.map(async name=>previous.set(name,await publicFile(name))));
assert.equal((await publicFile('release.json')).toString(),previous.get('release.json').toString(),'Another Hosting release is in progress');

await Promise.all([...previous].map(async([name,bytes])=>{
 if(!/^app-[A-Z0-9]{8}\.js$/.test(name)){
  await writeFile(join(prepare,name),bytes);
  return;
 }
 for(const dir of [prepare,final]){
  const path=join(dir,name);
  try{await writeFile(path,bytes,{flag:'wx'})}
  catch(error){if(error.code!=='EEXIST')throw error;assert.deepEqual(await readFile(path),bytes,name)}
 }
}));
const {hosting}=JSON.parse(await readFile(new URL('../firebase.json',import.meta.url),'utf8'));
for(const folder of ['prepare','final']){
 await writeFile(join(root,folder+'.json'),JSON.stringify({hosting:{...hosting,public:folder}}));
}
// Reject a staged Hosting snapshot built before the latest protected UI change.
execFileSync(process.execPath,[fileURLToPath(new URL('./verify-chat-release.mjs',import.meta.url)),
 '--local','--hosting',join(root,'final.json')],{stdio:['ignore','ignore','inherit']});
console.log(JSON.stringify({root,prepare:join(root,'prepare.json'),final:join(root,'final.json'),
 previous:release.version,retained}));
