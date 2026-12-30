import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium,webkit} from 'playwright';
import {build} from 'esbuild';
const css=readFileSync(new URL('../../src/components/platformConsole.css',import.meta.url),'utf8');
const code=await build({stdin:{loader:'tsx',resolveDir:import.meta.dirname,contents:`
 import {createRoot} from 'react-dom/client';
 import {DiagnosticRows} from '../../src/components/DiagnosticRows';
 import {Identity,AccountPicker} from '../../src/components/AccountPicker';
 import {startDiagnostics,createDiagnosticReport} from '../../src/security/diagnostics';
 import {diagnosticTransportReport} from '../../src/security/diagnosticSchema';
 startDiagnostics();
 console.error('request',new Error('Failed to fetch'));
 console.error('POST https://sample.invalid/private?token=abc', 'HTTP 403');
 console.error('Failed to fetch');
 console.warn('sample private notes');
 window.report=diagnosticTransportReport(createDiagnosticReport());
 const rows=Array.from({length:25},(_,i)=>({uid:'u'+i,id:String(i),status:'new',report:{errors:[
 {source:'console',code:'error',count:2,detail:{message:'HTTP '+(400+Math.max(0,i-1))}}
 ]}}));
 const user={uid:'test'};
 createRoot(document.querySelector('main')).render(<>
 <Identity person={{uid:'long-account-id'.repeat(4),name:'user',displayName:'表示名'}}/>
 <AccountPicker user={user} label="対象" scope="recovery" onPick={p=>window.chosen=p}/>
 <DiagnosticRows entries={rows} filters={{}} labels={{error:'コンソール'}} busy={false}
 render={e=><li key={e.uid}>{e.uid}</li>} actions={r=><output>{r.length}</output>}/>
 </>);
`},bundle:true,write:false,format:'iife',jsx:'automatic',define:{'import.meta.env.PROD':'false'},plugins:[{name:'test',setup(b){
 b.onResolve({filter:/DiagnosticPreview$/},()=>({path:'labels',namespace:'test'}));
 b.onLoad({filter:/labels/,namespace:'test'},()=>({contents:"export const diagnosticSourceLabels={console:'ブラウザーコンソール'}"}));
 b.onResolve({filter:/platformControlClient$/},()=>({path:'api',namespace:'test'}));
 b.onLoad({filter:/api/,namespace:'test'},()=>({contents:"export async function requestPlatform(){window.calls=(window.calls||0)+1;return [{uid:'abc123',name:'dev'}]}"}));
}}]});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
 for(const width of [320,390,1280]){
 const page=await browser.newPage({viewport:{width,height:620}});
 page.on('pageerror',e=>console.log(e.message.slice(0,220)));
 await page.route('https://test.invalid/',r=>r.fulfill({contentType:'text/html',body:'<main></main>'}));await page.goto('https://test.invalid/');
 page.setDefaultTimeout(4000);
 await page.setContent('<style>*{box-sizing:border-box}button{font:inherit}body{margin:0;--dc-bg-elevated:white}main{height:100vh;overflow:auto}</style><main class="control-shell next-control-panel"></main>');
 await page.addStyleTag({content:css});
 await page.addScriptTag({content:code.outputFiles[0].text});
 const input=page.getByRole('combobox');
 await input.fill('@d');await input.fill('@de');
 await page.getByRole('option',{name:/@dev/}).click();
 assert.equal(await page.evaluate(()=>window.calls),1);
 assert.equal(await page.evaluate(()=>window.chosen.uid),'abc123');
 const report=await page.evaluate(()=>window.report);
 assert.equal(report.errors.find(e=>e.detail?.message==='Failed to fetch')?.count,2);
 assert.ok(JSON.stringify(report).includes('HTTP 403'));
 assert.doesNotMatch(JSON.stringify(report),/sample|private|token/);
 assert.equal(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth),true);
 const first=page.locator('.diag-open').first();
 assert.match(await first.innerText(),/4 回/);
 await first.click();
 await page.getByRole('dialog').waitFor();
 assert.equal(await page.locator('dialog li').count(),2);
 await page.keyboard.press('Escape');
 const b=await page.locator('.diag-box').first().boundingBox();
 await page.mouse.move(b.x+10,b.y+10);await page.mouse.down();
 await page.mouse.move(b.x+10,615,{steps:5});
 await page.waitForFunction(()=>document.querySelector('main').scrollTop>100);
 await page.mouse.up();
 assert.ok(Number(await page.locator('output').textContent())>5);
 console.log(engine.name(),width,'search, error grouping, modal, drag-scroll passed');
 await page.close();
 }
 }finally{await browser.close()}
}
