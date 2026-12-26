# 40M-10M 操作と配信先の照合

実際の出力に含まれるモジュールと処理の位置。全分岐の動作保証ではありません。

| 操作・旧経路 | 新環境の出力 | 対応位置 | 確認範囲と残り |
|---|---|---|---|
| APPLY_PRESENCE_MAP | 画面 | bridge.tsx:87 | 接続中のフレンド。実機の休止は未検証 |
| APPLY_RTDB_READ_STATE | 承認後モジュール | ../chat-lab/channel-ui.mjs:102 | D1既読と画面更新。RTDBは接続しない |
| DELETE_MESSAGE | 承認後モジュール | ../chat-lab/friends.mjs:730 | 暗号化DM取り消し。添付の物理消去は別途 |
| EDIT_MESSAGE | 対象外 | useCovoSession.ts | 旧版でも編集停止 |
| MARK_DM_READ | 承認後モジュール | ../chat-lab/friends.mjs:694 | 表示中の会話と可視状態で既読 |
| RESET_TO_DEMO | 対象外 | useCovoSession.ts | デモ用 |
| SEND_MESSAGE | 画面 | ../admission/thread.tsx:104 | 送信処理。旧平文経路を使わない |
| SET_CHANNEL_MESSAGES | 承認後モジュール | ../chat-lab/channel-ui.mjs:154 | 会話ごとの履歴。大量履歴の表示は要追加検証 |
| SET_CONNECTION_ERROR | 承認後モジュール | ../chat-lab/friends.mjs:805 | 再接続の試行と手動復帰 |
| SET_MESSAGES_LOADING | 画面 | bridge.tsx:40 | DM・チャンネル初回に原本の3行。低速時や全設定の比較は未了 |
| SET_REPLY_TO | 画面 | ../admission/thread.tsx:23 | 返信先の指定と解除 |
| SET_ROOM_TYPING | 承認後モジュール | ../chat-lab/friends.mjs:887 | 本文なしの入力通知 |
| TOGGLE_PIN_MESSAGE | 承認後モジュール | ../chat-lab/friends.mjs:717 | 個チャのピンと再読込 |
| TOGGLE_REACTION | 承認後モジュール | ../chat-lab/channel-ui.mjs:111 | サーバーの反応。DMはheart |
| UPSERT_SERVER_NICKNAMES | 画面 | bridge.tsx:127 | 別名の表示。全表示箇所の一致は未確認 |
| account/deletion | Worker | ../chat-lab/erase.mjs:2 | 削除・再認証。復帰とKVをローカル検査。全履歴の消去は未保証 |
| attachments/ | Worker | ../chat-lab/channel-files.mjs:35 | DMの分割添付。旧データは移さない |
| diagnostics | Worker | ../chat-lab/control.mjs:4 | 診断送信。自動送信の全条件は未照合 |
| group-attachments/ | Worker | ../chat-lab/channel-files.mjs:18 | チャンネル添付。KV実機試験は残る |
| lifecycle/ | 画面 | ../admission/start.ts:234 | 追加・交換・アカウント鍵復元。手動・自動ロックと別タブ解除を確認。自動ロックの実機と復旧管理の全操作は未確認 |
| linked-dm | Worker | ../chat-lab/direct-core.mjs:105 | 端末別復元。旧端末間の全組合せは未確認 |
| mls/ | Worker | ../chat-lab/channel.mjs:33 | 鍵配布。旧APIの全操作と同等か未確認 |
| operations/status | Worker | ../chat-lab/live-worker.mjs:296 | 通常は認証済み一覧の応答にまとめて反映。登録前の状態表示は残る |
| platform/access | Worker | ../chat-lab/control.mjs:75 | 利用制限・停止。旧詳細画面との照合は残る |
| platform/audit | Worker | ../chat-lab/authority.mjs:42 | 権限変更・利用制限の履歴のみ |
| platform/diagnostics | Worker | ../chat-lab/control.mjs:93 | 診断の閲覧・状態変更・出力。権限別 |
| platform/grants/ | Worker | ../chat-lab/authority.mjs:91 | 既存の審査担当への限定委任、署名候補のみ申請承認を付与。解除時は先に署名権限を停止。再委任・所有者変更は不可 |
| platform/operations | Worker | ../chat-lab/moderator.mjs:74 | 送信・添付等の制御。新規申請停止は非公開サービス経由でRulesに同期 |
| platform/recovery | Worker | ../chat-lab/moderator.mjs:91 | 端末集計とDM暗号化履歴の有無。鍵の復元可否は未確認 |
| platform/reports | Worker | ../chat-lab/moderator.mjs:56 | 一覧・詳細・対応変更 |
| platform/servers | Worker | ../chat-lab/moderator.mjs:70 | 稼働中一覧とページ移動 |
| platform/servers/ | Worker | ../chat-lab/moderator.mjs:105 | 概要、停止・解除、チャンネル・役職・メンバー管理、削除。一般・子チャンネルのスレッドと運営削除 |
| platform/storage | Worker | ../chat-lab/control.mjs:41 | 添付の容量と期限。D1登録分のみ。KV孤立物の一覧は未対応 |
| push | Worker | ../chat-lab/next-push.ts:30 | 模擬通知。実機の到達未確認 |
| registration | 画面 | ../admission/start.ts:153 | 新規申請の停止・解除と署名付き承認。Google本番未確認 |
| reports | Worker | ../chat-lab/moderator.mjs:8 | アルバムは選択画像と任意の隣接画像のID。画像本体は送らない |
| retention/ | Worker | ../chat-lab/channel.mjs:80 | チャンネル保持処理。DMの同等性は未確認 |
| servers/ | Worker | ../chat-lab/guild.mjs:100 | サーバー内管理。管理者全権限は未対応 |
| session | Worker | ../admission/gate.ts:28 | 本人と端末の照合 |
| session/resume | 承認後モジュール | ../chat-lab/friends.mjs:870 | 再接続。旧APIの再開条件とは異なる |
| session/revoke | Worker | ../chat-lab/control.mjs:13 | D1で即時遮断、次の起動で未完の切断を再実行。非公開WorkerのREST経路を追加。本番認証は未確認 |

