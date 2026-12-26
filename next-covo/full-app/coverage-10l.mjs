// Runtime evidence is separate from module presence. Never publish console logs.
import {rows} from './review.mjs';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const logs=process.argv.slice(2).map(p=>readFileSync(p,'utf8'));
for(const log of logs)assert.ok(log.includes('Script exited successfully')&&log.includes('40C checks passed'));
assert.ok(logs.some(log=>log.includes('public renderer d53844b5')&&log.includes('authenticated earlier chat module served')&&log.includes('published 7 argument contract DM roundtrip passed')));
const tests=[
 ['ADD_SERVER UPDATE_SERVER_OVERVIEW','guild created and updated'],
 ['ADD_CHANNEL','private delivered'],
 ['DELETE_CHANNEL','channel removal passed'],
 ['ADD_SERVER_EVENT DELETE_SERVER_EVENT TOGGLE_EVENT_RSVP','events UI passed'],
 ['APPLY_PRESENCE_MAP','friend online via active sockets'],
 ['MARK_CHANNEL_READ APPLY_RTDB_READ_STATE','server roundtrip POST including receipt'],
 ['BLOCK_USER','offline block and unblock passed'],
 ['CLOSE_DM_THREAD','hidden DM after reload passed'],
 ['DELETE_SERVER','server delete UI passed'],
 ['RESTORE_CHAT','restored DM passed (pre-recovery reply present once)'],
 ['SELECT_DISCOVER','discovery join passed'],
 ['SEND_MESSAGE SET_CHANNEL_MESSAGES','published 7 argument contract DM roundtrip passed'],
 ['TOGGLE_REACTION','channel join ACL, reaction, read-only, BAN, back to DM passed'],
 ['SET_ROOM_TYPING','typing received'],
 ['TOGGLE_FOLDER','folder creation and removal passed'],
 ['TOGGLE_PIN_MESSAGE','DM pin after reload passed'],
 ['UPDATE_MY_ACCOUNT','account deletion and reauthentication passed'],
 ['UPDATE_MY_PROFILE UPDATE_MY_PROFILE_FULL','profile saved']
];
const local=readFileSync('results/10lremaining.log','utf8');
const backend=readFileSync('results/10lresult.log','utf8')+'\n'+readFileSync('results/10lteam2.log','utf8')+'\n'+readFileSync('results/10lstandard.log','utf8');
const services=[
 ['TOGGLE_MUTE_SERVER SET_CUSTOM_STATUS','custom status and server mute synced'],
 ['KICK_MEMBER','owner protected, kick and fresh invite OK'],
 ['DISMISS_MENTION','83 tied timestamps, hidden sync, stale cursor and replay after deletion OK'],
 ['MARK_DM_READ','DM seen and duplicate OK'],
 ['SET_SERVER_NICKNAME UPSERT_SERVER_NICKNAMES','unchanged nickname notifications 0'],
 ['TOGGLE_MUTE_CHANNEL MARK_SERVER_READ SET_USER_STATUS','profile conflict, multi-device mute, read all and revoked channel OK'],
 ['DELETE_SERVER_ROLE UPSERT_SERVER_ROLE SET_MEMBER_ROLES','role delegation, hierarchy and revocation OK'],
 ['UPDATE_CHANNEL','delete batch reads/writes'],
 ['DELETE_MESSAGE','reply protection, explicit withdrawal and pins passed']
];
const evidence=new Map();
assert.ok(local.includes('local seven reducer transitions passed'));
for(const key of 'DISCONNECT_VOICE SET_VOICE_VIEW_OPEN TOGGLE_CAMERA TOGGLE_DEAFEN TOGGLE_MEMBER_LIST TOGGLE_MUTE TOGGLE_SCREENSHARE'.split(' '))evidence.set(key,'元の状態更新のみ（機器・表示は別）');
assert.equal(local.split('reply selected and cancelled').length-1,8);
evidence.set('SET_REPLY_TO','長押し・右クリックから返信選択と取消 8条件');
assert.ok(backend.includes('loading to thread OK')&&backend.includes('network retry and permission cancellation OK'));
evidence.set('SET_MESSAGES_LOADING','単体 DOM 3行と会話への切替、寸法は未測定');
evidence.set('SET_CONNECTION_ERROR','完了処理の再試行とキャンセルのみ、全エラー表示は未確認');
for(const [names,marker] of services){
 assert.ok(backend.includes(marker),marker);
 for(const name of names.split(' '))evidence.set(name,'D1試験　'+marker);
}
for(const [names,marker] of tests){
 assert.ok(logs.some(l=>l.includes(marker)),marker);
 for(const name of names.split(' '))evidence.set(name,marker);
}
const partial=rows.filter(r=>r[1]==='部分');
assert.equal(partial.length,49);
for(const key of evidence.keys())assert.ok(partial.some(r=>r[0]===key),key);
const out=['# 40M-10L　49操作の照合','','公開中の10Iチャットモジュールと候補版をローカルで混在。追加で候補版同士の端末交換を試験。下の記録は関連するシナリオの到達点で、各操作の全条件の合格を意味しません。詳細な配信経路は trace.md を参照。','','| 操作 | 関連する今回のブラウザー・D1試験 | 実装範囲と残り |','|---|---|---|'];
for(const [key,,detail] of partial)out.push('| '+key+' | '+(evidence.get(key)??'個別の動作証跡なし')+' | '+detail+' |');
writeFileSync('coverage-10l.md',out.join('\n')+'\n');
console.log('related scenario',evidence.size,'remaining',49-evidence.size);
