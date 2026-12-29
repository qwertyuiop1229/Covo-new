# 元Covoとの移行照合表

## 40M-9W 直接参照のない16操作の対応箇所（静的検査）
- APPLY_PRESENCE_MAP　bridge.tsx　接続中のフレンド。実機の休止は未検証
- APPLY_RTDB_READ_STATE　../chat-lab/channel-ui.mjs　D1既読と画面更新。RTDBは接続しない
- DELETE_MESSAGE　../chat-lab/friends.mjs　暗号化DM取り消し。添付の物理消去は別途
- EDIT_MESSAGE　旧版停止
- MARK_DM_READ　../chat-lab/friends.mjs　表示中の会話と可視状態で既読
- RESET_TO_DEMO　デモ専用、対象外
- SEND_MESSAGE　../admission/thread.tsx　送信処理。旧平文経路を使わない
- SET_CHANNEL_MESSAGES　../chat-lab/channel-ui.mjs　会話ごとの履歴。大量履歴の表示は要追加検証
- SET_CONNECTION_ERROR　../chat-lab/friends.mjs　再接続の試行と手動復帰
- SET_MESSAGES_LOADING　bridge.tsx　DM・チャンネル初回に原本の3行。低速時や全設定の比較は未了
- SET_REPLY_TO　../admission/thread.tsx　返信先の指定と解除
- SET_ROOM_TYPING　../chat-lab/friends.mjs　本文なしの入力通知
- SET_USER_STATUS　../chat-lab/live-worker.mjs　在席状態は接続から自動更新。旧版の手動操作とは異なる
- TOGGLE_PIN_MESSAGE　../chat-lab/friends.mjs　個チャのピンと再読込
- TOGGLE_REACTION　../chat-lab/channel-ui.mjs　サーバーの反応。DMはheart
- UPSERT_SERVER_NICKNAMES　bridge.tsx　別名の表示。全表示箇所の一致は未確認

元のファイル、状態操作、APIの固定部分を列挙。参照はビルドまたは文字列の存在のみ。表示・保存・権限・実機の合格を意味しません。動的ルートはまとめて表示。旧コード変更時は差分を確認してから基準を更新する。

## 40M-10L 再照合（旧51操作）
元コードの各ファイルで最初の文字列参照を記載。部分は実装の一部が存在することを示し、通し試験の合格数ではない。