## 元の画面からの直接参照（動作合格数ではありません）

- ADD_CHANNEL　bridge.tsx:271
- ADD_SERVER　bridge.tsx:61
- ADD_SERVER_EVENT　bridge.tsx:188
- BLOCK_USER　bridge.tsx:61
- CLOSE_DM_THREAD　bridge.tsx:233
- DELETE_CHANNEL　bridge.tsx:271
- DELETE_SERVER　bridge.tsx:188
- DELETE_SERVER_EVENT　bridge.tsx:188
- DELETE_SERVER_ROLE　bridge.tsx:248
- DISCONNECT_VOICE　bridge.tsx:63
- DISMISS_MENTION　bridge.tsx:228
- KICK_MEMBER　bridge.tsx:248
- MARK_CHANNEL_READ　bridge.tsx:224
- MARK_SERVER_READ　bridge.tsx:224
- RESTORE_CHAT　bridge.tsx:159
- SELECT_DISCOVER　bridge.tsx:157
- SET_CUSTOM_STATUS　bridge.tsx:209
- SET_MEMBER_ROLES　bridge.tsx:248
- SET_SERVER_NICKNAME　bridge.tsx:203
- SET_USER_STATUS　bridge.tsx:209
- SET_VOICE_VIEW_OPEN　bridge.tsx:63
- TOGGLE_CAMERA　bridge.tsx:63
- TOGGLE_DEAFEN　bridge.tsx:63
- TOGGLE_EVENT_RSVP　bridge.tsx:188
- TOGGLE_FOLDER　bridge.tsx:179
- TOGGLE_MEMBER_LIST　bridge.tsx:32
- TOGGLE_MUTE　bridge.tsx:63
- TOGGLE_MUTE_CHANNEL　bridge.tsx:295
- TOGGLE_MUTE_SERVER　bridge.tsx:295
- TOGGLE_SCREENSHARE　bridge.tsx:63
- UPDATE_CHANNEL　bridge.tsx:271
- UPDATE_MY_ACCOUNT　bridge.tsx:202
- UPDATE_MY_PROFILE　bridge.tsx:209
- UPDATE_MY_PROFILE_FULL　bridge.tsx:203
- UPDATE_SERVER_OVERVIEW　bridge.tsx:286
- UPSERT_SERVER_ROLE　bridge.tsx:248

## 管理対象を指定する旧APIの内訳

| 旧URLの分岐 | Workerの処理 |
|---|---|
| platformServerRoute | serverEdit |
| platformAdminRoute | serverAdmin |
| deletionRoute | serverDelete |
| grantRoute | grants |

## ブラウザーで確認した範囲

- フレンドの接続、入力中、同時送信、通信復帰、DMピン留めの再読込、サーバー既読、非公開チャンネルの権限解除、サーバー削除。
- 登録承認、回復コード、管理者による端末承認、復元後の個チャ・一般チャンネルでの往復。
- 通報、制限、監査ログ、運営権限の付与と解除、診断、削除中断と再開。通知は模擬登録、Chromiumでの模擬受信、クリック先8条件（遅延時の識別子を含む）。自動ロック1分の前後を時刻模擬で確認。手動ロックで2タブの会話を閉じ、再認証で再開。
- チャット画面の比較は375pxと1280pxで2種類の表示。読込中の表示、全ニックネーム表示、端末固有操作や旧APIの全入力の同等性は未確認。
