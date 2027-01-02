import {createHash} from 'node:crypto';
import {prepare} from './admission/assets.mjs';
prepare(process.argv.includes('--check'));
import {auditUI} from './admission/audit-ui.mjs';
import './admission/parity.mjs';
import {style as authStyle} from './admission/auth-style.mjs';
await authStyle(process.argv.includes('--check'));
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {writeFile,readFile,readdir,unlink} from 'node:fs/promises';
const result=await build({entryPoints:['admission/setup.ts'],format:'esm',bundle:true,write:false,
  minify:true,define:{LOCAL:'false'},legalComments:'inline'});
const out=result.outputFiles[0];
assert.doesNotMatch(out.text,/demo-covo|ai-studio-applet|covo-security-api|sourceMappingURL|BEGIN PRIVATE KEY|mockGoogle/);
if(process.argv.includes('--check'))assert.equal(await readFile('site/setup.js','utf8'),out.text);
else await writeFile('site/setup.js',out.contents);
console.log('setup bytes',out.contents.length);

const pin=(await readFile('admission/reviewer.pub','utf8')).trim();
assert.match(pin,/^[a-zA-Z0-9_-]{122}$/);
const admission=await build({metafile:true,jsx:'automatic',entryPoints:['admission/start.ts'],format:'esm',bundle:true,write:false,
 minify:true,define:{LOCAL:'false',TRUSTED_PIN:JSON.stringify(pin)},legalComments:'inline'});
auditUI(admission.metafile,process.argv.includes('--check'));
const complete=process.argv.includes('--full');
// The document reader is fetched only when a PDF is opened.
for(const worker of ['', '.worker']){
 const target='site/pdf'+(worker?'-worker':'')+'-5.4.624.js';
 if(complete){
  const bytes=await readFile('node_modules/pdfjs-dist/build/pdf'+worker+'.min.mjs');
  if(process.argv.includes('--check'))assert.deepEqual(await readFile(target),bytes);
  else await writeFile(target,bytes);
 }else if(!process.argv.includes('--check')&&(await readdir('site')).includes(target.slice(5)))await unlink(target);
}
const candidate=complete?await (await import('./full-app/candidate.mjs')).releaseCandidate(pin):null;
const shell=candidate?.files;
if(!process.argv.includes('--check')){
 for(const name of await readdir('site')){
  if(/^app-[A-Z0-9]{8}\.js$/.test(name)&&!shell?.[name])await unlink('site/'+name);
 }
}
const script=shell?.['start.js']??admission.outputFiles[0].text;
assert.ok(complete?Object.values(shell).some(text=>text.includes(pin)):script.includes(pin));
assert.doesNotMatch(script,/enterLab|direct-v1|Covo lab v1|demo-covo|ai-studio-applet|covo-security-api|sourceMappingURL|BEGIN PRIVATE KEY|mockGoogle/);
const page=await readFile('admission/index.html','utf8');
const version=JSON.parse(await readFile('package.json','utf8')).version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const revision=candidate?createHash('sha256').update(JSON.stringify(shell)).update(candidate.workspace.revision)
 .update(candidate.operator.revision).update(version).update(page).update(await readFile('site/account.css'))
 .update(await readFile('site/login.css')).update(await readFile('site/welcome.css')).update(await readFile('full-app/pwa-worker.js')).digest('hex'):null;
const suffix=revision?'?v='+revision:'';
// Start only the static imports already needed for the login entry.
const preloads=complete?[...new Set([...script.matchAll(/(?:from|import)\s*"\.\/(app-[A-Z0-9]{8}\.js)"/g)].map(m=>m[1]))]
 .map(name=>'<link rel="modulepreload" href="/'+name+'">').join(''):'';
const html=complete?page.replace('<title>Covo</title>', '<title>Covo</title><meta name="covo-release" content="'+revision+'">'
  +'<meta name="covo-workspace-release" content="'+candidate.workspace.revision+'"><meta name="covo-operator-release" content="'+candidate.operator.revision+'">')
 .replace('</title>','</title>'+preloads)
 .replace('href="/welcome.css"','href="/welcome.css'+suffix+'"')
 .replace('src="/start.js"','src="/start.js'+suffix+'"').replace(/<a href="https:\/\/covo-talk\.pages\.dev[^]*?<\/a>/,''):page;
if(complete)assert.ok(html.includes('name="covo-release" content="'+revision+'"')&&html.includes('src="/start.js'+suffix+'"'));
const style=html.match(/<style>([^]*?)<\/style>/)[0];
for(const [name,text] of Object.entries({...shell,'start.js':script,'index.html':html.replace(style,'<link rel="stylesheet" href="/admission.css'+suffix+'">'),'admission.html':html.replace(style,'<link rel="stylesheet" href="/admission.css'+suffix+'">'),'admission.css':style.slice(7,-8)})){
 if(process.argv.includes('--check'))assert.ok(await readFile('site/'+name,'utf8')===text);
 else await writeFile('site/'+name,text);
}

const mark=await readFile('public/covo-splash-mark.png');
if(process.argv.includes('--check'))assert.deepEqual(await readFile('site/covo-splash-mark.png'),mark);
else await writeFile('site/covo-splash-mark.png',mark);

if(complete){
 const publicModules=Object.keys(shell).filter(name=>/^app-[A-Z0-9]{8}\.js$/.test(name)).sort();
 // Older launchers read this field before sign-in. Freeze it and use authenticated status for newer clients.
 const windowsBeta='0.1.9';
 const files={'release.json':JSON.stringify({version,revision,publicModules,windowsBeta})};
 const icons=[];
 for(const size of ['192x192','512x512','maskable-512x512']){
  const file='pwa-'+size+'.png';
  files[file]=await readFile('admission/icons/'+file);
  icons.push({src:'/'+file,type:'image/png',sizes:size.split('-').pop(),purpose:size.startsWith('maskable')?'maskable':'any'});
 }
 files['manifest.webmanifest']=JSON.stringify({id:'/',name:'Covo',short_name:'Covo',lang:'ja',theme_color:'#19293b',background_color:'#19293b',display:'standalone',scope:'/',start_url:'/#talk',icons});
 files['apple-touch-icon.png']=await readFile('admission/icons/apple-touch-icon.png');
 const desktopAssets={};
 for(const name of [...publicModules,'start.js','admission.css','login.css','account.css','shell.css','welcome.css']){
  const key='/'+name+(publicModules.includes(name)?'':suffix);
  desktopAssets[key]=createHash('sha256').update(await readFile('site/'+name)).digest('hex');
 }
 files['next-push.js']='// '+revision+'\nconst desktopAssets='+JSON.stringify(desktopAssets)+';\n'+await readFile('full-app/pwa-worker.js','utf8');
 for(const [file,data] of Object.entries(files)){
  if(process.argv.includes('--check'))assert.deepEqual(await readFile('site/'+file),Buffer.from(data));
  else await writeFile('site/'+file,data);
 }
}