| 操作 | 判定 | 新環境での対応と残り | 関連実装・試験（グループ単位） | 元src内の参照 |
|---|---|---|---|---|
| ADD_CHANNEL | 部分 | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない | flow.mjs / ../chat-lab/checks/channel-check.mjs | components/ModalsAndPopovers.tsx:465、hooks/useCovoSession.ts:1432 |
| ADD_SERVER | 部分 | 元の作成フォーム → friends.mjs → guild.mjs create。招待一覧との共存を要確認 | flow.mjs | components/ModalsAndPopovers.tsx:205、hooks/useCovoSession.ts:1354 |
| ADD_SERVER_EVENT | 部分 | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 | community.mjs / flow.mjs | components/ModalsAndPopovers.tsx:1296、hooks/useCovoSession.ts:1480 |
| APPLY_PRESENCE_MAP | 部分 | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 | flow.mjs / live-worker.mjs | hooks/useCovoSession.ts:372 |
| APPLY_RTDB_READ_STATE | 部分 | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 | flow.mjs / checks/push-check.mjs | hooks/useCovoSession.ts:247 |
| BLOCK_USER | 部分 | フレンド解除・ブロック・解除を接続。解除後は自動再登録しない。切断・復帰時のローカルDM整理を検証。長期実機は未確認 | ../chat-lab/checks/contacts-check.mjs / flow.mjs | components/ModalsAndPopovers.tsx:1839、hooks/useCovoSession.ts:1584 |
| CLOSE_DM_THREAD | 部分 | D1で非表示を同期しフレンドから再表示。競合は要検証 | flow.mjs | components/ChannelSidebar.tsx:233、components/ModalsAndPopovers.tsx:2539、hooks/useCovoSession.ts:1144 |
| DELETE_CHANNEL | 部分 | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない | flow.mjs / ../chat-lab/checks/channel-check.mjs | components/ModalsAndPopovers.tsx:1077、hooks/useCovoSession.ts:1462 |
| DELETE_MESSAGE | 部分 | DM・一般で暗号化投稿の取り消し。旧平文データは移さない | ../chat-lab/checks/channel-check.mjs | App.tsx:630、components/ChatArea.tsx:1334、components/ModalsAndPopovers.tsx:2289、hooks/useCovoSession.ts:1151 |
| DELETE_SERVER | 部分 | 所有者と版を検査して一括削除。外部KVの完了確認は別 | ../chat-lab/checks/channel-check.mjs / community.mjs | components/ServerSettingsModal.tsx:1323、hooks/useCovoSession.ts:1399 |
| DELETE_SERVER_EVENT | 部分 | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 | community.mjs / flow.mjs | components/ModalsAndPopovers.tsx:1451、hooks/useCovoSession.ts:1512 |
| DELETE_SERVER_ROLE | 部分 | 元の編集画面から表示順・色・別表示と限定チャンネルの投稿・投稿管理を保存。絵文字・スタンプの追加と管理を分離。サーバー概要の編集権限を分離。下位ロール管理を条件付きで委任。招待設定値を保持。既定メンバーに招待権限あり。全権限委任は未対応 | ../chat-lab/checks/channel-check.mjs | components/ServerSettingsModal.tsx:1202、hooks/useCovoSession.ts:1410 |
| DISCONNECT_VOICE | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/ChatArea.tsx:309、components/UserDock.tsx:163 |
| DISMISS_MENTION | 部分 | 閲覧可能な投稿まで端末別に一括既読。受信ボックス表示時に端末で復号。非表示をD1に保存。過去のロール構成は未保持 | ../chat-lab/checks/channel-check.mjs / mentions.ts | components/InboxPopover.tsx:539 |
| EDIT_MESSAGE | 旧版停止 | useCovoSession でも通常送信と編集が停止中。暗号化編集は未対応 | — | components/ChatArea.tsx:1102、hooks/useCovoSession.ts:1147 |
| KICK_MEMBER | 部分 | guild-ui.mjs → guild.mjs role/kick。限定チャンネルへのロール付与に対応。元のメンバー一覧と検索、ロール付与・解除を接続。所有者のタイムアウト・解除・BANを接続。委任や階層制御は残る | flow.mjs / ../chat-lab/checks/channel-check.mjs | App.tsx:679、components/ServerSettingsModal.tsx:1264、hooks/useCovoSession.ts:1412 |
| MARK_CHANNEL_READ | 部分 | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 | flow.mjs / checks/push-check.mjs | components/InboxPopover.tsx:447、components/ModalsAndPopovers.tsx:2116、hooks/useCovoSession.ts:1283 |
| MARK_DM_READ | 部分 | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 | flow.mjs / checks/push-check.mjs | components/ModalsAndPopovers.tsx:2527、hooks/useCovoSession.ts:1314 |
| MARK_SERVER_READ | 部分 | 閲覧可能な投稿まで端末別に一括既読。受信ボックス表示時に端末で復号。非表示をD1に保存。過去のロール構成は未保持 | ../chat-lab/checks/channel-check.mjs / mentions.ts | components/ChannelSidebar.tsx:382、components/InboxPopover.tsx:159、components/ModalsAndPopovers.tsx:2010、hooks/useCovoSession.ts:1133 |
| RESET_TO_DEMO | 対象外 | 認証中のデモデータ混入を禁止 | — | hooks/useCovoSession.ts:303 |
| RESTORE_CHAT | 部分 | 端末ごとに最後の会話を保存し再認可。全復帰経路は未検証 | friends.mjs / flow.mjs | hooks/useLastChat.ts:52 |
| SELECT_DISCOVER | 部分 | 元画面の招待コード・URLから本人宛の招待に参加 | actions.ts / friends.mjs | App.tsx:197、components/ServerRail.tsx:436、hooks/useCovoSession.ts:1144 |
| SEND_MESSAGE | 部分 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 | flow.mjs | components/ChatArea.tsx:326、components/ModalsAndPopovers.tsx:1856、hooks/useCovoSession.ts:1146 |
| SET_CHANNEL_MESSAGES | 部分 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 | flow.mjs | hooks/useCovoSession.ts:924 |
| SET_CONNECTION_ERROR | 部分 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 | flow.mjs | hooks/useCovoSession.ts:792 |
| SET_CUSTOM_STATUS | 部分 | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 | flow.mjs / live-worker.mjs | components/UserDock.tsx:112、hooks/useCovoSession.ts:1637 |
| SET_MEMBER_ROLES | 部分 | guild-ui.mjs → guild.mjs role/kick。限定チャンネルへのロール付与に対応。元のメンバー一覧と検索、ロール付与・解除を接続。所有者のタイムアウト・解除・BANを接続。委任や階層制御は残る | flow.mjs / ../chat-lab/checks/channel-check.mjs | components/ServerSettingsModal.tsx:1146、hooks/useCovoSession.ts:1411 |
| SET_MESSAGES_LOADING | 部分 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 | flow.mjs | hooks/useCovoSession.ts:914 |
| SET_REPLY_TO | 部分 | thread.tsx と各会話の操作。メニューの完全一致は未確認 | thread.tsx | components/ChatArea.tsx:1279、components/ModalsAndPopovers.tsx:2240 |
| SET_ROOM_TYPING | 部分 | 参加権限を確認し本文なしで通知。複数人は個別に6秒で消去。長文継続は未完 | flow.mjs / social.mjs | hooks/useCovoSession.ts:967 |
| SET_SERVER_NICKNAME | 部分 | 本人のサーバー別名をD1に保存、一覧から取得。投稿者名の全表示箇所は未照合 | ../chat-lab/checks/channel-check.mjs | components/ModalsAndPopovers.tsx:1136、components/UserSettingsModal.tsx:550、hooks/useCovoSession.ts:1469 |
| SET_USER_STATUS | 部分 | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 | flow.mjs / live-worker.mjs | hooks/useCovoSession.ts:1624 |
| SET_VOICE_VIEW_OPEN | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/ChatArea.tsx:214、components/UserDock.tsx:147 |
| TOGGLE_CAMERA | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/ChatArea.tsx:279、components/UserDock.tsx:175 |
| TOGGLE_DEAFEN | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/UserDock.tsx:261 |
| TOGGLE_EVENT_RSVP | 部分 | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 | community.mjs / flow.mjs | components/ModalsAndPopovers.tsx:1477、hooks/useCovoSession.ts:1499 |
| TOGGLE_FOLDER | 部分 | 作成・移動・取り出しと開閉をD1へ保存。最後のサーバーを取り出すと空フォルダーを削除。並べ替えと別端末への反映・再読込を確認 | bridge.tsx | components/ServerRail.tsx:328 |
| TOGGLE_MEMBER_LIST | 部分 | 元のMemberListを接続。スマホでは一時表示。全権限の表示は未照合 | bridge.tsx | components/ChatArea.tsx:502 |
| TOGGLE_MUTE | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/ChatArea.tsx:266、components/UserDock.tsx:246 |
| TOGGLE_MUTE_CHANNEL | 部分 | 元のメニューと端末内の保存・タブ間同期。アカウント単位のミュート保存と模擬配信。競合時・実配信は未確認 | bridge.tsx / checks/push-check.mjs | components/ChatArea.tsx:462、components/ModalsAndPopovers.tsx:2132、hooks/useCovoSession.ts:1326 |
| TOGGLE_MUTE_SERVER | 部分 | 元のメニューと端末内の保存・タブ間同期。アカウント単位のミュート保存と模擬配信。競合時・実配信は未確認 | bridge.tsx / checks/push-check.mjs | components/ModalsAndPopovers.tsx:2067、hooks/useCovoSession.ts:1340 |
| TOGGLE_PIN_MESSAGE | 部分 | 個チャ・一般のピンと一覧。個チャは再読込と取り消し時の解除を検査。旧投稿の一覧は未確認 | channel-ui.mjs / ../chat-lab/checks/contacts-check.mjs / flow.mjs | components/ChatArea.tsx:625、components/ModalsAndPopovers.tsx:2270、hooks/useCovoSession.ts:1179 |
| TOGGLE_REACTION | 部分 | thread.tsx と各会話の操作。メニューの完全一致は未確認 | thread.tsx | components/ChatArea.tsx:1216、components/ModalsAndPopovers.tsx:2220、hooks/useCovoSession.ts:1207 |
| TOGGLE_SCREENSHARE | 部分 | 元の端末内表示状態のみ。通話や機器の動作は未確認 | bridge.tsx | components/ChatArea.tsx:294、components/UserDock.tsx:189 |
| UPDATE_CHANNEL | 部分 | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない | flow.mjs / ../chat-lab/checks/channel-check.mjs | components/ModalsAndPopovers.tsx:973、hooks/useCovoSession.ts:1448 |
| UPDATE_MY_ACCOUNT | 部分 | LinkedMethods によるログイン方法の追加。ID・表示名・パスワードを接続。削除とパスワード再認証をエミュレーターで検証。Google実機、障害復帰が残る | auth-ui.tsx | components/UserSettingsModal.tsx:1833、hooks/useCovoSession.ts:1677 |
| UPDATE_MY_PROFILE | 部分 | 本人の編集をD1で競合検出。フレンドの差分取得。画像サイズ上限と全画面反映が残る | flow.mjs / ../chat-lab/checks/channel-check.mjs | reducer 定義のみ・動的呼出要確認 |
| UPDATE_MY_PROFILE_FULL | 部分 | 本人の編集をD1で競合検出。フレンドの差分取得。画像サイズ上限と全画面反映が残る | flow.mjs / ../chat-lab/checks/channel-check.mjs | components/UserSettingsModal.tsx:557、hooks/useCovoSession.ts:1646 |
| UPDATE_SERVER_OVERVIEW | 部分 | 所有者・委任された担当者による名前・色・説明の保存と競合拒否。D1の名前は40文字上限、元画面は50文字 | flow.mjs | components/ServerSettingsModal.tsx:584、hooks/useCovoSession.ts:1384 |
| UPSERT_SERVER_NICKNAMES | 部分 | 本人のサーバー別名をD1に保存、一覧から取得。投稿者名の全表示箇所は未照合 | ../chat-lab/checks/channel-check.mjs | hooks/useCovoSession.ts:593 |
| UPSERT_SERVER_ROLE | 部分 | 元の編集画面から表示順・色・別表示と限定チャンネルの投稿・投稿管理を保存。絵文字・スタンプの追加と管理を分離。サーバー概要の編集権限を分離。下位ロール管理を条件付きで委任。招待設定値を保持。既定メンバーに招待権限あり。全権限委任は未対応 | ../chat-lab/checks/channel-check.mjs | components/ServerSettingsModal.tsx:264、hooks/useCovoSession.ts:1409 |

