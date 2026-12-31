import {webkit,chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const css=readFileSync(new URL('../../site/account.css',import.meta.url),'utf8');
for(const engine of [webkit,chromium]){
 const browser=await engine.launch();
 try{
  for(const [width,height] of [[1180,734],[820,1100],[390,760],[1440,900]]){
   const page=await browser.newPage({viewport:{width,height},hasTouch:width!==1440,deviceScaleFactor:2});
   await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><div class="covo-app-shell covo-thread-surface" style="position:fixed;bottom:0;width:100%;height:auto"><form class="covo-composer"><div class="covo-emoji-composer-shell relative min-w-0 flex-1"><textarea rows="1" placeholder="メッセージ" class="covo-field covo-message-input covo-emoji-editor"></textarea></div></form></div>');
   const native=await page.evaluate(()=>CSS.supports('-webkit-touch-callout','none'));
   const testCSS=engine===webkit&&!native?css.replaceAll('@supports (-webkit-touch-callout:none)','@supports (display:block)'):css;
   await page.addStyleTag({content:testCSS});
   const info=()=>page.locator('textarea').evaluate(el=>[el.getBoundingClientRect().height,el.closest('form').getBoundingClientRect().top,getComputedStyle(el).fontSize,getComputedStyle(el).lineHeight,visualViewport.scale]);
   const before=await info();
   const tablet=engine===webkit&&[1180,820].includes(width);
   if(tablet)assert.deepEqual(before.slice(2),['16px','24px',1]);
   for(const value of ['あ','😀','テストABC']){
    await page.fill('textarea',value);
    if(tablet)assert.deepEqual(await info(),before);
   }
   console.log(engine.name(),width,native?'native':'desktop engine',before,await info());
   await page.close();
  }
 }finally{await browser.close()}
}
