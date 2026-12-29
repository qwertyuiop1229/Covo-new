import {audit} from './api-routes.mjs';
import {report} from './review.mjs';
// Keep the reference independent from esbuild tree shaking, including entrypoints and server-only code.
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {options} from './build.mjs';
const base=fileURLToPath(new URL('../',import.meta.url));
const read=p=>readFileSync(base+p,'utf8').replaceAll('\r\n','\n');
const files=['legacy-covo/compat/config/firebase/compat/firestore.rules','legacy-covo/compat/config/firebase/compat/database.rules.json','legacy-covo/compat/config/firebase/compat/firestore.indexes.json',...['src','legacy-covo/compat/security-server','legacy-covo/compat/cloudflare-worker','public'].flatMap(dir=>readdirSync(base+dir,{recursive:true}).map(f=>dir+'/'+f.replaceAll('\\','/')).filter(f=>/\.(?:[cm]?[jt]sx?|css|webmanifest)$/.test(f)&&!/(?:node_modules|\.wrangler|\/dist\/|\.test\.|\.spec\.)/.test(f)))].sort();
const opts=options(true,true);
const result=await build({absWorkingDir:base,entryPoints:['admission/start.ts'],jsx:'automatic',bundle:true,write:false,format:'esm',metafile:true,minify:true,...opts,define:{...opts.define,LOCAL:'true',TRUSTED_PIN:'""'}});
// Only the exact Pages startup literal is expected in the admitted app.
const startup=JSON.stringify('https://covo-talk.pages.dev/_chat/startup');
const code=result.outputFiles[0].text;
assert.ok(code.includes(startup),'Missing Pages startup fallback');
const unexpected=code.replaceAll(startup,'').match(/ai-studio-applet|covo-talk\.pages\.dev|covo-security-api|ai-studio-discordui/i);
assert.ok(!unexpected,'Unexpected legacy reference: '+unexpected?.[0]);
const included=new Set(Object.values(result.metafile.outputs).flatMap(out=>Object.entries(out.inputs).filter(([,x])=>x.bytesInOutput>0).map(([p])=>p)));
assert.ok(included.has('src/App.tsx')&&included.has('full-app/bridge.tsx')&&!included.has('src/hooks/useCovoSession.ts'));
const reducer=read('src/state/covoReducer.ts').split('export type CovoAction =')[1].split('export function covoReducer')[0];
const actions=[...reducer.matchAll(/\|\s*\{\s*type:\s*'([A-Z_]+)'/g)].map(x=>x[1]).sort();
const paths=[...new Set(read('legacy-covo/compat/security-server/http.ts').replaceAll('\\/','/').match(/\/security\/v1\/[a-zA-Z0-9_\-/]+/g))].sort();
const ui=files.filter(p=>p.endsWith('.tsx'));
const bridge=read('full-app/bridge.tsx')+read('full-app/directory.ts');
const classify=a=>bridge.includes("'"+a+"'")?'参照あり・要照合':'直接参照なし';
export const routes={
 APPLY_PRESENCE_MAP:['bridge.tsx','x.presence','接続中のフレンド。実機の休止は未検証'],
 APPLY_RTDB_READ_STATE:['../chat-lab/channel-ui.mjs',"cmd:'seen'",'D1既読と画面更新。RTDBは接続しない'],
 DELETE_MESSAGE:['../chat-lab/friends.mjs',"kind:'remove'",'暗号化DM取り消し。添付の物理消去は別途'],
 EDIT_MESSAGE:null,
 MARK_DM_READ:['../chat-lab/friends.mjs',"cmd:'seen'",'表示中の会話と可視状態で既読'],
 RESET_TO_DEMO:null,
 SEND_MESSAGE:['../admission/thread.tsx','m.send','送信処理。旧平文経路を使わない'],
 SET_CHANNEL_MESSAGES:['../chat-lab/channel-ui.mjs','lines:[]','会話ごとの履歴。大量履歴の表示は要追加検証'],
 SET_CONNECTION_ERROR:['../chat-lab/friends.mjs','再接続','再接続の試行と手動復帰'],
 SET_MESSAGES_LOADING:['bridge.tsx','data-next-loading','DM・チャンネル初回に原本の3行。低速時や全設定の比較は未了'],
 SET_REPLY_TO:['../admission/thread.tsx','SecureReplyDraft','返信先の指定と解除'],
 SET_ROOM_TYPING:['../chat-lab/friends.mjs',"call('typing'",'本文なしの入力通知'],
 SET_USER_STATUS:['../chat-lab/live-worker.mjs','async pulsePresence(','在席状態は接続から自動更新。旧版の手動操作とは異なる'],
 TOGGLE_PIN_MESSAGE:['../chat-lab/friends.mjs',"cmd:'pin'",'個チャのピンと再読込'],
 TOGGLE_REACTION:['../chat-lab/channel-ui.mjs',"'activity':'like'",'サーバーの反応。DMはheart'],
 UPSERT_SERVER_NICKNAMES:['bridge.tsx','nicknames','別名の表示。全表示箇所の一致は未確認']
};
assert.deepEqual(actions.filter(a=>classify(a)==='直接参照なし').sort(),Object.keys(routes).sort());
const evidence=Object.entries(routes).map(([name,entry])=>{
 if(!entry)return '- '+name+'　'+(name==='EDIT_MESSAGE'?'旧版停止':'デモ専用、対象外');
 const [file,needle,note]=entry;
 assert.ok(readFileSync(new URL(file,import.meta.url),'utf8').includes(needle),name);
 return '- '+name+'　'+file+'　'+note;
});
const lines=['# 元Covoとの移行照合表','','## 40M-9W 直接参照のない'+evidence.length+'操作の対応箇所（静的検査）',...evidence,'',
 '元のファイル、状態操作、APIの固定部分を列挙。参照はビルドまたは文字列の存在のみ。表示・保存・権限・実機の合格を意味しません。動的ルートはまとめて表示。旧コード変更時は差分を確認してから基準を更新する。','',
 ...report(actions),'## 操作（'+actions.length+'）','',...actions.map(a=>'- '+a+'　'+classify(a)),'',
 '## セキュリティAPI（'+paths.length+'）','',...audit(paths),'',
 '## 元ファイル（'+files.length+'）','',...files.map(p=>'- '+p+'　'+(included.has(p)?'出力あり':'個別確認')+'　'+createHash('sha256').update(read(p)).digest('hex').slice(0,16)),''];
console.log({files:files.length,ui:ui.length,actions:actions.length,unmatched:actions.filter(a=>classify(a)==='直接参照なし').length,prefixes:paths.length});
const file=new URL('./inventory.md',import.meta.url);
if(process.argv.includes('--record'))writeFileSync(file,lines.join('\n'));
else assert.ok(readFileSync(file,'utf8').replaceAll('\r\n','\n')===lines.join('\n'),'Migration inventory changed. Review differences.');