## 操作（77）

- ACCEPT_FRIEND　参照あり・要照合
- ADD_CHANNEL　参照あり・要照合
- ADD_FRIEND_REQUEST　参照あり・要照合
- ADD_SERVER　参照あり・要照合
- ADD_SERVER_EVENT　参照あり・要照合
- APPLY_PRESENCE_MAP　直接参照なし
- APPLY_RTDB_READ_STATE　直接参照なし
- BLOCK_USER　参照あり・要照合
- CLEAR_HIGHLIGHT_MESSAGE　参照あり・要照合
- CLOSE_DM_THREAD　参照あり・要照合
- DELETE_CHANNEL　参照あり・要照合
- DELETE_MESSAGE　直接参照なし
- DELETE_SERVER　参照あり・要照合
- DELETE_SERVER_EVENT　参照あり・要照合
- DELETE_SERVER_ROLE　参照あり・要照合
- DISCARD_SERVER_ORDER　参照あり・要照合
- DISCONNECT_VOICE　参照あり・要照合
- DISMISS_MENTION　参照あり・要照合
- EDIT_MESSAGE　直接参照なし
- HYDRATE_FIREBASE_SESSION　参照あり・要照合
- KICK_MEMBER　参照あり・要照合
- MARK_CHANNEL_READ　参照あり・要照合
- MARK_DM_READ　直接参照なし
- MARK_SERVER_READ　参照あり・要照合
- OPEN_DM_WITH_USER　参照あり・要照合
- REMOVE_FRIEND_RELATION　参照あり・要照合
- REORDER_SERVERS　参照あり・要照合
- RESET_TO_DEMO　直接参照なし
- RESTORE_CHAT　参照あり・要照合
- SAVE_SERVER_ORDER　参照あり・要照合
- SELECT_CHANNEL　参照あり・要照合
- SELECT_DISCOVER　参照あり・要照合
- SELECT_HOME　参照あり・要照合
- SELECT_SERVER　参照あり・要照合
- SEND_MESSAGE　直接参照なし
- SET_CHANNEL_MESSAGES　直接参照なし
- SET_CONNECTION_ERROR　直接参照なし
- SET_CONTEXT_MENU　参照あり・要照合
- SET_CUSTOM_STATUS　参照あり・要照合
- SET_DENSITY　参照あり・要照合
- SET_DM_THREADS　参照あり・要照合
- SET_FONT_SIZE　参照あり・要照合
- SET_FRIENDS_TAB　参照あり・要照合
- SET_FRIEND_RELATIONS　参照あり・要照合
- SET_MEMBER_ROLES　参照あり・要照合
- SET_MESSAGES_LOADING　直接参照なし
- SET_MODAL　参照あり・要照合
- SET_REPLY_TO　直接参照なし
- SET_ROOM_TYPING　直接参照なし
- SET_SERVERS　参照あり・要照合
- SET_SERVER_NICKNAME　参照あり・要照合
- SET_SIDEBAR_WIDTH　参照あり・要照合
- SET_THEME　参照あり・要照合
- SET_USER_STATUS　直接参照なし
- SET_VOICE_VIEW_OPEN　参照あり・要照合
- SHOW_TOAST　参照あり・要照合
- TOGGLE_CAMERA　参照あり・要照合
- TOGGLE_CATEGORY　参照あり・要照合
- TOGGLE_DEAFEN　参照あり・要照合
- TOGGLE_EVENT_RSVP　参照あり・要照合
- TOGGLE_FOLDER　参照あり・要照合
- TOGGLE_MEMBER_LIST　参照あり・要照合
- TOGGLE_MUTE　参照あり・要照合
- TOGGLE_MUTE_CHANNEL　参照あり・要照合
- TOGGLE_MUTE_SERVER　参照あり・要照合
- TOGGLE_PIN_MESSAGE　直接参照なし
- TOGGLE_REACTION　直接参照なし
- TOGGLE_SCREENSHARE　参照あり・要照合
- UPDATE_APP_SETTINGS　参照あり・要照合
- UPDATE_CHANNEL　参照あり・要照合
- UPDATE_MY_ACCOUNT　参照あり・要照合
- UPDATE_MY_PROFILE　参照あり・要照合
- UPDATE_MY_PROFILE_FULL　参照あり・要照合
- UPDATE_SERVER_OVERVIEW　参照あり・要照合
- UPSERT_SERVER_NICKNAMES　直接参照なし
- UPSERT_SERVER_ROLE　参照あり・要照合
- UPSERT_USERS　参照あり・要照合

