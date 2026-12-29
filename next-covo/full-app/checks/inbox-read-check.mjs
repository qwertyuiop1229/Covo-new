import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {outputFiles}=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import {InboxPopover} from '../../src/components/InboxPopover';
  const state={friends:[],messages:{},servers:[2,0,1].map((count,i)=>({
   id:String(i),channels:[0,1].map(j=>({id:i+'-'+j,unread:j<count}))
  }))};
  window.actions=[];
  createRoot(document.querySelector('main')).render(<InboxPopover state={state}
   dispatch={action=>window.actions.push(action)} onClose={()=>{}}/>);
 `},bundle:true,write:false,jsx:'automatic',
});
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.setContent('<main></main>');
  await page.addScriptTag({content:outputFiles[0].text});
  const all=page.getByRole('button',{name:'すべて既読にする'});
  await all.click();
  const sent=()=>page.evaluate(()=>actions.map(a=>a.serverId??a.type));
  assert.deepEqual(await sent(),['0','2']);
  assert.ok(await all.isDisabled());
  await page.evaluate(()=>{actions[1].done(true);actions[0].done(false)});
  assert.deepEqual(await sent(),['0','2']);
  await all.click();
  await page.evaluate(()=>actions[2].done(true));
  assert.deepEqual(await sent(),['0','2','0','2']);
  await page.evaluate(()=>actions[3].done(true));
  assert.deepEqual(await sent(),['0','2','0','2','SHOW_TOAST']);
  console.log(engine.name(),'read all deduplicated, partial failure and retry passed');
 }finally{await browser.close()}
}
