// Read original source as text only. Never import the old authentication client.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const source=p=>readFileSync(new URL(p,import.meta.url),'utf8').replaceAll('\r\n','\n');
function pair(name){
 const old=source('../../src/components/'+name+'.tsx');
 const current=source(name+'.tsx');
 assert.doesNotMatch(current,/from ['"].*(?:authClient|security\/diagnostics|covoService)/);
 return [old,current];
}
const [,login]=pair('AuthScreen');
const [oldMethods,methods]=pair('LoginMethods');
const original=s=>s.slice(s.indexOf('function explanation'),s.indexOf('  return <section')).trim();
assert.equal(original(methods),original(oldMethods),'Login method UI or behavior diverged');
// Layout is specific to the new site. Keep checking its sign-in entry points.
for(const pattern of [/covo-auth-wordmark/,/covo-auth-columns/,/handleGoogleSignIn/,/handleEmailSubmit/,/covo-auth-email/,/covo-auth-password/,/ログインできない場合/,/アカウントを作成する/,/pendingVerificationUser/]){
 assert.match(login,pattern);
}
const entry=source('start.ts'),ui=source('auth-ui.tsx');
for(const pattern of [/bindAuth\(auth\)/,/settings\(u,box\)/,/password-manual/,/showLogin\(null/])assert.match(entry+source('auth-session.ts'),pattern);
for(const pattern of [/<AuthScreen /,/<LoginMethods /,/マイアカウント/,/ユーザー設定/])assert.match(ui+source('login-ui.tsx'),pattern);
console.log('Login entry points and original login methods verified.');
