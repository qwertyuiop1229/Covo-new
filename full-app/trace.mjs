// Verify the mapped module is actually in a candidate graph, not just present on disk.
import {routes} from './inventory.mjs';
import {map} from './api-routes.mjs';
import {options} from './build.mjs';
import {adapted} from './original-view.mjs';
import {build} from 'esbuild';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,relative} from 'node:path';
import assert from 'node:assert/strict';
const read=p=>readFileSync(p,'utf8').replaceAll('\r\n','\n');
const opts=options(true,true,true);
const entries=['../admission/start.ts','../chat-lab/friends.mjs','../chat-lab/live-worker.mjs','../chat-lab/private-admin.mjs'];
const graphs=await Promise.all(entries.map(async(entry,i)=>{
 const result=await build({entryPoints:[entry],jsx:'automatic',format:'esm',bundle:true,write:false,minify:true,metafile:true,
 ...(i?{external:['./private.generated.txt']}:{...opts,define:{...opts.define,LOCAL:'false',TRUSTED_PIN:JSON.stringify(read('../admission/reviewer.pub').trim())}})});
 return new Set(Object.entries(Object.values(result.metafile.outputs)[0].inputs).filter(([,x])=>x.bytesInOutput).map(([p])=>resolve(p)));
}));
const lines=['# 40M-10M 操作と配信先の照合','','実際の出力に含まれるモジュールと処理の位置。全分岐の動作保証ではありません。','','| 操作・旧経路 | 新環境の出力 | 対応位置 | 確認範囲と残り |','|---|---|---|---|'];
let count=0;
for(const [table,root] of [[routes,'.'],[map,'../chat-lab']])for(const [action,row] of Object.entries(table)){
 if(!row){
  const legacy=read('../src/hooks/useCovoSession.ts');
  assert.ok(action==='EDIT_MESSAGE'?/case 'EDIT_MESSAGE':\s*rawDispatch\(\{ type: 'SHOW_TOAST', message: MESSAGE_WRITES_PAUSED/.test(legacy):action==='RESET_TO_DEMO'&&legacy.includes("type: 'RESET_TO_DEMO'"));
  lines.push('| '+action+' | 対象外 | useCovoSession.ts | '+(action==='EDIT_MESSAGE'?'旧版でも編集停止':'デモ用')+' |');continue
 }
 const [file,needle,note]=row,path=resolve(root,file);
 const source=file.endsWith('thread.tsx')?adapted():read(path);
 const sources=graphs.flatMap((g,i)=>g.has(path)?[['画面','承認後モジュール','Worker','非公開Worker'][i]]:[]);
 const index=source.indexOf(needle);
 if(index<0||!sources.length)console.log('UNRESOLVED',action,file,index,sources);
 else count++;
 lines.push('| '+action+' | '+sources.join('、')+' | '+relative('.',path).replaceAll('\\','/')+':'+source.slice(0,index).split('\n').length+' | '+note+' |');
}
console.log('connected modules with markers',count,'of 40');
assert.equal(count,40);
import {rows} from './review.mjs';

const direct=rows.map(r=>r[0]).filter(a=>!Object.hasOwn(routes,a)).sort();
lines.push('','## 元の画面からの直接参照（動作合格数ではありません）','');
assert.ok(graphs.some(g=>g.has(resolve('bridge.tsx'))));
for(const name of direct){
 const file=read('bridge.tsx').includes("'"+name+"'")?'bridge.tsx':'directory.ts';
 const line=read(file).split('\n').findIndex(l=>l.includes("'"+name+"'"))+1;
 assert.ok(line&&graphs.some(g=>g.has(resolve(file))),name);
 lines.push('- '+name+'　'+file+':'+line);
}
console.log('direct',direct.length,'indirect',Object.values(routes).filter(Boolean).length);
assert.equal(direct.length,35);
lines.push('','## 管理対象を指定する旧APIの内訳','','| 旧URLの分岐 | Workerの処理 |','|---|---|');
for(const [legacy,cmd] of Object.entries({platformServerRoute:'serverEdit',platformAdminRoute:'serverAdmin',deletionRoute:'serverDelete',grantRoute:'grants'})){
 const old=read('../legacy-covo/compat/security-server/http.ts').split('\n').find(line=>line.includes('const '+legacy+' ='));
 assert.ok(old&&read('../chat-lab/live-worker.mjs').includes("'"+cmd+"'"),legacy);
 lines.push('| '+legacy+' | '+cmd+' |');
}
lines.push('','## ブラウザーで確認した範囲','','- フレンドの接続、入力中、同時送信、通信復帰、DMピン留めの再読込、サーバー既読、非公開チャンネルの権限解除、サーバー削除。','- 登録承認、回復コード、管理者による端末承認、復元後の個チャ・一般チャンネルでの往復。','- 通報、制限、監査ログ、運営権限の付与と解除、診断、削除中断と再開。通知は模擬登録、Chromiumでの模擬受信、クリック先8条件（遅延時の識別子を含む）。自動ロック1分の前後を時刻模擬で確認。手動ロックで2タブの会話を閉じ、再認証で再開。','- チャット画面の比較は375pxと1280pxで2種類の表示。読込中の表示、全ニックネーム表示、端末固有操作や旧APIの全入力の同等性は未確認。');
const text=lines.join('\n')+'\n';
if(process.argv.includes('--record'))writeFileSync('trace.md',text);else assert.equal(read('trace.md'),text);
