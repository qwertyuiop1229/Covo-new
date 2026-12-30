import {dirname as parentDirectory} from 'node:path';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium,webkit} from 'playwright';

const {outputFiles}=await build({
 stdin:{resolveDir:parentDirectory(import.meta.dirname),loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import {InboxPopover} from '../src/components/InboxPopover';
  import {useUnread} from '../full-app/unread';
  import {bindNext} from '../full-app/actions';
  const state={friends:[],messages:{},dmThreads:[],users:{},servers:[2,0,1].map((count,i)=>({
   id:String(i),channels:[0,1].map(j=>({id:i+'-'+j,unread:j<count}))
  }))};
  window.actions=[];
  const root=createRoot(document.querySelector('main'));
  const render=state=>root.render(<InboxPopover state={state}
   dispatch={action=>window.actions.push(action)} onClose={()=>{window.inboxClosed=true}}/>);
  window.showDm=unreadCount=>render({...state,servers:[],
   dmThreads:[{id:'dm/test',userId:'peer',unreadCount}],
   users:{peer:{id:'peer',username:'peer',displayName:'相手の表示名',avatarColor:'#5865F2'}}});
  render(state);
  window.summaryRequests=0;
  window.snapshot={channels:[{room:'srv/test',unread:1}],dms:[{room:'dm/test',unread:1,unreadSeq:7}]};
  bindNext(async()=>{window.summaryRequests++;return window.snapshot});
  function Summary(){
   const view=useUnread('test','qa');
   return <output>{JSON.stringify([view.dms.map(d=>d.unreadSeq),view.channels.length])}</output>;
  }
  createRoot(document.body.appendChild(document.createElement('section'))).render(<Summary/>);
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
  await page.evaluate(()=>window.showDm(2));
  const dm=page.getByRole('button',{name:/相手の表示名.*未読2件/});
  await dm.waitFor();
  assert.equal(await page.getByText('すべて確認済みです！').count(),0);
  const unread=page.getByRole('button',{name:/^未読\s*1$/});
  await unread.click();
  await dm.click();
  const summary=page.locator('output');
  await page.waitForFunction(()=>document.querySelector('output').textContent==='[[7],1]');
  const confirm=(account,seq,sibling=false)=>page.evaluate(([account,seq,sibling])=>window.dispatchEvent(
   new CustomEvent('next-dm-read',{detail:{account,room:'dm/test',seq,sibling}})),[account,seq,sibling]);
  await confirm('other',8);
  assert.equal(await summary.textContent(),'[[7],1]');
  const beforeRead=await page.evaluate(()=>window.summaryRequests);
  await confirm('test',7,true);
  await page.waitForFunction(()=>document.querySelector('output').textContent==='[[],1]');
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(()=>window.summaryRequests),beforeRead);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('next-invalid',{detail:['dm/test']})));
  await page.waitForFunction(before=>window.summaryRequests>before,beforeRead);
  assert.equal(await summary.textContent(),'[[],1]');
  await page.evaluate(()=>{
   window.snapshot={...window.snapshot,dms:[{room:'dm/test',unread:2,unreadSeq:9}]};
   window.dispatchEvent(new CustomEvent('next-invalid',{detail:['dm/test']}));
  });
  await page.waitForFunction(()=>document.querySelector('output').textContent==='[[9],1]');
  const beforePartial=await page.evaluate(()=>window.summaryRequests);
  await confirm('test',8,true);
  await page.waitForFunction(before=>window.summaryRequests===before+1,beforePartial);
  assert.equal(await summary.textContent(),'[[9],1]');
  assert.deepEqual(await page.evaluate(()=>actions.at(-1)),{type:'SELECT_HOME',subView:{threadId:'dm/test'}});
  assert.equal(await page.evaluate(()=>window.inboxClosed),true);
  await page.evaluate(()=>window.showDm(0));
  await page.getByText('未読のメッセージはありません').waitFor();
  assert.equal(await dm.count(),0);
  console.log(engine.name(),'server read-all and DM-only inbox; covered sibling read 1→0 requests, partial read 1 request');
 }finally{await browser.close()}
}
