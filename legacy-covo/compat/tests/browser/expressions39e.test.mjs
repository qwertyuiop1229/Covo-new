import { sharedSources } from '../../shared-sources.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium,webkit } from 'playwright';
import {createServer} from 'vite';
import tailwind from '@tailwindcss/vite';
import {readFile} from 'node:fs/promises';

test('39F crop, zoom, viewport, bounded prefetch, fast jumps and data saver', {timeout:process.env.COVO_SCROLL_STRESS ? 480000 : 90000}, async t=>{
  const server=await createServer({configFile:false,optimizeDeps:{entries:[]},esbuild:{jsx:'automatic'},server:{host:'127.0.0.1',port:0},logLevel:'error',
    plugins: [sharedSources(), tailwind(),{name:'local-media',configureServer(dev){
      dev.middlewares.use((req,res,next)=>{
        if(req.url?.split('?')[0]!=='/fixture')return next();
        res.setHeader('Content-Type','text/html');
        res.end('<meta name="viewport" content="width=device-width"><body><div id="root"></div><script type=module src="/fixture.jsx"></script></body>');
      });
    },resolveId(id){if(id==='/fixture.jsx')return id},
    async load(id){
      if(id.endsWith('/src/firebase.ts'))return 'export const db={}';
      if(id.endsWith('/src/services/dmAttachmentClient.ts'))return 'export class AttachmentUnavailable extends Error{}';
      if(id.endsWith('/src/services/serverExpressions.ts')){
        const text=await readFile(id,'utf8');
        return text.slice(0,text.indexOf('const pendingCatalogs'))+
          `export async function listExpressions(){return []}
          export async function addExpressions(scope,uploads){window.saved=await Promise.all(uploads.map(async u=>{
            const image=new Image();image.src=URL.createObjectURL(u.blob);await image.decode();
            return [u.kind,image.width,image.height,u.blob.size]}));return {items:[]}}
          export const updateExpression=()=>{},deleteExpression=()=>{},loadExpressionImage=()=>{},expressionTokenPattern=/abc/g,expressionToken=()=>{},parseExpressionToken=()=>{},readExpressionMatch=()=>{};`;
      }
      if(id==='/fixture.jsx')return `
        import '/src/index.css';import '/src/internal.css';import '/src/workspace.css';
        import React from 'react';import {createRoot} from 'react-dom/client';
        import {ServerExpressionsSettings} from '/src/components/ServerExpressions.tsx';
        import {AvatarEditor} from '/src/components/AvatarEditor.tsx';
        import {ChatTimeline} from '/src/components/ChatTimeline.tsx';
        import {DmAttachmentCard} from '/src/components/DmAttachmentCard.tsx';
        import {useAttachmentPreviewCache} from '/src/hooks/useAttachmentPreviewCache.ts';
        const owner={};window.loads=0;
        const canvas=document.createElement('canvas');canvas.width=900;canvas.height=400;
        const c=canvas.getContext('2d');c.fillStyle='blue';c.fillRect(0,0,900,400);c.fillStyle='orange';c.fillRect(380,0,450,400);
        const data=await new Promise(r=>canvas.toBlob(r));const raw=await data.arrayBuffer();
        const max=48*1024*1024;
        window.feed=(selector='input[type=file]')=>{const dt=new DataTransfer();dt.items.add(new File([raw,new Uint8Array(1200000)],'sample.png',{type:'image/png'}));
          const el=document.querySelector(selector);el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}))};
        function App(){
          const cache=useAttachmentPreviewCache(owner,'test',true);
          const scroll=React.useRef(null),handle=React.useRef(null);
          if(location.search==='?broken'){
            return <DmAttachmentCard cache={cache} attachment={{name:'broken.png',id:'broken',bytes:raw.byteLength}}
              download={async()=>++window.loads===1?new Uint8Array(24).buffer:raw.slice(0)}/>;
          }
          if(location.search){
            window.images=[];window.jump=n=>handle.current.jump('item'+n);
            const lines=Array.from({length:80},(_,i)=>({id:'item'+i,i}));
            return <div ref={scroll} className="covo-history" id="view" style={{height:345,overflow:'auto'}}>
              <ChatTimeline lines={lines} handle={handle} prefix="check" own={()=>true} roomKey="image-test" scroll={scroll}
                render={l=><div style={{height:350}}><DmAttachmentCard cache={cache}
                  attachment={{name:l.id+'.png',id:l.id,bytes:l.i===76?3000000:raw.byteLength}}
                  download={async()=>{window.images.push(l.i);return raw.slice(0)}}/></div>}/>
            </div>
          }
          window.storageLimits=()=>{
            const file=(id,bytes=1)=>({id:String(id),bytes});
            const small=new ArrayBuffer(1);
            const result=[];
            cache.clearRoom();
            for(let i=0;i<65;i++)cache.put(file(i),small);
            result.push(!cache.get(file(0)),cache.get(file(1))===small,!cache.canWarm(file(0)));
            cache.clearRoom();
            const large=new ArrayBuffer(1024*1024);
            for(let i=0;i<49;i++)cache.put(file(i,large.byteLength),large);
            result.push(!cache.get(file(0,large.byteLength)),cache.get(file(1,large.byteLength))===large);
            cache.clearRoom();
            for(let i=0;i<8;i++)cache.warm(file(i),small);
            result.push(!cache.canWarm(file(8)),cache.get(file(2))===small,cache.canWarm(file(8)));
            cache.evict(file(2));
            result.push(!cache.get(file(2)),cache.canWarm(file(2)));
            cache.clearRoom();
            result.push(!cache.get(file(3)),cache.canWarm(file(3)));
            return result;
          };
          window.budget=async()=>{
            const signal=new AbortController().signal;
            const requests=[max,...Array(10).fill(1024*1024)];
            let active=0,peak=0,count=0;
            await Promise.all(requests.map(async bytes=>{
              const release=await cache.startAutomatic(bytes,signal);
              if(!release)return;
              active+=bytes;peak=Math.max(active,peak);count++;
              await new Promise(r=>setTimeout(r,5));
              active-=bytes;release();
            }));
            return [count,peak];
          };
          return <main style={{padding:12}}>
          <ServerExpressionsSettings scope={{uid:'test',server:'test'}} kind="emoji" canCreate canManage/>
          <DmAttachmentCard cache={cache} attachment={{name:'large.png',id:'image',bytes:max,expiresAt:Date.now()+60000}}
            download={async()=>{window.loads++;const bytes=new Uint8Array(max);bytes.set(new Uint8Array(raw));return bytes.buffer}}/>
          <AvatarEditor change={url=>window.avatar=url}/>
          </main>
        }
        createRoot(document.querySelector('#root')).render(<App/>);
      `;
    }}]});
  t.after(()=>server.close()); await server.listen();
  for(const [engine,width] of [[chromium,1100],[webkit,375]]){
    const browser=await engine.launch(engine===chromium?{channel:'chrome'}:{});
    try{
      const page=await browser.newPage({viewport:{width,height:790},hasTouch:width<500});
      page.setDefaultTimeout(12000);page.on('pageerror',e=>console.error(e.message));
      await page.goto('http://127.0.0.1:'+server.httpServer.address().port+'/fixture');
      const tile=page.locator('.covo-inline-image[data-ready=true]');
      await tile.waitFor();await tile.click();await page.locator('dialog[open]').waitFor();
      assert.equal(await page.evaluate(()=>window.loads),1);
      await page.keyboard.press('Escape');
      const button=name=>page.getByRole('button',{name,exact:true});
      await button('絵文字をアップロード').click();await button('両方').click();
      await page.evaluate(()=>window.feed());await page.locator('canvas').waitFor();
      await button('拡大').click();
      const box=await page.locator('canvas').boundingBox();
      await page.mouse.move(box.x+60,box.y+80);await page.mouse.down();await page.mouse.move(box.x+100,box.y+90);await page.mouse.up();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await button('切り抜く').click();await button('追加する').click();
      await page.waitForFunction(()=>window.saved);
      const saved=await page.evaluate(()=>window.saved); console.log(engine.name(),width,saved);
      assert.deepEqual(await page.evaluate(()=>window.storageLimits()),Array(12).fill(true));
      assert.deepEqual(await page.evaluate(()=>window.budget()),[11,48*1024*1024]);
      await page.evaluate(()=>window.feed('.avatar-editor input[type=file]'));
      await page.locator('.avatar-editor canvas').waitFor();
      assert.equal(await page.locator('.avatar-editor canvas').evaluate(el=>getComputedStyle(el).borderRadius),'50%');
      await button('適用').click();await page.waitForFunction(()=>window.avatar?.startsWith('data:image/'));
      assert.deepEqual(saved.map(row=>row.slice(0,3)),[['emoji',128,128],['sticker',320,320]]);
      const fixtureUrl=page.url();
      await page.goto(fixtureUrl+'?broken');
      const retry=page.getByRole('button',{name:'再試行',exact:true});
      await retry.click();
      await page.locator('dialog[open] img').evaluate(img=>img.decode());
      assert.equal(await page.evaluate(()=>window.loads),2);
      await page.goto(fixtureUrl+'?scroll');
      const at=n=>page.locator('[data-index="'+n+'"] .covo-inline-image[data-ready=true]');
      await page.waitForTimeout(1100);

      await at(79).waitFor();await page.waitForTimeout(350);
      const first=await page.evaluate(()=>window.images);console.log('initial',first);
      assert.equal(first.length,9);assert.equal(first.includes(76),false);
      await page.evaluate(()=>window.jump(77));await at(77).waitFor();
      await page.waitForTimeout(950);
      assert.equal(await at(79).count(),0);
      await page.evaluate(()=>window.jump(79));await at(79).waitFor();
      assert.equal(await page.evaluate(()=>window.images.filter(i=>i===79).length),1);
      await page.evaluate(()=>window.jump(76));await at(76).waitFor();
      await page.evaluate(()=>window.jump(26));await at(26).waitFor();
      await page.waitForTimeout(900);
      assert.equal(await page.locator('[data-index="79"]').count(),0);
      assert.ok(await page.locator('[data-chat-row]').count()<50);
      const loaded=await page.evaluate(()=>window.images);
      assert.ok(!loaded.some(n=>n>30&&n<70));
      assert.equal(loaded.filter(n=>n===76).length,1);
      console.log('scroll',loaded);
      await page.evaluate(()=>window.jump(40));await at(40).waitFor();await page.waitForTimeout(950);
      const steady=await page.evaluate(()=>window.images.slice());
      await page.evaluate(()=>document.querySelector('#view').dispatchEvent(new Event('scroll')));
      await page.waitForTimeout(950);
      assert.deepEqual(await page.evaluate(()=>window.images),steady);
      await page.evaluate(()=>window.jump(79));
      await at(79).waitFor();
      assert.equal(await page.evaluate(()=>window.images.filter(i=>i===79).length),1);
      if(process.env.COVO_SCROLL_STRESS && engine===chromium){
        const client=await page.context().newCDPSession(page);
        await page.addInitScript(()=>{
          let urls=0;
          const create=URL.createObjectURL.bind(URL), revoke=URL.revokeObjectURL.bind(URL);
          URL.createObjectURL=blob=>{urls++;return create(blob)};
          URL.revokeObjectURL=url=>{urls--;revoke(url)};
          window.urlCount=()=>urls;
        });
        await page.reload();await at(79).waitFor();
        const samples=[],start=Date.now();
        const laps=process.env.COVO_SCROLL_STRESS==='long'?60:10;
        for(let lap=0;lap<laps;lap++){
          for(let n=78;n>=0;n-=2){
            await page.evaluate(i=>window.jump(i),n);await at(n).waitFor();
          }
          await page.evaluate(()=>window.jump(79));await at(79).waitFor();
          await page.waitForTimeout(1000);
          await client.send('HeapProfiler.collectGarbage');
          const {usedSize,backingStorageSize}=await client.send('Runtime.getHeapUsage');
          const sample=await page.evaluate(()=>({rows:document.querySelectorAll('[data-chat-row]').length,images:document.images.length,urls:window.urlCount(),downloads:window.images.length}));
          samples.push({...sample,time:Date.now()-start,usedSize,backingStorageSize});
          console.log('39G lap',lap,JSON.stringify(samples.at(-1)));
          assert.ok(sample.rows<=44 && sample.urls<=3);
          const before=sample.downloads;
          await page.evaluate(()=>document.querySelector('#view').dispatchEvent(new Event('scroll')));
          await page.waitForTimeout(650);
          assert.equal(await page.evaluate(()=>window.images.length),before);
        }
        assert.ok(samples[9].downloads<=49);
        assert.ok(samples.at(-1).downloads<=49*Math.ceil((samples.at(-1).time+1000)/180000));
        assert.ok(samples.at(-1).usedSize < samples[2].usedSize+6*1024*1024);
      }
      await page.addInitScript(()=>Object.defineProperty(navigator,'connection',{value:{saveData:true}}));
      await page.reload();
      await at(79).waitFor();await page.waitForTimeout(950);
      assert.deepEqual(await page.evaluate(()=>window.images),[79]);
      await page.evaluate(()=>window.jump(62));await at(62).waitFor();
      await page.evaluate(()=>window.jump(20));await at(20).waitFor();
      await page.waitForTimeout(800);
      const saver=await page.evaluate(()=>window.images);
      assert.ok(saver.every(i=>[79,62,20,61,19].includes(i)));
      console.log('data saver',saver);
    } finally {await browser.close()}
  }
});