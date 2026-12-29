import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium,webkit} from "playwright";
import {styles} from "../build.mjs";

const publicBase="https://covo-talk.web.app/";
const css=await styles();
const live=process.argv.includes("--live");
const sheets=Object.fromEntries(await Promise.all(["shell.css","account.css"].map(async file=>{
 const local=readFileSync(new URL("../../site/"+file,import.meta.url),"utf8");
 if(!live)return [file,local];
 const response=await fetch(publicBase+file,{cache:"no-store"});
 assert.equal(response.status,200,file);
 const published=await response.text();assert.ok(published===local,file+" differs from the build");
 return [file,published];
})));
const cases={
 settings:{file:"shell.css",markup:'<section class="covo-settings-chat-preview border rounded-xl p-4"><div class="space-y-3"><p>メッセージ表示のプレビュー</p><p class="border-t pt-4">表示と外観</p></div><button class="rounded-xl border-2 shadow-md px-3 py-2">吹き出し</button></section>'},
 friends:{file:"shell.css",markup:'<section class="covo-friends-view relative flex flex-col"><div class="covo-friends-header border-b min-h-12 px-2 md:px-4">フレンド</div><div class="flex"><div class="flex-1 px-3 py-4 md:px-6"><div class="border px-3 h-9 mb-4"><input placeholder="検索"></div><div class="covo-friend-row py-2.5 px-2 rounded-xl">フレンド一覧</div></div><aside class="covo-active-friends w-[340px] hidden xl:block p-4">アクティブなフレンド</aside></div></section>'},
 dm:{file:"account.css",markup:'<div><header class="covo-chat-header h-12 flex items-center gap-2 px-3 md:px-4">個チャ</header><div class="covo-history covo-message-list p-4"><article class="covo-message min-w-0"><div class="flex-1 min-w-0"><p class="covo-message-body whitespace-pre-wrap break-words">メッセージの折り返しと余白を計測します。</p></div></article></div><form class="relative covo-composer mx-4 my-4 flex items-center gap-2 sm:mx-6"><textarea class="covo-message-input flex-1 min-w-0 rounded-lg border px-3 py-2 text-sm"></textarea><button class="covo-primary covo-send">送信</button></form></div>'},
 channel:{file:"account.css",markup:'<div><header class="covo-chat-header h-12 flex items-center gap-2 px-3 md:px-4">＃ 一般</header><div class="covo-history px-4 py-5 sm:px-7"><article class="covo-message min-w-0"><div class="flex-1 min-w-0"><p class="text-sm font-semibold">テストユーザー</p><p class="covo-message-body whitespace-pre-wrap break-words">メッセージの折り返しと余白を計測します。</p></div></article></div><form class="relative covo-composer mx-4 my-4 flex items-center gap-2 sm:mx-6"><textarea class="covo-field covo-message-input min-w-0 flex-1"></textarea><button class="covo-primary covo-send">送信</button></form></div>'},
};
for(const engine of [chromium,webkit]){
 const browser=await engine.launch();
 try{
  const reference=await browser.newPage(),actual=await browser.newPage();
  async function railMarker(width,mobile){
   await actual.setViewportSize({width,height:850});
   await actual.setContent('<div id="host"></div>');
   return actual.evaluate(({css,mobile})=>{
    const host=document.querySelector('#host'),root=host.attachShadow({mode:'open'});
    root.innerHTML='<style></style><div><nav><div class="dc-server-item relative flex h-12 items-center" data-active="true"><span class="dc-pill absolute left-0 w-1 rounded-r-full bg-[var(--dc-text-primary)]" style="height:36px"></span></div></nav></div>';
    root.querySelector('style').textContent=css;
    if(mobile)root.querySelector('nav').parentElement.className='covo-mobile-directory';
    const item=root.querySelector('.dc-server-item'),pill=item.firstElementChild;
    return ['dark','light'].map(theme=>{
     host.dataset.theme=theme;
     const p=pill.getBoundingClientRect(),row=item.getBoundingClientRect(),style=getComputedStyle(pill);
     return [p.x-row.x,p.y+p.height/2-row.y-row.height/2,p.width,p.height,style.borderTopRightRadius,style.backgroundColor];
    });
   },{css:sheets['shell.css'],mobile});
  }
  const marker=await railMarker(1280,false);
  assert.deepEqual(marker.map(style=>style.slice(0,4)),[[0,0,4,36],[0,0,4,36]]);
  assert.deepEqual(await railMarker(390,true),marker,engine.name()+' mobile rail marker');
  for(const width of [390,768,1280,1600]){
   for(const page of [reference,actual])await page.setViewportSize({width,height:850});
   for(const [name,{file,markup}] of Object.entries(cases)){
    const data=await Promise.all([reference,actual].map(async (page,i)=>{
     await page.setContent("<!doctype html><html lang=ja><body style=margin:0></body></html>");
     return page.evaluate(({stylesheet,markup,shadow})=>{
      const host=document.body.appendChild(document.createElement("div"));
      const root=shadow?host.attachShadow({mode:"open"}):host;
      const style=document.createElement("style"),shell=document.createElement("div");
      style.textContent=stylesheet;shell.className="covo-app-shell";shell.innerHTML=markup;
      root.append(style,shell);
      const properties=["borderTopWidth","borderTopStyle","borderBottomWidth","borderLeftWidth","borderRadius","padding","margin","gap","fontSize","fontFamily","fontWeight","lineHeight","boxShadow","display","minWidth","color","backgroundColor","borderTopColor","opacity","transform"];
      return ["ash","dark","onyx","light"].flatMap(theme=>{
       host.dataset.theme=theme;shell.dataset.theme=theme;
       return [...shell.querySelectorAll("*")].map(e=>{
        const s=getComputedStyle(e),r=e.getBoundingClientRect();
        return {tag:e.tagName,geometry:[r.x,r.y,r.width,r.height].map(n=>Math.round(n*100)/100),style:properties.map(k=>s[k])};
       });
      });
     },{stylesheet:i?sheets[file]:css,markup,shadow:i===1});
    }));
    const diffs=data[0].flatMap((a,i)=>{const b=data[1][i];return JSON.stringify(a)===JSON.stringify(b)?[]:[{node:i,a,b}]});
    if(diffs.length) console.log(engine.name(),width,name,JSON.stringify(diffs.slice(0,2)));
    assert.equal(diffs.length,0,engine.name()+" "+width+" "+name);
   }
   console.log(engine.name(),width,"settings, friends, DM and channel matched in four themes");
  }
 }finally{await browser.close()}
}
