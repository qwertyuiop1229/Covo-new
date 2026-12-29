# 40M-10M 操作と配信先の照合

実際の出力に含まれるモジュールと処理の位置。全分岐の動作保証ではありません。

| 操作・旧経路 | 新環境の出力 | 対応位置 | 確認範囲と残り |
|---|---|---|---|
| APPLY_PRESENCE_MAP | 画面 | bridge.tsx:125 | 接続中のフレンド。実機の休止は未検証 |
| APPLY_RTDB_READ_STATE | 承認後モジュール | ../chat-lab/channel-ui.mjs:168 | D1既読と画面更新。RTDBは接続しない |
| DELETE_MESSAGE | 承認後モジュール | ../chat-lab/friends.mjs:1074 | 暗号化DM取り消し。添付の物理消去は別途 |
| EDIT_MESSAGE | 対象外 | useCovoSession.ts | 旧版でも編集停止 |
| MARK_DM_READ | 承認後モジュール | ../chat-lab/friends.mjs:1018 | 表示中の会話と可視状態で既読 |
| RESET_TO_DEMO | 対象外 | useCovoSession.ts | デモ用 |
| SEND_MESSAGE | 画面 | ../admission/thread.tsx:381 | 送信処理。旧平文経路を使わない |
| SET_CHANNEL_MESSAGES | 承認後モジュール | ../chat-lab/channel-ui.mjs:234 | 会話ごとの履歴。大量履歴の表示は要追加検証 |
| SET_CONNECTION_ERROR | 承認後モジュール | ../chat-lab/friends.mjs:1151 | 再接続の試行と手動復帰 |
| SET_MESSAGES_LOADING | 画面 | bridge.tsx:59 | DM・チャンネル初回に原本の3行。低速時や全設定の比較は未了 |
| SET_REPLY_TO | 画面 | ../admission/thread.tsx:32 | 返信先の指定と解除 |
| SET_ROOM_TYPING | 承認後モジュール | ../chat-lab/friends.mjs:1309 | 本文なしの入力通知 |
| SET_USER_STATUS | Worker | ../chat-lab/live-worker.mjs:563 | 在席状態は接続から自動更新。旧版の手動操作とは異なる |
| TOGGLE_PIN_MESSAGE | 承認後モジュール | ../chat-lab/friends.mjs:1059 | 個チャのピンと再読込 |
| TOGGLE_REACTION | 承認後モジュール | ../chat-lab/channel-ui.mjs:183 | サーバーの反応。DMはheart |
| UPSERT_SERVER_NICKNAMES | 画面 | bridge.tsx:184 | 別名の表示。全表示箇所の一致は未確認 |
| account/deletion | Worker | ../chat-lab/erase.mjs:2 | 削除・再認証。復帰とKVをローカル検査。全履歴の消去は未保証 |
| attachments/ | Worker | ../chat-lab/channel-files.mjs:28 | DMの分割添付。旧データは移さない |
| diagnostics | Worker | ../chat-lab/control.mjs:7 | 診断送信。自動送信の全条件は未照合 |
| group-attachments/ | Worker | ../chat-lab/channel-files.mjs:19 | チャンネル添付。KV実機試験は残る |
| lifecycle/ | 画面 | ../admission/start.ts:344 | 追加・交換・アカウント鍵復元。手動・自動ロックと別タブ解除を確認。自動ロックの実機と復旧管理の全操作は未確認 |
| linked-dm | Worker | ../chat-lab/direct-core.mjs:132 | 端末別復元。旧端末間の全組合せは未確認 |
| mls/ | Worker | ../chat-lab/channel.mjs:128 | 鍵配布。旧APIの全操作と同等か未確認 |
| operations/status | Worker | ../chat-lab/live-worker.mjs:828 | 通常は認証済み一覧の応答にまとめて反映。登録前の状態表示は残る |
| platform/access | Worker | ../chat-lab/control.mjs:78 | 利用制限・停止。旧詳細画面との照合は残る |
| platform/audit | Worker | ../chat-lab/authority.mjs:46 | 権限変更・利用制限の履歴のみ |
| platform/diagnostics | Worker | ../chat-lab/control.mjs:103 | 診断の閲覧・状態変更・出力。権限別 |
| platform/grants/ | Worker | ../chat-lab/authority.mjs:117 | 既存の審査担当への限定委任、署名候補のみ申請承認を付与。解除時は先に署名権限を停止。再委任・所有者変更は不可 |
| platform/operations | Worker | ../chat-lab/moderator.mjs:80 | 送信・添付等の制御。新規申請停止は非公開サービス経由でRulesに同期 |
| platform/recovery | Worker | ../chat-lab/moderator.mjs:100 | 端末集計とDM暗号化履歴の有無。鍵の復元可否は未確認 |
| platform/reports | Worker | ../chat-lab/moderator.mjs:62 | 一覧・詳細・対応変更 |
| platform/servers | Worker | ../chat-lab/moderator.mjs:76 | 稼働中一覧とページ移動 |
| platform/servers/ | Worker | ../chat-lab/moderator.mjs:114 | 概要、停止・解除、チャンネル・役職・メンバー管理、削除。一般・子チャンネルのスレッドと運営削除 |
| platform/storage | Worker | ../chat-lab/control.mjs:58 | D1登録の画像と添付の用途別メタデータ。添付は容量と期限を表示 |
| push | Worker | ../chat-lab/next-push.ts:38 | 模擬通知。実機の到達未確認 |
| registration | 画面 | ../admission/start.ts:217 | 新規申請の停止・解除と署名付き承認。Google本番未確認 |
| reports | Worker | ../chat-lab/moderator.mjs:8 | アルバムは選択画像と任意の隣接画像のID。画像本体は送らない |
| retention/ | Worker | ../chat-lab/channel.mjs:189 | チャンネル保持処理。DMの同等性は未確認 |
| servers/ | Worker | ../chat-lab/guild.mjs:140 | サーバー内管理。管理者全権限は未対応 |
| session | Worker | ../admission/gate.ts:29 | 本人と端末の照合 |
| session/resume | 承認後モジュール | ../chat-lab/friends.mjs:724 | 再接続。旧APIの再開条件とは異なる |
| session/revoke | Worker | ../chat-lab/control.mjs:30 | D1で即時遮断、次の起動で未完の切断を再実行。非公開WorkerのREST経路を追加。本番認証は未確認 |

