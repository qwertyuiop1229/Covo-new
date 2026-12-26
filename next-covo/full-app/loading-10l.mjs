import {chromium} from 'playwright';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const bridge=readFileSync('bridge.tsx','utf8');
const component=bridge.slice(bridge.indexOf('export function ChatArea'),bridge.indexOf('const remote=new Set'));
const code=(await build({stdin:{contents:`
 import {createRoot} from 'react-dom/client';
 import {useState,createContext,useContext,useLayoutEffect,useCallback,useSyncExternalStore} from 'react';
 import {retryFinish} from '../admission/retry-finish';
 const Session=createContext({room:'srv/test',container:document.querySelector('section')});
 ${component}
 createRoot(document.querySelector('main')).render(<ChatArea state={{}}/>);
 window.retryFinish=retryFinish;
 `,resolveDir:process.cwd(),loader:'tsx'},jsx:'automatic',bundle:true,write:false})).outputFiles[0].text;
const b=await chromium.launch();
try{
 const p=await b.newPage();
 await p.setContent('<main></main><section><div data-next-loading></div></section>');
 await p.addScriptTag({content:code});
 await p.getByRole('status').waitFor({state:'attached',timeout:4000});
 assert.equal(await p.locator('.animate-pulse').count(),3);
 await p.locator('section div').evaluate(el=>el.removeAttribute('data-next-loading'));
 await p.locator('slot[name=thread]').waitFor({state:'attached',timeout:3000});
 console.log('loading to thread OK');
 const r=await p.evaluate(async()=>{
  let tries=0,rejected=0,stale=0,live=true;
  const value=await window.retryFinish(()=>true,async()=>{if(!tries++)throw new TypeError();return 7});
  try{await window.retryFinish(()=>true,async()=>{rejected++;throw Error('access')})}catch{}
  try{await window.retryFinish(()=>live,async()=>{stale++;live=false;throw Error('temporary')})}catch{}
  return [value,tries,rejected,stale];
 });
 assert.deepEqual(r,[7,2,1,1]);
 console.log('network retry and permission cancellation OK');
}finally{await b.close()}