## セキュリティAPI（26）

- /security/v1/account/deletion　部分対応　erase.mjs　削除・再認証。復帰とKVをローカル検査。全履歴の消去は未保証
- /security/v1/attachments/　部分対応　channel-files.mjs　DMの分割添付。旧データは移さない
- /security/v1/diagnostics　部分対応　control.mjs　診断送信。自動送信の全条件は未照合
- /security/v1/group-attachments/　部分対応　channel-files.mjs　チャンネル添付。KV実機試験は残る
- /security/v1/lifecycle/　部分対応　../admission/start.ts　追加・交換・アカウント鍵復元。手動・自動ロックと別タブ解除を確認。自動ロックの実機と復旧管理の全操作は未確認
- /security/v1/linked-dm　部分対応　direct-core.mjs　端末別復元。旧端末間の全組合せは未確認
- /security/v1/mls/　部分対応　channel.mjs　鍵配布。旧APIの全操作と同等か未確認
- /security/v1/operations/status　部分対応　live-worker.mjs　通常は認証済み一覧の応答にまとめて反映。登録前の状態表示は残る
- /security/v1/platform/access　部分対応　control.mjs　利用制限・停止。旧詳細画面との照合は残る
- /security/v1/platform/audit　部分対応　authority.mjs　権限変更・利用制限の履歴のみ
- /security/v1/platform/diagnostics　部分対応　control.mjs　診断の閲覧・状態変更・出力。権限別
- /security/v1/platform/grants/　部分対応　authority.mjs　既存の審査担当への限定委任、署名候補のみ申請承認を付与。解除時は先に署名権限を停止。再委任・所有者変更は不可
- /security/v1/platform/operations　部分対応　moderator.mjs　送信・添付等の制御。新規申請停止は非公開サービス経由でRulesに同期
- /security/v1/platform/recovery　部分対応　moderator.mjs　端末集計とDM暗号化履歴の有無。鍵の復元可否は未確認
- /security/v1/platform/reports　部分対応　moderator.mjs　一覧・詳細・対応変更
- /security/v1/platform/servers　部分対応　moderator.mjs　稼働中一覧とページ移動
- /security/v1/platform/servers/　部分対応　moderator.mjs　概要、停止・解除、チャンネル・役職・メンバー管理、削除。一般・子チャンネルのスレッドと運営削除
- /security/v1/platform/storage　部分対応　control.mjs　D1登録の画像と添付の用途別メタデータ。添付は容量と期限を表示
- /security/v1/push　部分対応　next-push.ts　模擬通知。実機の到達未確認
- /security/v1/registration　部分対応　../admission/start.ts　新規申請の停止・解除と署名付き承認。Google本番未確認
- /security/v1/reports　部分対応　moderator.mjs　アルバムは選択画像と任意の隣接画像のID。画像本体は送らない
- /security/v1/retention/　部分対応　channel.mjs　チャンネル保持処理。DMの同等性は未確認
- /security/v1/servers/　部分対応　guild.mjs　サーバー内管理。管理者全権限は未対応
- /security/v1/session　部分対応　../admission/gate.ts　本人と端末の照合
- /security/v1/session/resume　部分対応　friends.mjs　再接続。旧APIの再開条件とは異なる
- /security/v1/session/revoke　部分対応　control.mjs　D1で即時遮断、次の起動で未完の切断を再実行。非公開WorkerのREST経路を追加。本番認証は未確認

