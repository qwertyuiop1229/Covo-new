import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// Keys are literal prefixes extracted from legacy-covo/compat/security-server/http.ts. Dynamic subroutes are noted together.
export const map={
 'account/deletion':['erase.mjs','export async function erase','削除・再認証。復帰とKVをローカル検査。全履歴の消去は未保証'],
 'attachments/':['channel-files.mjs','FROM events','DMの分割添付。旧データは移さない'],
 diagnostics:['control.mjs','function report','診断送信。自動送信の全条件は未照合'],
 'group-attachments/':['channel-files.mjs','JOIN channel_posts','チャンネル添付。KV実機試験は残る'],
 'lifecycle/':['../admission/start.ts','function link','追加・交換・アカウント鍵復元。手動・自動ロックと別タブ解除を確認。自動ロックの実機と復旧管理の全操作は未確認'],
 'linked-dm':['direct-core.mjs',"p.op==='restore'",'端末別復元。旧端末間の全組合せは未確認'],
 'mls/':['channel.mjs',"cmd==='keys'",'鍵配布。旧APIの全操作と同等か未確認'],
 'operations/status':['live-worker.mjs',"p.op==='status'",'通常は認証済み一覧の応答にまとめて反映。登録前の状態表示は残る'],
 'platform/access':['control.mjs',"p.cmd==='restrict'",'利用制限・停止。旧詳細画面との照合は残る'],
 'platform/audit':['authority.mjs','FROM next_audit','権限変更・利用制限の履歴のみ'],
 'platform/diagnostics':['control.mjs',"op==='export'",'診断の閲覧・状態変更・出力。権限別'],
 'platform/grants/':['authority.mjs','INSERT INTO next_grants','既存の審査担当への限定委任、署名候補のみ申請承認を付与。解除時は先に署名権限を停止。再委任・所有者変更は不可'],
 'platform/operations':['moderator.mjs',"p.cmd==='operations'",'送信・添付等の制御。新規申請停止は非公開サービス経由でRulesに同期'],
 'platform/recovery':['moderator.mjs',"p.cmd==='recovery'",'端末集計とDM暗号化履歴の有無。鍵の復元可否は未確認'],
 'platform/reports':['moderator.mjs',"p.cmd==='reports'",'一覧・詳細・対応変更'],
 'platform/servers':['moderator.mjs',"p.cmd==='servers'",'稼働中一覧とページ移動'],
 'platform/servers/':['moderator.mjs',"p.cmd==='serverEdit'",'概要、停止・解除、チャンネル・役職・メンバー管理、削除。一般・子チャンネルのスレッドと運営削除'],
 'platform/storage':['control.mjs',"p.cmd==='storage'",'D1登録の画像と添付の用途別メタデータ。添付は容量と期限を表示'],
 push:['next-push.ts','class NextPush','模擬通知。実機の到達未確認'],
 registration:['../admission/start.ts','function review','新規申請の停止・解除と署名付き承認。Google本番未確認'],
 reports:['moderator.mjs','function submitCase','アルバムは選択画像と任意の隣接画像のID。画像本体は送らない'],
 'retention/':['channel.mjs','pruneMedia','チャンネル保持処理。DMの同等性は未確認'],
 'servers/':['guild.mjs',"cmd==='invite'",'サーバー内管理。管理者全権限は未対応'],
 session:['../admission/gate.ts','function session','本人と端末の照合'],
 'session/resume':['friends.mjs','const resume=','再接続。旧APIの再開条件とは異なる'],
 'session/revoke':['control.mjs','function revoke','D1で即時遮断、次の起動で未完の切断を再実行。非公開WorkerのREST経路を追加。本番認証は未確認']
};
export function audit(paths){
 assert.deepEqual(paths.map(p=>p.slice('/security/v1/'.length)).sort(),Object.keys(map).sort());
 return paths.map(p=>{
  const item=map[p.slice('/security/v1/'.length)];
  if(!item)return '- '+p+'　未接続'+(p.endsWith('platform/servers/')?'（更新・administration・deletion）':'');
  const [file,needle,note]=item;
  assert.ok(readFileSync(new URL('../chat-lab/'+file,import.meta.url),'utf8').includes(needle),file);
  return '- '+p+'　部分対応　'+file+'　'+note;
 });
}
