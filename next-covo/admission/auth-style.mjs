import {shadowCss} from './shadow-css.mjs';
import {adapted} from '../full-app/original-view.mjs';
import {compile} from '@tailwindcss/node';
import {readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const authErrors=`
.covo-auth-shell { align-items:center; gap:16px; }
.covo-sign-in-main { flex:none; width:min(100%,44rem); margin:auto; }
.covo-sign-in-main[data-auth-mode="verification"] { width:min(100%,32rem); }
.covo-sign-in-card { padding:clamp(20px,4vw,36px); border-radius:22px; border:1px solid var(--dc-border-subtle); box-shadow:0 20px 65px #0b102833; }
.covo-auth-heading { margin-bottom:20px; }
.covo-auth-heading h1 { font-size:clamp(1.35rem,3vw,1.8rem); line-height:1.22; }
.covo-auth-heading p,.covo-auth-provider p { color:var(--dc-text-secondary); font-size:.85rem; line-height:1.6; }
.covo-auth-wordmark { display:block; color:var(--dc-text-link); font-size:.9rem; font-weight:750; margin-bottom:10px; }
.covo-auth-columns { display:grid; gap:18px; }
.covo-auth-fields,.covo-auth-provider { min-width:0; display:grid; align-content:start; gap:12px; }
.covo-auth-fields h2,.covo-auth-provider h2 { font-size:.93rem; font-weight:650; }
.covo-auth-provider { padding-top:16px; border-top:1px solid var(--dc-border-subtle); }
.covo-auth-provider > p { margin:0; }
.covo-google-button { display:flex; align-items:center; justify-content:center; gap:10px; width:100%; min-height:44px; padding:8px 12px; border:1px solid var(--dc-border-strong); border-radius:10px; background:var(--dc-bg-elevated); color:var(--dc-text-primary); font-size:.875rem; font-weight:650; cursor:pointer; transition:background-color 160ms ease; }
.covo-google-button:hover { background:var(--dc-bg-modifier-hover); }
.covo-google-button:disabled { opacity:.6; cursor:default; }
.covo-verification-address { display:flex; align-items:center; gap:11px; padding:12px 14px; border:1px solid var(--dc-border-subtle); border-radius:10px; background:var(--dc-bg-input); color:var(--dc-text-primary); font-size:.875rem; overflow-wrap:anywhere; }
.covo-verification-address svg { flex:none; color:var(--dc-text-link); }
.covo-verification-actions { display:grid; gap:8px; }
.covo-verification-actions button { display:flex; align-items:center; justify-content:center; gap:8px; min-height:44px; padding:8px 12px; }
.covo-verification-actions .covo-auth-navy { background:#263d56; color:#fff; }
.covo-verification-actions .covo-auth-navy:hover { background:#304c69; }
.covo-auth-switch-account { color:var(--dc-text-secondary); cursor:pointer; }
.covo-sign-in-switch { border-top:1px solid var(--dc-border-subtle); padding-top:8px; font-size:.875rem; }
.covo-sign-in-switch button { min-height:40px; text-align:start; }
.covo-auth-error { margin:0 0 16px; padding:10px 13px; border:1px solid #e97a83; border-radius:12px; color:var(--dc-text-primary); background:var(--dc-bg-primary); font-size:.875rem; line-height:1.5; overflow-wrap:anywhere; }
@media (min-width:45rem) {
 .covo-auth-columns { grid-template-columns:minmax(0,1.45fr) minmax(0,1fr); gap:26px; align-items:stretch; }
 .covo-auth-fields { grid-area:1/1; }
 .covo-auth-provider { grid-area:1/2; align-content:center; padding:0 0 0 26px; border-top:0; border-inline-start:1px solid var(--dc-border-subtle); }
}
@media(prefers-reduced-motion:no-preference){
 .covo-auth-error{animation:covo-auth-error-in 180ms ease-out both}
 @keyframes covo-auth-error-in{from{opacity:0;transform:translateY(-4px)}}
}
`;
const file=p=>new URL(p,import.meta.url);
export async function style(check=false){
 const switchStyles=await readFile(file('account-switch.css'),'utf8');
 const src=switchStyles+'\n'+authErrors+'\n'+await readFile(file('../../src/index.css'),'utf8')+'\n'+await readFile(file('../../src/internal.css'),'utf8')+'\n'+await readFile(file('../../src/workspace.css'),'utf8')+'\n'+await readFile(file('../../src/components/platformConsole.css'),'utf8');
 const tw=await compile(src.replace('@import "tailwindcss";','@import "tailwindcss" source(none);'),{base:fileURLToPath(file('../../src/')),onDependency(){}});
 const classes=[];
 for(const f of ['AuthScreen','LoginMethods','auth-ui','workspace','display','ChatEmojiPicker','SecureMessageControls','thread','ServerExpressions','ExpressionCrop','ServerExpressionImage','SecureMessageSearch','ReadReceipt',...['AttachmentZoomImage','DmAttachmentDraft','ChatTimeline','FriendsView','UserDock','ServerRail','TitleBar','InboxPopover','MobileWorkspace','ChannelSidebar','Tooltip','AnimatedPresence','AvatarWithStatus'].map(x=>'../../src/components/'+x)]){
  const text=await readFile(file(f+'.tsx'),'utf8');
  classes.push(...text.split(/[\s'"`{}]+/).filter(c=>c.length<120));
  for(const m of text.matchAll(/className="([^"]+)"/g))classes.push(...m[1].split(/\s+/));
 }
 classes.push(...adapted().split(/[\s\x27"\x60{}]+/).filter(c=>c.length<130));
 const css=shadowCss(tw.build(classes))+'\n:host{display:block;text-align:left;color:var(--dc-text-primary);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Hiragino Sans","Noto Sans JP","Yu Gothic UI",sans-serif} ::slotted(p:empty){display:none} [data-reduce-motion="true"] *,[data-reduce-motion="true"] *::before,[data-reduce-motion="true"] *::after{animation-duration:1ms!important;transition-duration:1ms!important}';
 const out=file('../site/account.css');
 if(check)assert.equal(await readFile(out,'utf8'),css);else await writeFile(out,css);
 const base=fileURLToPath(file('../../src/'));
 const login=await compile('@import "tailwindcss" source(none);\n'+authErrors+'\n'+switchStyles+'\n'+await readFile(file('login.css'),'utf8'),{base,onDependency(){}});
 const authScreen=await readFile(file('AuthScreen.tsx'),'utf8');
 const loginCss=shadowCss(login.build(authScreen.split(/[\s'"{}`]+/).filter(c=>c.length<120)));
 const loginOut=file('../site/login.css');
 if(check)assert.equal(await readFile(loginOut,'utf8'),loginCss);else await writeFile(loginOut,loginCss);
}