## 元ファイル（229）

- legacy-covo/compat/cloudflare-worker/src/index.ts　個別確認　16da4347f17f0820
- legacy-covo/compat/config/firebase/compat/database.rules.json　個別確認　fe6322120a1dbeb4
- legacy-covo/compat/config/firebase/compat/firestore.indexes.json　個別確認　e07a57cae3eadaab
- legacy-covo/compat/config/firebase/compat/firestore.rules　個別確認　46a6e097bb1cc0d9
- legacy-covo/compat/security-server/accountAccess.ts　個別確認　0ecc33083090984f
- legacy-covo/compat/security-server/accountDeletion.ts　個別確認　75fe459039765ffe
- legacy-covo/compat/security-server/attachments.ts　個別確認　4b15dfee6011dd81
- legacy-covo/compat/security-server/diagnosticInbox.ts　個別確認　8987d62cde7ff12c
- legacy-covo/compat/security-server/historyRetention.ts　個別確認　e156870784bf06e7
- legacy-covo/compat/security-server/http.ts　個別確認　1912a1134bbac279
- legacy-covo/compat/security-server/index.ts　個別確認　1792e400829322f2
- legacy-covo/compat/security-server/legacyServerData.ts　個別確認　f937a66889c07ef8
- legacy-covo/compat/security-server/lifecycle.ts　個別確認　22e1d2e843e99370
- legacy-covo/compat/security-server/linkedDirectory.ts　個別確認　276a4626cc5dda70
- legacy-covo/compat/security-server/mlsGroups.ts　個別確認　6fec65ba842db1bd
- legacy-covo/compat/security-server/nodeServer.ts　個別確認　0691b01ef5f5ec11
- legacy-covo/compat/security-server/platformAdmin.ts　個別確認　678c143b44406eb0
- legacy-covo/compat/security-server/platformAudit.ts　個別確認　fae8a42143fb2e33
- legacy-covo/compat/security-server/platformDiagnostics.ts　個別確認　b0c80a09a2b0c373
- legacy-covo/compat/security-server/platformServer.ts　個別確認　b80130d46d34ebb9
- legacy-covo/compat/security-server/platformServerAdministration.ts　個別確認　3f02d909cc88a162
- legacy-covo/compat/security-server/platformServerDeletion.ts　個別確認　92720ac812c79265
- legacy-covo/compat/security-server/platformStorage.ts　個別確認　b243e71d783da4e5
- legacy-covo/compat/security-server/presenceAccess.ts　個別確認　4c976dfb4d8570ab
- legacy-covo/compat/security-server/push.ts　個別確認　110ccea2d3b7028f
- legacy-covo/compat/security-server/recoverySupport.ts　個別確認　ee9485a209cdd233
- legacy-covo/compat/security-server/registrationReceipt.ts　個別確認　c98c2f3c7f0bcb33
- legacy-covo/compat/security-server/reports.ts　個別確認　e779770ea1ff472c
- legacy-covo/compat/security-server/requestLimits.ts　個別確認　2abf83fe7dcdd65b
- legacy-covo/compat/security-server/restStore.ts　個別確認　4e84f94dc9b10bfd
- legacy-covo/compat/security-server/serverAdmin.ts　個別確認　228723cfa9cd7a6c
- legacy-covo/compat/security-server/serviceOperations.ts　個別確認　f4b3cccdb108372f
- legacy-covo/compat/security-server/store.ts　個別確認　58ddcad48d23b1d4
- legacy-covo/compat/security-server/worker.ts　個別確認　f41d61128d0fe4a6
- public/push-sw.js　個別確認　b5b10230dd041bb4
- src/App.tsx　出力あり　e3576b8f9cbffffa
- src/authClient.ts　出力あり　4587158874ba45f5
- src/buildMode.ts　個別確認　a55c405caddd31cb
- src/components/AccountDeletionPanel.tsx　出力あり　9c7bfd89bd7775bc
- src/components/AnimatedPresence.tsx　出力あり　e37c0b9095f1b4ad
- src/components/AppNotifications.tsx　出力あり　010f522a0b1b5df5
- src/components/AttachmentZoomImage.tsx　出力あり　917d14c727a05c63
- src/components/AuthScreen.tsx　出力あり　7d6fb7fd912105c6
- src/components/AvatarEditor.tsx　出力あり　62b9e98306256786
- src/components/AvatarWithStatus.tsx　出力あり　a7348718286a46ff
- src/components/ChannelSidebar.tsx　出力あり　336e25a190bc2846
- src/components/ChatArea.tsx　個別確認　63f2df317718020d
- src/components/ChatDeviceGate.tsx　出力あり　ce2f7642e086193a
- src/components/ChatEmojiPicker.tsx　出力あり　9f8cd872a2bc9caf
- src/components/ChatLockPanel.tsx　出力あり　d4c8b04821bd50e6
- src/components/ChatTimeline.tsx　出力あり　5ad4cb51e577e391
- src/components/ContactQr.tsx　出力あり　30be990cd43f6086
- src/components/DeletionResumeGate.tsx　個別確認　2cb66b26b06ec738
- src/components/DeviceLifecyclePanel.tsx　出力あり　e20a13fc6e885841
- src/components/DeviceSecurityPanel.tsx　出力あり　799bb114c48c1927
- src/components/DiagnosticPreview.tsx　出力あり　9594b635a35de948
- src/components/DiscoverNitroShop.tsx　出力あり　186b67e29262b913
- src/components/DmAttachmentCard.tsx　出力あり　4f274caccc062eb4
- src/components/DmAttachmentDraft.tsx　出力あり　0bdfcf9242e9575f
- src/components/ErrorBoundary.tsx　個別確認　721bde877c3e0d02
- src/components/ExpressionCrop.tsx　出力あり　7643adfacbdde3e0
- src/components/FriendsView.tsx　出力あり　f1e5e1d311fe3fc8
- src/components/HistoryTransfer.tsx　出力あり　6eab5cd26a69559b
- src/components/InboxPopover.tsx　出力あり　aed7703678492e90
- src/components/LastOnline.tsx　出力あり　c6fcfd9c83293bc9
- src/components/LegacyChannelExport.tsx　出力あり　166d55de0a16c52b
- src/components/LegacyHistory.tsx　出力あり　f65ae56b8f30cb99
- src/components/LoadingSkeleton.tsx　出力あり　7f6b93285d2e7450
- src/components/LoadingStatus.tsx　出力あり　3ecd75af4e82332f
- src/components/LoginDeviceCheck.tsx　出力あり　184db6e2f2a381be
- src/components/LoginMethods.tsx　個別確認　c1740c6b53dc1e6c
- src/components/MemberList.tsx　出力あり　69f7c5b7962d6655
- src/components/MemberRoleEditor.tsx　出力あり　fa78198f30c59001
- src/components/MessageReportDialog.tsx　出力あり　45f9ffbbb74ac60b
- src/components/MobileWorkspace.tsx　出力あり　66709fcd5006a8c0
- src/components/ModalsAndPopovers.tsx　出力あり　9a6af14a35a27519
- src/components/OfflineIndicator.tsx　出力あり　7b0e88d2a5a10b51
- src/components/PlatformAccess.tsx　出力あり　cba0ce0f7ac31f76
- src/components/PlatformConsole.tsx　出力あり　cbf99237da343bcf
- src/components/PlatformDiagnostics.tsx　出力あり　a1578356b9ce94fa
- src/components/PlatformManagement.tsx　出力あり　d367d38d67639df5
- src/components/PlatformOperations.tsx　出力あり　53b6fee3b106c79a
- src/components/PlatformRecoverySupport.tsx　出力あり　f502e21c310ab194
- src/components/PlatformReports.tsx　出力あり　b5a0b228e0da65d6
- src/components/PlatformServerAdministration.tsx　出力あり　440726aa34105eae
- src/components/PlatformServerDeletion.tsx　出力あり　c8ca299a13e5b406
- src/components/PlatformStorage.tsx　出力あり　be601931ddfd0a8e
- src/components/PublicContactCard.tsx　出力あり　8c5eba296c6c0d65
- src/components/ReadReceipt.tsx　出力あり　e22bbb0428571f11
- src/components/RegistrationGate.tsx　出力あり　8bbfbe8c4771522f
- src/components/RegistrationInvite.tsx　出力あり　784f6cf2d701cd55
- src/components/RegistrationKeyCheck.tsx　出力あり　bf7d5aac341d6aaf
- src/components/ReleaseUpdate.tsx　個別確認　2f90a33197e8419c
- src/components/RoleColorPalette.tsx　出力あり　594c6c810fab0d47
- src/components/SafeTextLinks.tsx　出力あり　ac5b7994569da539
- src/components/SecureDm.tsx　出力あり　b05bf63ab8815a90
- src/components/SecureGroupChat.tsx　出力あり　8b2e4dd1c26604bf
- src/components/SecureMessageControls.tsx　出力あり　715755ad8b7c11d6
- src/components/SecureMessageSearch.tsx　出力あり　10af17e9be2d0ae5
- src/components/ServerExpressionImage.tsx　出力あり　9e4799f7c6fa19d2
- src/components/ServerExpressions.tsx　出力あり　1ddb84c76dbe965a
- src/components/ServerRail.tsx　出力あり　6f331f146f9ee6f0
- src/components/ServerSettingsModal.tsx　出力あり　aa2df52f2ba01a29
- src/components/ServiceStatus.tsx　出力あり　521f2eb81740fdc6
- src/components/SessionRevocationPanel.tsx　出力あり　6705de105032694e
- src/components/TitleBar.tsx　出力あり　eda8be2a42964407
- src/components/Tooltip.tsx　出力あり　8bb12eed9822e5f6
- src/components/TrustedDevicePanel.tsx　出力あり　cd61c63c664e00d8
- src/components/UserDock.tsx　出力あり　4b1221bd925c46b5
- src/components/UserSettingsModal.tsx　出力あり　2838c6e7fa29faeb
- src/components/VerifyEmailPage.tsx　個別確認　6c871f08ec3b74a5
- src/components/platformConsole.css　出力あり　3a53a8ad8821e7bf
- src/crypto/adminContact.ts　出力あり　654662c0276f1163
- src/crypto/browserSecret.ts　出力あり　74f1bd38dfea0704
- src/crypto/contactProof.ts　出力あり　eb9ff0cad5f470f7
- src/crypto/contactSignerStore.ts　出力あり　0b646188c73ba022
- src/crypto/contactSigners.ts　出力あり　4210bbf006282ca7
- src/crypto/deviceEnrollment.ts　出力あり　bf9f4e8ff1a4eb67
- src/crypto/deviceKeys.ts　出力あり　c966802cad13c62d
- src/crypto/deviceLifecycle.ts　出力あり　36fa307b61dbebc8
- src/crypto/deviceStore.ts　出力あり　c5692132d902560e
- src/crypto/dmAttachment.ts　出力あり　d4eb850573be67c0
- src/crypto/dmInboxCursor.ts　出力あり　994fbb82c3fde5ea
- src/crypto/encryptedStore.ts　出力あり　56e19ee669ea680e
- src/crypto/firstContact.ts　出力あり　bee81d3040b6df80
- src/crypto/generatedDeviceVault.ts　出力あり　42fadbf9f06c2e29
- src/crypto/historyBackup.ts　出力あり　bc17db12812f32a5
- src/crypto/historyTransfer.ts　出力あり　9756daee189dcb4c
- src/crypto/invitation.ts　出力あり　6827670b207a1343
- src/crypto/inviteEnrollment.ts　個別確認　6a2e0f764760f2fd
- src/crypto/legacyChannelExport.ts　出力あり　f2f188fcacfeaba7
- src/crypto/linkedDm.ts　出力あり　40510772599f217f
- src/crypto/mlsCiphersuite.ts　出力あり　772c004eb9087ef8
- src/crypto/mlsGroup.ts　出力あり　0d79319f6d26a836
- src/crypto/mlsRoomClient.ts　出力あり　82904461b432ef93
- src/crypto/olmDm.ts　出力あり　038b3b91d8484153
- src/crypto/peerProof.ts　出力あり　223c95657e7559b7
- src/crypto/peerTrust.ts　出力あり　74b443ed699e484f
- src/crypto/rememberedDevice.ts　出力あり　3ae0eb8a917ab298
- src/crypto/stageDeviceVault.ts　出力あり　b9a52f5b6301d4a6
- src/crypto/verifiedPeers.ts　出力あり　5ae2664cb2d56ffe
- src/data/defaultAppSettings.ts　出力あり　e0073c02b9b8c42e
- src/data/initialData.ts　出力あり　d3e72455514fd61e
- src/firebase.ts　個別確認　5a9d41cacd3f18a4
- src/forms.css　個別確認　9288d6b03d1770de
- src/hooks/useAttachmentComposer.ts　出力あり　30906f416d830b8f
- src/hooks/useAttachmentPreviewCache.ts　出力あり　492a52501df91629
- src/hooks/useAttachmentSelection.ts　出力あり　4850660bd687d88c
- src/hooks/useCovoSession.ts　個別確認　ca2798130e6e44cc
- src/hooks/useLastChat.ts　個別確認　ebdbd96158948bc2
- src/hooks/useLivePresence.ts　個別確認　35f5b5cc8a696da9
- src/hooks/useLocalChatDraft.ts　出力あり　8fc7bd6d5d46cd60
- src/hooks/useMobileViewport.ts　出力あり　afe055c5818851d7
- src/hooks/useOnlineStatus.ts　出力あり　31c89bf6e4c06ace
- src/hooks/useReadReceipts.ts　出力あり　6c76e931f6274f87
- src/hooks/useRememberedDeviceUnlock.ts　出力あり　f7ae05a2a3035894
- src/hooks/useRestrictionTime.ts　出力あり　883c55b1e0e86bac
- src/index.css　個別確認　6d4bc1ae2b3353a4
- src/internal.css　出力あり　abf981a3d46c11ef
- src/inviteAddress.ts　出力あり　eaba04b4f77fcad4
- src/main.tsx　個別確認　a6f99b4b35e74711
- src/platformError.ts　出力あり　7aa52fa165d1ba7a
- src/security/attachmentLimits.ts　出力あり　d658c41827972b5c
- src/security/autoDiagnostics.ts　出力あり　9c35a79973dd475f
- src/security/chatAutoLock.ts　出力あり　6dd49e7a13924d87
- src/security/chatLock.ts　出力あり　060981f9c9e48eb9
- src/security/chatPin.ts　出力あり　02279932b70abec3
- src/security/deleteLocalAccountData.ts　個別確認　fa23346e9456f6f9
- src/security/diagnosticSchema.ts　出力あり　286d3ebbe50a72a5
- src/security/diagnostics.ts　出力あり　a3f56fd46ebab9f8
- src/security/phase0.ts　個別確認　99a5342b1cedfaab
- src/services/covoService.ts　出力あり　1c8f59fa5bb8dd21
- src/services/deviceLifecycleClient.ts　出力あり　2265cdccb29c9a47
- src/services/diagnosticsClient.ts　出力あり　a138e1f7f551b9de
- src/services/dmAttachmentClient.ts　出力あり　f6335a2f690b7e6f
- src/services/firestoreDeviceDirectory.ts　出力あり　b1b0aa98c7733d5a
- src/services/firestoreOlmDm.ts　出力あり　8e54e940b9c8eedc
- src/services/groupSignal.ts　出力あり　0c4522682a378d42
- src/services/historyBackup.ts　出力あり　61a8fd0690a16ac8
- src/services/historyTransfer.ts　出力あり　b6f881104d39d6f2
- src/services/linkedDeviceExchange.ts　個別確認　75a136243e809b9c
- src/services/linkedDmClient.ts　出力あり　b77a236f3a1d150c
- src/services/linkedDmTransport.ts　出力あり　366c5488eab70e59
- src/services/livePresence.ts　個別確認　5fde6afb273d2b41
- src/services/mlsTransport.ts　出力あり　bbffbb47f2b0e354
- src/services/olmDmInbox.ts　出力あり　546674bfff7aab0d
- src/services/platformControlClient.ts　出力あり　ceec915f70f477cd
- src/services/prepareLinked.ts　出力あり　8103720eabb4fcfa
- src/services/pushService.ts　出力あり　f69296261241a1da
- src/services/requestDeadline.ts　出力あり　deabad9807e13929
- src/services/rtdbService.ts　個別確認　fbd37e8618da8a81
- src/services/securityApiClient.ts　出力あり　f3d9caa0399ac708
- src/services/serverAdminClient.ts　出力あり　8cbe252d96c3da46
- src/services/serverExpressions.ts　出力あり　fb8744f0633a3aa8
- src/services/serviceStatusClient.ts　個別確認　6e83a8db615f82a4
- src/services/submitDmHistory.ts　出力あり　ba5e54026622b62d
- src/sessionAdmission.ts　出力あり　0ff9762feaf3d7b3
- src/signup.ts　個別確認　d16dbb2b55c6e2d2
- src/state/covoReducer.ts　出力あり　fb789355108ad0ce
- src/types/accountAccess.ts　出力あり　df376249e3a5c9fe
- src/types/accountDeletion.ts　出力あり　0cf1b60813b59d6b
- src/types/covo.ts　個別確認　3f036bd73c5bc45b
- src/types/platformControl.ts　出力あり　aa06134df3329a4e
- src/types/platformDiagnostics.ts　出力あり　70eb915fc64abbe8
- src/types/platformStorage.ts　出力あり　403c1315947c9302
- src/types/recoverySupport.ts　出力あり　d485e8e329051bad
- src/types/reports.ts　出力あり　f1c1cbe5fc5c6372
- src/types/serviceOperations.ts　出力あり　fccdf4650aac763d
- src/utils/accountStatus.ts　出力あり　87abed225ee24ac3
- src/utils/appRelease.ts　出力あり　052885c9f519bbac
- src/utils/attachmentMedia.ts　出力あり　a23f24f324a35f00
- src/utils/attachmentPreview.ts　出力あり　3066e6ed8dc7b4ec
- src/utils/authFields.ts　出力あり　cdfdc73f2401e2ce
- src/utils/chatComposer.ts　出力あり　41cd186c603c1314
- src/utils/covoLogic.ts　出力あり　ffdedf0bd1c8540e
- src/utils/covoModel.ts　出力あり　e0d39afecb5bdd79
- src/utils/deviceDisplayPreferences.ts　出力あり　1622b7a390b0d28c
- src/utils/groupSync.ts　出力あり　115c8640c8c890c0
- src/utils/historyConsent.ts　出力あり　5a1c9acfdf44d89f
- src/utils/imageQr.ts　出力あり　78f96f297b667984
- src/utils/localChatState.ts　出力あり　cd412db4a5689148
- src/utils/messageSearch.ts　出力あり　b047415d17dedea8
- src/utils/quietScrollbars.ts　出力あり　014779ed0d2ccc65
- src/utils/rtdbModel.ts　個別確認　a5424729bd54dfc4
- src/utils/secureHistory.ts　出力あり　80c2729b01a266ad
- src/utils/secureMessageActions.ts　出力あり　313184d9e382f419
- src/utils/startupRecovery.ts　個別確認　0035382a6a86fce9
- src/utils/touchMenus.ts　出力あり　8578306f952bf95d
- src/workspace.css　出力あり　4c7a5a2c749742ef