## 元の画面からの直接参照（動作合格数ではありません）

- ADD_CHANNEL　bridge.tsx:386
- ADD_SERVER　bridge.tsx:97
- ADD_SERVER_EVENT　bridge.tsx:295
- BLOCK_USER　bridge.tsx:97
- CLOSE_DM_THREAD　bridge.tsx:352
- DELETE_CHANNEL　bridge.tsx:386
- DELETE_SERVER　bridge.tsx:295
- DELETE_SERVER_EVENT　bridge.tsx:295
- DELETE_SERVER_ROLE　bridge.tsx:367
- DISCONNECT_VOICE　bridge.tsx:99
- DISMISS_MENTION　bridge.tsx:347
- KICK_MEMBER　bridge.tsx:367
- MARK_CHANNEL_READ　bridge.tsx:336
- MARK_SERVER_READ　bridge.tsx:261
- RESTORE_CHAT　bridge.tsx:266
- SELECT_DISCOVER　bridge.tsx:264
- SET_CUSTOM_STATUS　bridge.tsx:320
- SET_MEMBER_ROLES　bridge.tsx:367
- SET_SERVER_NICKNAME　bridge.tsx:310
- SET_VOICE_VIEW_OPEN　bridge.tsx:99
- TOGGLE_CAMERA　bridge.tsx:99
- TOGGLE_DEAFEN　bridge.tsx:99
- TOGGLE_EVENT_RSVP　bridge.tsx:295
- TOGGLE_FOLDER　bridge.tsx:286
- TOGGLE_MEMBER_LIST　bridge.tsx:46
- TOGGLE_MUTE　bridge.tsx:99
- TOGGLE_MUTE_CHANNEL　bridge.tsx:417
- TOGGLE_MUTE_SERVER　bridge.tsx:417
- TOGGLE_SCREENSHARE　bridge.tsx:99
- UPDATE_CHANNEL　bridge.tsx:386
- UPDATE_MY_ACCOUNT　bridge.tsx:309
- UPDATE_MY_PROFILE　bridge.tsx:320
- UPDATE_MY_PROFILE_FULL　bridge.tsx:310
- UPDATE_SERVER_OVERVIEW　bridge.tsx:401
- UPSERT_SERVER_ROLE　bridge.tsx:367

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
