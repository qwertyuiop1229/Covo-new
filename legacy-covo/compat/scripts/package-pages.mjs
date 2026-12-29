import { mkdirSync, readFileSync, readdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { join, dirname, extname } from 'node:path';
import { build } from 'esbuild';
import { loadEnv } from 'vite';
import { tmpdir } from 'node:os';

const env=loadEnv('production',process.cwd());
const backend='https://covo-security-api.astro-fray-server.workers.dev';
if(env.VITE_COVO_DEMO_ONLY==='1'||env.VITE_COVO_SECURITY_API_URL!==backend) throw Error('Production configuration required');
const origin='https://covo-talk.pages.dev';
const files={};
const manifest=JSON.parse(readFileSync('dist/.vite/manifest.json','utf8'));
const enrollment=new Set();
function collectEnrollment(id){
  const entry=manifest[id];
  if(!entry || enrollment.has('/'+entry.file))return;
  enrollment.add('/'+entry.file);
  for(const child of entry.imports??[])collectEnrollment(child);
}
collectEnrollment('../../src/crypto/inviteEnrollment.ts');
if(!enrollment.size || [...enrollment].some(p=>/\/(App|SecureDm|SecureGroupChat)-/.test(p)))throw Error('Invalid enrollment bundle');
const cipherKey=randomBytes(32);
const out=mkdtempSync(join(tmpdir(),'covo-release-'));
function save(path,bytes) {
  const dest=join(out,path);
  mkdirSync(dirname(dest),{recursive:true});
  writeFileSync(dest,bytes);
}
const types={'.js':'text/javascript; charset=utf-8','.css':'text/css','.wasm':'application/wasm','.png':'image/png','.jpg':'image/jpeg'};
const include=['/_session/*','/assets/*','/src/*','/sealed/*','/_worker.js'];
const legacyInviteDestination=process.argv.includes('--include-legacy-invite-redirect')?'https://covo-talk.web.app':undefined;
if(legacyInviteDestination)include.push('/','/invite/*');
const exclude=[];
const html=readFileSync('dist/index.html','utf8');
const htmlIntegrity='sha256-'+createHash('sha256').update(html).digest('base64');
for(const entry of readdirSync('dist',{recursive:true,withFileTypes:true})){
  if(!entry.isFile())continue;
  const path=join(entry.parentPath,entry.name).replaceAll('\\','/').slice(4);
  if(path==='/.vite/manifest.json')continue;
  const data=readFileSync('dist'+path);
  if(path.endsWith('.map')) throw Error('No maps permitted');
  if(!path.startsWith('/assets/')&&!path.startsWith('/src/')){
    if(!/^\/(?:twemoji-17\/(?:UNICODE-)?LICENSE\.txt$|ios-startup\/|index\.html$|_headers$|manifest\.webmanifest$|[a-zA-Z0-9._-]+\.(png|ico|svg)$|(?:sw|push-sw|workbox-[\w-]+)\.js$)/.test(path)) throw Error(path);
    if(path==='/sw.js'){
      // A deployment can change while the worker fills its cache. Refuse to
      // install if the index returned by the edge belongs to another release.
      const worker=data.toString();
      const entry=/url:"index\.html",revision:"[a-f0-9]+"/g;
      if([...worker.matchAll(entry)].length!==1)throw Error('Missing PWA index cache entry');
      save(path,worker.replace(entry,'$&,integrity:'+JSON.stringify(htmlIntegrity)));
    } else save(path,data);
    continue;
  }
  if((/^\/assets\/index-[\w-]+\.(js|css)$/.test(path)&&html.includes('"'+path+'"'))||
     /^\/assets\/workbox-window\.prod\.es5-[\w-]+\.js$/.test(path)){
    if(/users_public|メッセージ|フレンド|チャット|トーク画面|firestoreDatabaseId/.test(data.toString())) throw Error('Private entry');
    exclude.push(path);
    save(path,data);
    continue;
  }
  if(!types[extname(path)]) throw Error(path);
  const name='/sealed/'+randomBytes(18).toString('hex')+'.bin';
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',cipherKey,iv);
  cipher.setAAD(Buffer.from(path));
  save(name,Buffer.concat([iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]));
  files[path]=[name,types[extname(path)]];
}
if(!Object.keys(files).some(p=>p.startsWith('/assets/App-')&&p.endsWith('.js'))||exclude.length!==3)throw Error('Entry mismatch');
save('/_routes.json',JSON.stringify({version:1,include,exclude}));
const config={origin,backend,files,legacyInviteDestination,enrollment:[...enrollment].filter(path=>Object.hasOwn(files,path)),signingKey:randomBytes(32).toString('base64'),cipherKey:cipherKey.toString('base64')};
await build({stdin:{contents:"import {createGate} from './scripts/pages-gate.mjs'; export default createGate("+JSON.stringify(config)+");",resolveDir:process.cwd()},format:'esm',bundle:true,outfile:join(out,'_worker.js')});
console.log(out);
