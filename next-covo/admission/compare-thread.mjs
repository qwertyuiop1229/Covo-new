// No account or server connection. Compare rendered styles to the original class definitions.
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('.',import.meta.url));
const source=p=>readFileSync(new URL(p,import.meta.url),'utf8');
const full=process.argv.includes('--full');
const album=full&&process.argv.includes('--album');
const plugins=full?[{name:'original-view',setup(b){if(album)b.onLoad({filter:/full-app[\\/]actions\.ts$/},()=>({contents:"export async function nextAction(cmd,data){window.receipt=data;return {id:'ok'}}",loader:'ts'}));b.onLoad({filter:/thread\.tsx$/},async()=>({loader:'tsx',resolveDir:dir,contents:(await import('../full-app/original-view.mjs')).adapted()}))}}]:[];
const code=(await build({plugins,stdin:{contents:`import {renderThread} from './thread';
${album?"import {bindAuth} from './auth-bridge';bindAuth({currentUser:{uid:'test'}});":""}
const log=document.getElementById('log');
window.openUnread=(direct,readThrough)=>renderThread(log,{direct,readThrough,room:crypto.randomUUID(),uid:'test',title:'sora',observer:new IntersectionObserver(()=>{}),me:'test',send:async()=>true,rows:Array.from({length:80},(_,i)=>({id:'msg'+(i+1),name:'peer',body:'本文 '+(i+1),seq:i+1,mine:i===36,likes:[],read:[]}))});
window.openRoom=(direct,bubbles)=>{
 localStorage.setItem('next-display/test',JSON.stringify({theme:'ash',density:'default',fontSize:15,appSettings:{messageGroupSpacing:16,zoomLevel:100,bubbleMessageMode:bubbles}}));
 renderThread(log,{direct,art:direct?undefined:async()=>{},room:crypto.randomUUID(),uid:'test',title:'sora',observer:new IntersectionObserver(()=>{}),me:'me',send:async()=>true,rows:[{name:'sora',mine:false,id:'one',body:'おはよう',likes:[],read:[],seq:1},${album?`...[2,3,4].map(seq=>({id:'tile'+seq,actor:'peer',name:'sora',body:'private.png',seq,batch:'a'.repeat(36),open:async()=>new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='),c=>c.charCodeAt(0))],{type:'image/png'}),mine:false,likes:[],read:[]}))`:''}]})
};`,resolveDir:dir,loader:'tsx'},jsx:'automatic',bundle:true,write:false})).outputFiles[0].text;
const browser=await chromium.launch();
try{
 const p=await browser.newPage();
 p.on('pageerror',err=>{console.log(err.message);process.exitCode=1});
 await p.route('**/*',r=>r.request().url()==='http://localhost/'?r.fulfill({contentType:'text/html',body:'<!doctype html><body style="margin:0"><article style="height:100vh"><h2></h2><div></div><div id="log"></div></article>'}):r.request().url()==='http://localhost/account.css'?r.fulfill({contentType:'text/css',body:source('../site/account.css')}):r.abort());
 await p.goto('http://localhost/');await p.addScriptTag({content:code});
 if(process.argv.includes('--unread')){
  p.setDefaultTimeout(5000);
  for(const width of [375,1280])for(const direct of [true,false]){
   await p.setViewportSize({width,height:640});
   await p.evaluate(([direct,seq])=>window.openUnread(direct,seq),[direct,36]);
   const separator=p.getByRole('separator',{name:'新規メッセージ'});
   await p.locator('.covo-history').waitFor({timeout:6000});
   await separator.waitFor({timeout:6000});
   const position=await separator.evaluate(marker=>{
    const log=marker.closest('[role=log]');
    return {id:marker.closest('[data-chat-row]').dataset.chatRow,top:marker.getBoundingClientRect().top-log.getBoundingClientRect().top,
     tail:log.scrollHeight-log.scrollTop-log.clientHeight};
   });
   assert.equal(position.id,'msg38');
   assert.ok(position.top>=0&&position.top<140&&position.tail>300,JSON.stringify(position));
   assert.ok(await separator.evaluate(el=>{
    const label=el.querySelector('span').getBoundingClientRect(),line=el.getBoundingClientRect();
    return Math.abs(label.left+label.width/2-line.left-line.width/2)<1;
   }));
   await p.evaluate(direct=>window.openUnread(direct,80),direct);
   await p.getByRole('log').getByText('本文 80',{exact:true}).waitFor();
   await p.waitForFunction(()=>{
    const log=document.querySelector('[data-timeline]').shadowRoot.querySelector('[role=log]');
    return log.scrollHeight-log.scrollTop-log.clientHeight<20;
   });
   assert.equal(await separator.count(),0);
   console.log('unread anchor, centered separator and read-only opening',width,direct?'DM':'channel');
  }
 }else for(const width of [375,1280])for(const direct of [true,false])for(const bubble of [false,true]){
  await p.setViewportSize({width,height:800});
  const original=source('../../src/components/'+(direct?'SecureDm':'SecureGroupChat')+'.tsx');
  const classes=[...original.matchAll(/className="([^"]+)"/g)].map(m=>m[1]);
  const reference={};
  for(const name of ['covo-view','covo-chat-header','covo-composer','covo-message','covo-history','covo-message-body','covo-send']){
   reference[name]=classes.find(c=>c.split(' ').includes(name));assert.ok(reference[name],name);
  }
  await p.evaluate(([direct,bubble])=>window.openRoom(direct,bubble),[direct,bubble]);
  await p.locator('.covo-message-body').first().waitFor();
  await p.waitForTimeout(245);
  assert.equal(await p.locator('[data-bubbles]').count(),Number(bubble));
  if(album){
   const tile=p.locator('.covo-attachment-album #next-tile3');
   await tile.waitFor({timeout:3000});
   await tile.scrollIntoViewIfNeeded();await p.waitForTimeout(650);
   await tile.evaluate(e=>{const b=e.getBoundingClientRect();e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.x+1,clientY:b.y+1}))});
   await p.getByRole('button',{name:'メッセージを通報'}).first().click({timeout:2400});
   const d=p.locator('dialog[open]');
   assert.equal(await d.locator('input[type=checkbox]').count(),2);
   await d.locator('input[type=checkbox]').last().check();
   await d.locator('select').selectOption('spam');
   await d.getByText('選んだ内容を通報').click();
   const data=await p.evaluate(()=>window.receipt);
   assert.equal(data.target.id,'tile3');assert.deepEqual(data.context.map(x=>x.id),['tile4']);assert.ok(!JSON.stringify(data).includes('private.png'));
   console.log('album report',width,direct,bubble);
   await p.reload();await p.addScriptTag({content:code});
   continue;
  }
  const diff=await p.locator('.covo-app-shell').evaluate((shell,ref)=>{
   const differences=[];
   const values=e=>{const css=getComputedStyle(e);return ['fontSize','lineHeight','padding','margin','borderRadius','backgroundColor','animationName','animationDuration','transitionDuration','flexDirection','gap'].map(k=>css[k]);};
   for(const [k,cls] of Object.entries(ref)){
    const el=shell.querySelector('.'+k),actual=values(el),copy=el.cloneNode(true);
    copy.className=cls;copy.inert=true;el.after(copy);const expected=values(copy);copy.remove();
    if(expected.join()!==actual.join())differences.push([k,actual.filter((x,i)=>expected[i]!==x),expected.filter((x,i)=>actual[i]!==x)]);
   }
   return {differences,overflow:shell.scrollWidth>shell.clientWidth+1};
  },reference);
  console.log(width,direct?'DM':'server',bubble?'LINE':'Discord',JSON.stringify(diff));
  if(full){
   await p.getByRole('button',{name:direct?'暗号化して送信':'グループメッセージを送信',exact:true}).waitFor();
   assert.equal(await p.locator('article.covo-message p[data-seq]').count(),1);
   const body=p.getByText('おはよう',{exact:true});
   if(width===375){
    await body.evaluate(e=>{const b=e.getBoundingClientRect();e.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',isPrimary:true,clientX:b.x+b.width/2,clientY:b.y+b.height/2,bubbles:true,composed:true}))});
   }else await body.click({button:'right'});
   await p.getByRole('button',{name:'返信',exact:true}).first().click({timeout:3000});
   await p.locator('.covo-composer .covo-secure-reply,.covo-composer button[aria-label*="返信"]').first().waitFor({timeout:2500});
   await p.getByRole('button',{name:'返信を取り消す'}).click();
   await p.mouse.move(1,1);
   console.log('reply selected and cancelled',width,direct,bubble);
  }
  if(diff.overflow||diff.differences.length)process.exitCode=1;
 }
}finally{await browser.close()}
