import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
const browser=await chromium.launch();
const home='https://covo-talk.web.app/';
const bridge=readFileSync(new URL('../app/src/bridge.js',import.meta.url),'utf8');
try{
  const ctx=await browser.newContext();
  await ctx.addInitScript(()=> {
    window.calls=[];
    window.__TAURI_INTERNALS__={invoke:async(command,args)=>window.calls.push({command,...args})};
  });
  await ctx.addInitScript(bridge);
  let version=1;
  await ctx.route(/^https?:/,r=>r.fulfill({contentType:'text/html',body:`
    <div id="app"></div><script>
      const root=document.getElementById('app').attachShadow({mode:'open'});
      root.innerHTML='<input type="email"><a target="_blank" href="/?accountSlot=2#chat">switch</a>';
    </script><p>build ${version}</p>`}));
  const page=await ctx.newPage();
  page.setDefaultTimeout(4000);
  await page.goto('https://example.org/');
  assert.equal(await page.evaluate(()=>window.__COVO_DESKTOP__),undefined);
  await ctx.addInitScript(()=>{
    if(location.protocol==='file:')Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
  });
  await page.goto(new URL('../app/bootstrap/index.html',import.meta.url).href);
  await page.getByText('再接続',{exact:true}).waitFor();
  await page.evaluate(()=>{delete navigator.onLine; window.dispatchEvent(new Event('online'))});
  await page.waitForURL(home);
  await page.waitForFunction(()=>window.calls.length===1);
  assert.deepEqual(await page.evaluate(()=>window.calls),[{command:'desktop_window',action:'ready'}]);
  const event={tag:'aR3_b884-1234567',preview:'hidden',current:false,notifyOther:false,sender:'',room:'',text:''};
  await page.evaluate(value=>window.__COVO_DESKTOP__.notify(value),event);
  assert.deepEqual(await page.evaluate(()=>window.calls[1]),{command:'desktop_notice',event});
  await page.evaluate(tag=>window.__COVO_DESKTOP__.history([tag]),event.tag);
  assert.deepEqual(await page.evaluate(()=>window.calls[2]),{command:'desktop_history',remove:[event.tag]});
  await page.evaluate(()=>window.__COVO_DESKTOP__.pair());
  assert.deepEqual(await page.evaluate(()=>window.calls[3]),{command:'desktop_pair'});
  await page.evaluate(()=>window.__COVO_DESKTOP__.activation());
  assert.deepEqual(await page.evaluate(()=>window.calls[4]),{command:'desktop_activation'});
  await page.getByText('switch',{exact:true}).click();
  await page.waitForURL(home+'?accountSlot=2#chat');
  assert.equal(ctx.pages().length,1);
  version++;
  await page.reload();
  await page.getByText('build 2',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.__COVO_DESKTOP__.version),1);
  console.log('Offline bootstrap, origin boundary, account routing and web refresh passed');
}finally{await browser.close()}
