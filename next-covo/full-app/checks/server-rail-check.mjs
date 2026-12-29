import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';
import {readFileSync} from 'node:fs';

const fixture=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'tsx',contents:`
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {ServerRail} from '../../src/components/ServerRail';
  import {INITIAL_STATE,covoReducer} from '../../src/state/covoReducer';
  const names=['Alpha','Beta','Gamma',...(window.many?Array.from({length:24},(_,i)=>'Server '+i):[])];
  const initial={...INITIAL_STATE,folders:[],servers:names.map(name=>({
   id:name,name,shortName:name[0],channels:[],categories:[],accentColor:'#435f76',memberIds:[]
  }))};
  window.reorders=0;
  window.writes=0;
  function Rail(){
   const [state,setState]=useState(initial);
   const [saved,setSaved]=useState(initial.servers);
   return <ServerRail state={state} dispatch={action=>{
    if(action.type==='REORDER_SERVERS'){
     window.reorders++;
     const next=covoReducer(state,action);
     setState({...next,serverOrderEdit:next.servers.some((s,i)=>s!==saved[i])?'draft':undefined});
    }
    if(action.type==='SAVE_SERVER_ORDER'){
     window.writes++;
     setSaved(state.servers);
     setState({...state,serverOrderEdit:undefined});
    }
    if(action.type==='DISCARD_SERVER_ORDER')setState({...state,servers:saved,serverOrderEdit:undefined});
   }} onSelectServer={()=>{window.reorders=-100}}/>;
  }
  createRoot(document.querySelector('#app')).render(<Rail/>);
 `},bundle:true,jsx:'automatic',write:false,format:'iife'
});

const css=readFileSync(new URL('../../../src/workspace.css',import.meta.url),'utf8');
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:380,height:700},hasTouch:true});
  await page.setContent('<div id="app"></div>');
  await page.addStyleTag({content:css+`
   nav {width:72px;height:600px;overflow:auto}
   [data-rail-server]{position:relative;height:50px;display:grid;place-items:center}
   [data-rail-server] button{height:40px;width:40px}
  `});
  await page.addScriptTag({content:fixture.outputFiles[0].text});
  const alpha=page.locator('[data-rail-server=Alpha]');
  const gamma=page.locator('[data-rail-server=Gamma]');
  await alpha.waitFor();
  const save=page.getByRole('button',{name:'並び順を保存'});
  assert.equal(await save.count(),0);
  const first=await alpha.boundingBox(),last=await gamma.boundingBox();
  await page.mouse.move(first.x+first.width/2,first.y+first.height/2);
  await page.mouse.down();
  await page.mouse.move(last.x+100,last.y+last.height/2+4,{steps:8});
  assert.match(await alpha.evaluate(el=>el.style.translate),/^0(px)? /);
  await page.mouse.up();
  const ordered=()=>page.locator('[data-rail-server]').evaluateAll(rows=>rows.map(row=>row.dataset.railServer));
  assert.deepEqual(await ordered(),['Beta','Gamma','Alpha']);
  assert.equal(await page.evaluate(()=>window.reorders),1);

  await save.waitFor();
  assert.equal(await page.evaluate(()=>window.writes),0);
  await alpha.locator('button').click();
  assert.equal(await page.evaluate(()=>window.reorders),1);
  await save.click();
  await save.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.writes),1);
  assert.equal(await alpha.locator('button').evaluate(el=>getComputedStyle(el).touchAction),'none');
  await page.waitForTimeout(350);
  const top=page.locator('[data-rail-server=Beta]');
  const bottom=await alpha.boundingBox(), before=await top.boundingBox();
  // Exercise the touch-only branch in both engines. Synthetic pointers do
  // not own native pointer capture, so stub it only during this gesture.
  await alpha.evaluate((row,{bottom,before})=>{
   const rail=row.closest('nav');
   rail.setPointerCapture=()=>{};
   const button=row.querySelector('button');
   const dispatch=(type,y)=>button.dispatchEvent(new PointerEvent(type,{
    bubbles:true,isPrimary:true,pointerId:42,pointerType:'touch',button:0,clientX:150,clientY:y
   }));
   dispatch('pointerdown',bottom.y+bottom.height/2);
   dispatch('pointermove',before.y+before.height/2-4);
   dispatch('pointerup',before.y+before.height/2-4);
  },{bottom,before});
  assert.deepEqual(await ordered(),['Alpha','Beta','Gamma']);
  assert.equal(await page.evaluate(()=>window.reorders),2);
  await save.waitFor();
  await page.getByRole('button',{name:'並べ替えを取り消す'}).click();
  assert.deepEqual(await ordered(),['Beta','Gamma','Alpha']);
  assert.equal(await page.evaluate(()=>window.writes),1);
  await page.reload();
  await page.setContent('<div id="app"></div>');
  await page.addStyleTag({content:css+' nav{width:72px;height:450px;display:flex;flex-direction:column} [data-rail-server]{height:50px;display:grid;place-items:center}'});
  await page.evaluate(()=>{window.many=true});
  await page.addScriptTag({content:fixture.outputFiles[0].text});
  const list=page.locator('.covo-rail-list');
  await alpha.waitFor();
  assert.ok(await list.evaluate(e=>e.scrollHeight>e.clientHeight));
  await alpha.locator('button').press('Alt+ArrowDown');
  await save.waitFor();
  await list.evaluate(e=>{e.scrollTop=e.scrollHeight});
  const final=page.locator('[data-rail-server="Server 23"]');
  const [bounds,tail,controls]=await Promise.all([list.boundingBox(),final.boundingBox(),save.boundingBox()]);
  assert.ok(tail.y>=bounds.y&&tail.y<bounds.y+bounds.height);
  assert.ok(controls.y>=bounds.y+bounds.height);
  await save.click();
  await save.waitFor({state:'hidden'});
  console.log(engine.name()+': vertical mouse and touch reordering, explicit save, discard, and controls with 27 servers');
 }finally{await browser.close()}
}
