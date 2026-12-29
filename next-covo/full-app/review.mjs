import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
const base=new URL('../../src/',import.meta.url);
const files=readdirSync(base,{recursive:true}).map(p=>p.replaceAll('\\','/')).filter(p=>/\.tsx?$/.test(p)&&!p.includes('.test.')&&p!=='state/covoReducer.ts').map(p=>[p,readFileSync(new URL(p,base),'utf8').split(/\r?\n/)]);
const groups=[
 ['ADD_SERVER','部分','元の作成フォーム → friends.mjs → guild.mjs create。招待一覧との共存を要確認'],
 ['ADD_CHANNEL UPDATE_CHANNEL DELETE_CHANNEL','部分','team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない'],
 ['ADD_SERVER_EVENT DELETE_SERVER_EVENT TOGGLE_EVENT_RSVP','部分','作成・回答・削除を保存。日時通知と競合時の案内は未確認'],
 ['APPLY_PRESENCE_MAP SET_USER_STATUS SET_CUSTOM_STATUS','部分','フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認'],
 ['APPLY_RTDB_READ_STATE MARK_CHANNEL_READ MARK_DM_READ','部分','friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合'],
 ['MARK_SERVER_READ DISMISS_MENTION','部分','閲覧可能な投稿まで端末別に一括既読。受信ボックス表示時に端末で復号。非表示をD1に保存。過去のロール構成は未保持'],
 ['BLOCK_USER','部分','フレンド解除・ブロック・解除を接続。解除後は自動再登録しない。切断・復帰時のローカルDM整理を検証。長期実機は未確認'],
 ['CLOSE_DM_THREAD','部分','D1で非表示を同期しフレンドから再表示。競合は要検証'],
 ['DELETE_MESSAGE','部分','DM・一般で暗号化投稿の取り消し。旧平文データは移さない'],
 ['DELETE_SERVER','部分','所有者と版を検査して一括削除。外部KVの完了確認は別'],
 ['UPDATE_SERVER_OVERVIEW','部分','所有者・委任された担当者による名前・色・説明の保存と競合拒否。D1の名前は40文字上限、元画面は50文字'],
 ['DELETE_SERVER_ROLE UPSERT_SERVER_ROLE','部分','元の編集画面から表示順・色・別表示と限定チャンネルの投稿・投稿管理を保存。絵文字・スタンプの追加と管理を分離。サーバー概要の編集権限を分離。下位ロール管理を条件付きで委任。招待設定値を保持。既定メンバーに招待権限あり。全権限委任は未対応'],
 ['SET_MEMBER_ROLES KICK_MEMBER','部分','guild-ui.mjs → guild.mjs role/kick。限定チャンネルへのロール付与に対応。元のメンバー一覧と検索、ロール付与・解除を接続。所有者のタイムアウト・解除・BANを接続。委任や階層制御は残る'],
 ['DISCONNECT_VOICE SET_VOICE_VIEW_OPEN TOGGLE_CAMERA TOGGLE_DEAFEN TOGGLE_MUTE TOGGLE_SCREENSHARE','部分','元の端末内表示状態のみ。通話や機器の動作は未確認'],
 ['EDIT_MESSAGE','旧版停止','useCovoSession でも通常送信と編集が停止中。暗号化編集は未対応'],
 ['RESET_TO_DEMO','対象外','認証中のデモデータ混入を禁止'],
 ['RESTORE_CHAT','部分','端末ごとに最後の会話を保存し再認可。全復帰経路は未検証'],
 ['SELECT_DISCOVER','部分','元画面の招待コード・URLから本人宛の招待に参加'],
 ['SEND_MESSAGE SET_CHANNEL_MESSAGES SET_MESSAGES_LOADING SET_CONNECTION_ERROR','部分','旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当'],
 ['SET_REPLY_TO TOGGLE_REACTION','部分','thread.tsx と各会話の操作。メニューの完全一致は未確認'],
 ['SET_ROOM_TYPING','部分','参加権限を確認し本文なしで通知。複数人は個別に6秒で消去。長文継続は未完'],
 ['SET_SERVER_NICKNAME UPSERT_SERVER_NICKNAMES','部分','本人のサーバー別名をD1に保存、一覧から取得。投稿者名の全表示箇所は未照合'],
 ['TOGGLE_FOLDER','部分','作成・移動・取り出しと開閉をD1へ保存。最後のサーバーを取り出すと空フォルダーを削除。並べ替えと別端末への反映・再読込を確認'],
 ['TOGGLE_MEMBER_LIST','部分','元のMemberListを接続。スマホでは一時表示。全権限の表示は未照合'],
 ['TOGGLE_MUTE_CHANNEL TOGGLE_MUTE_SERVER','部分','元のメニューと端末内の保存・タブ間同期。アカウント単位のミュート保存と模擬配信。競合時・実配信は未確認'],
 ['TOGGLE_PIN_MESSAGE','部分','個チャ・一般のピンと一覧。個チャは再読込と取り消し時の解除を検査。旧投稿の一覧は未確認'],
 ['UPDATE_MY_ACCOUNT','部分','LinkedMethods によるログイン方法の追加。ID・表示名・パスワードを接続。削除とパスワード再認証をエミュレーターで検証。Google実機、障害復帰が残る'],
 ['UPDATE_MY_PROFILE UPDATE_MY_PROFILE_FULL','部分','本人の編集をD1で競合検出。フレンドの差分取得。画像サイズ上限と全画面反映が残る']
];
const scope={
 ADD_SERVER_EVENT:'community.mjs / flow.mjs',DELETE_SERVER:'../chat-lab/checks/channel-check.mjs / community.mjs',
 RESTORE_CHAT:'friends.mjs / flow.mjs',SELECT_DISCOVER:'actions.ts / friends.mjs',TOGGLE_FOLDER:'bridge.tsx',
 APPLY_PRESENCE_MAP:'flow.mjs / live-worker.mjs',MARK_SERVER_READ:'../chat-lab/checks/channel-check.mjs / mentions.ts',
 SET_ROOM_TYPING:'flow.mjs / social.mjs',SET_SERVER_NICKNAME:'../chat-lab/checks/channel-check.mjs',UPDATE_MY_PROFILE:'flow.mjs / ../chat-lab/checks/channel-check.mjs',
 ADD_SERVER:'flow.mjs',ADD_CHANNEL:'flow.mjs / ../chat-lab/checks/channel-check.mjs',APPLY_RTDB_READ_STATE:'flow.mjs / checks/push-check.mjs',
 BLOCK_USER:'../chat-lab/checks/contacts-check.mjs / flow.mjs',CLOSE_DM_THREAD:'flow.mjs',DELETE_MESSAGE:'../chat-lab/checks/channel-check.mjs',UPDATE_SERVER_OVERVIEW:'flow.mjs',
 DELETE_SERVER_ROLE:'../chat-lab/checks/channel-check.mjs',SET_MEMBER_ROLES:'flow.mjs / ../chat-lab/checks/channel-check.mjs',DISCONNECT_VOICE:'bridge.tsx',
 SEND_MESSAGE:'flow.mjs',SET_REPLY_TO:'thread.tsx',TOGGLE_MEMBER_LIST:'bridge.tsx',TOGGLE_MUTE_CHANNEL:'bridge.tsx / checks/push-check.mjs',
 TOGGLE_PIN_MESSAGE:'channel-ui.mjs / ../chat-lab/checks/contacts-check.mjs / flow.mjs',UPDATE_MY_ACCOUNT:'auth-ui.tsx'
};
export const rows=groups.flatMap(([keys,state,detail])=>keys.split(' ').map(key=>{
 const evidence=scope[keys.split(' ')[0]];
 assert.equal(!!evidence,state==='部分',key);
 for(const file of evidence?.split(' / ')??[]){
  assert.ok(['./','../chat-lab/','../admission/'].some(dir=>{try{return !!readFileSync(new URL(dir+file,import.meta.url)).length}catch{return false}}),file);
 }
 return [key,state,detail,evidence??'—'];
})).sort(([a],[b])=>a.localeCompare(b));
assert.equal(new Set(rows.map(r=>r[0])).size,51);
assert.equal(rows.length,51);
export function report(actions){
 const counts={};
 const table=rows.map(([key,state,detail,evidence])=>{
  assert.ok(actions.includes(key),key);
  counts[state]=(counts[state]??0)+1;
  const refs=files.flatMap(([p,lines])=>{
   const n=lines.findIndex(x=>x.includes("'"+key+"'")||x.includes('"'+key+'"'));
   return n<0?[]:[p+':'+(n+1)];
  });
  return '| '+[key,state,detail,evidence,refs.join('、')||'reducer 定義のみ・動的呼出要確認'].join(' | ')+' |';
 });
 console.log(counts);
 return ['## 40M-10L 再照合（旧51操作）','元コードの各ファイルで最初の文字列参照を記載。部分は実装の一部が存在することを示し、通し試験の合格数ではない。','','| 操作 | 判定 | 新環境での対応と残り | 関連実装・試験（グループ単位） | 元src内の参照 |','|---|---|---|---|---|',...table,''];
}
