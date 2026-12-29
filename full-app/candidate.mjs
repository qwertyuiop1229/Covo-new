import {options,styles,shadowStyles} from './build.mjs';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {reachable,uiPackage} from './ui-packages.mjs';
import {ensureEmojiIndex} from '../admission/assets.mjs';
export async function releaseCandidate(pin,localPlugin){
 assert.match(pin,/^[A-Za-z0-9_-]{122}$/);
 ensureEmojiIndex();
 const opts=options(true,true,true);
 const bundle=await build({absWorkingDir:fileURLToPath(new URL('../',import.meta.url)),entryPoints:{start:'admission/login-entry.ts',workspace:'full-app/bridge.tsx',operator:'full-app/control.tsx'},outdir:'site',chunkNames:'app-[hash]',splitting:true,write:false,bundle:true,minify:true,metafile:true,jsx:'automatic',format:'esm',legalComments:'inline',plugins:localPlugin?[localPlugin,...opts.plugins]:opts.plugins,define:{...opts.define,LOCAL:JSON.stringify(!!localPlugin),PROTECTED_UI:'true',TRUSTED_PIN:JSON.stringify(pin)}});
 const files=Object.fromEntries(bundle.outputFiles.map(file=>[basename(file.path),file.text]));
 const outputs=bundle.metafile.outputs;
 const readInputs=names=>names.flatMap(name=>Object.entries(outputs[name].inputs).filter(([,info])=>info.bytesInOutput).map(([p])=>p));
 const inputs=readInputs(Object.keys(outputs));
 // Shared UI is allowed. Archived code and compatibility services never ship.
 const incompatible=Object.keys(bundle.metafile.inputs).filter(path=>
  /(^|\/)(legacy-covo|security-server|cloudflare-worker|config\/firebase\/compat)\/|(^|\/)firebase-applet-config\.json$/.test(path));
 assert.deepEqual(incompatible,[],'Legacy configuration or service in current release');
 const eager=reachable(outputs,'site/start.js',true);
 const published=reachable(outputs,'site/start.js');
 const publishedInputs=readInputs([...published]);
 assert.ok(!readInputs([...eager]).some(p=>/(?:src\/App|full-app\/bridge|admission\/(workspace|thread|ChatEmojiPicker))\.tsx$/.test(p)),'Chat UI was included before authentication');
 for(const f of ['src/App.tsx','full-app/bridge.tsx','full-app/key-backup.tsx'])assert.ok(inputs.some(p=>p.endsWith(f)),f);
 assert.ok(!inputs.some(p=>/src\/(hooks\/useCovoSession|firebase)\.ts$|chat-lab\/friends.mjs$/.test(p)));
 const scanned=Object.values(files).join('').replaceAll('https://covo-talk.pages.dev/_chat/startup','');
 for(const pattern of [/ai-studio-applet|ai-studio-discordui/,/covo-talk\.pages\.dev|covo-security-api|covo-push-worker/, ...(localPlugin?[]:[/demo-covo|mockGoogle|127\.0\.0\.1:9097/]),/BEGIN PRIVATE KEY|sourceMappingURL/]){
  const m=pattern.exec(scanned);if(m)throw Error('Unexpected release marker: '+m[0]);
 }
 assert.ok(!inputs.some(p=>/legacy-history-view|legacyChannelExport|LegacyChannelExport/.test(p)), 'Trial migration UI in release');
 assert.ok(publishedInputs.every(p=>!/(?:src\/App|full-app\/(bridge|control)|admission\/(workspace|thread|ChatEmojiPicker))\.tsx$/.test(p)),'Protected UI in static Hosting files');
 assert.ok(readInputs([...eager]).every(p=>!/(?:admission\/(start|auth-ui)|full-app\/actions)\.tsx?$/.test(p)),'Admission or chat actions included on login');
 assert.ok(Object.values(files).some(text=>text.includes(pin)));
 const css=shadowStyles(await styles())+
 ':host{display:block;text-align:left;color:var(--dc-text-primary)} ::slotted(p:empty){display:none}';
 return {
  files:{...Object.fromEntries([...published].map(name=>[basename(name),files[basename(name)]])),'shell.css':css},
  workspace:await uiPackage(files,outputs,'site/workspace.js',published),
  operator:await uiPackage(files,outputs,'site/operator.js',published),
 };
}
export async function candidate(pin){return (await releaseCandidate(pin)).files}
if(process.argv.includes('--candidate')){
 const files=await candidate(readFileSync(new URL('../admission/reviewer.pub',import.meta.url),'utf8').trim());
 for(const [name,data] of Object.entries(files))console.log(name,Buffer.byteLength(data),gzipSync(data).length);
}
