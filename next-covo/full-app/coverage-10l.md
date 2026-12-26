# 40M-10L　49操作の照合

公開中の10Iチャットモジュールと候補版をローカルで混在。追加で候補版同士の端末交換を試験。下の記録は関連するシナリオの到達点で、各操作の全条件の合格を意味しません。詳細な配信経路は trace.md を参照。

| 操作 | 関連する今回のブラウザー・D1試験 | 実装範囲と残り |
|---|---|---|
| ADD_CHANNEL | private delivered | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない |
| ADD_SERVER | guild created and updated | 元の作成フォーム → friends.mjs → guild.mjs create。招待一覧との共存を要確認 |
| ADD_SERVER_EVENT | events UI passed | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 |
| APPLY_PRESENCE_MAP | friend online via active sockets | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 |
| APPLY_RTDB_READ_STATE | server roundtrip POST including receipt | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 |
| BLOCK_USER | offline block and unblock passed | フレンド解除・ブロック・解除を接続。解除後は自動再登録しない。切断・復帰時のローカルDM整理を検証。長期実機は未確認 |
| CLOSE_DM_THREAD | hidden DM after reload passed | D1で非表示を同期しフレンドから再表示。競合は要検証 |
| DELETE_CHANNEL | channel removal passed | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない |
| DELETE_MESSAGE | D1試験　reply protection, explicit withdrawal and pins passed | DM・一般で暗号化投稿の取り消し。旧平文データは移さない |
| DELETE_SERVER | server delete UI passed | 所有者と版を検査して一括削除。外部KVの完了確認は別 |
| DELETE_SERVER_EVENT | events UI passed | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 |
| DELETE_SERVER_ROLE | D1試験　role delegation, hierarchy and revocation OK | 元の編集画面から表示順・色・別表示と限定チャンネルの投稿・投稿管理を保存。絵文字・スタンプの追加と管理を分離。サーバー概要の編集権限を分離。下位ロール管理を条件付きで委任。招待設定値を保持。既定メンバーに招待権限あり。全権限委任は未対応 |
| DISCONNECT_VOICE | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| DISMISS_MENTION | D1試験　83 tied timestamps, hidden sync, stale cursor and replay after deletion OK | 閲覧可能な投稿まで端末別に一括既読。受信ボックス表示時に端末で復号。非表示をD1に保存。過去のロール構成は未保持 |
| KICK_MEMBER | D1試験　owner protected, kick and fresh invite OK | guild-ui.mjs → guild.mjs role/kick。限定チャンネルへのロール付与に対応。元のメンバー一覧と検索、ロール付与・解除を接続。所有者のタイムアウト・解除・BANを接続。委任や階層制御は残る |
| MARK_CHANNEL_READ | server roundtrip POST including receipt | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 |
| MARK_DM_READ | D1試験　DM seen and duplicate OK | friends.mjs dmAction seen と channel-ui.mjs seen。DM・サーバーの未読集計。横断メンションは80件ずつ取得。継続して付与されているロール名の変更を投稿順で照合 |
| MARK_SERVER_READ | D1試験　profile conflict, multi-device mute, read all and revoked channel OK | 閲覧可能な投稿まで端末別に一括既読。受信ボックス表示時に端末で復号。非表示をD1に保存。過去のロール構成は未保持 |
| RESTORE_CHAT | restored DM passed (pre-recovery reply present once) | 端末ごとに最後の会話を保存し再認可。全復帰経路は未検証 |
| SELECT_DISCOVER | discovery join passed | 元画面の招待コード・URLから本人宛の招待に参加 |
| SEND_MESSAGE | published 7 argument contract DM roundtrip passed | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 |
| SET_CHANNEL_MESSAGES | published 7 argument contract DM roundtrip passed | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 |
| SET_CONNECTION_ERROR | 完了処理の再試行とキャンセルのみ、全エラー表示は未確認 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 |
| SET_CUSTOM_STATUS | D1試験　custom status and server mute synced | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 |
| SET_MEMBER_ROLES | D1試験　role delegation, hierarchy and revocation OK | guild-ui.mjs → guild.mjs role/kick。限定チャンネルへのロール付与に対応。元のメンバー一覧と検索、ロール付与・解除を接続。所有者のタイムアウト・解除・BANを接続。委任や階層制御は残る |
| SET_MESSAGES_LOADING | 単体 DOM 3行と会話への切替、寸法は未測定 | 旧平文書込を使わず friends.mjs と channel-ui.mjs が暗号化送受信、復帰、再試行を担当 |
| SET_REPLY_TO | 長押し・右クリックから返信選択と取消 8条件 | thread.tsx と各会話の操作。メニューの完全一致は未確認 |
| SET_ROOM_TYPING | typing received | 参加権限を確認し本文なしで通知。複数人は個別に6秒で消去。長文継続は未完 |
| SET_SERVER_NICKNAME | D1試験　unchanged nickname notifications 0 | 本人のサーバー別名をD1に保存、一覧から取得。投稿者名の全表示箇所は未照合 |
| SET_USER_STATUS | D1試験　profile conflict, multi-device mute, read all and revoked channel OK | フレンドのWebSocket接続とステータス。非フレンドの在席と実機の休止は未確認 |
| SET_VOICE_VIEW_OPEN | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| TOGGLE_CAMERA | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| TOGGLE_DEAFEN | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| TOGGLE_EVENT_RSVP | events UI passed | 作成・回答・削除を保存。日時通知と競合時の案内は未確認 |
| TOGGLE_FOLDER | folder creation and removal passed | 作成・移動・取り出しと開閉をD1へ保存。最後のサーバーを取り出すと空フォルダーを削除。並べ替えと別端末への反映・再読込を確認 |
| TOGGLE_MEMBER_LIST | 元の状態更新のみ（機器・表示は別） | 元の開閉状態のみ。名簿との連携は未完 |
| TOGGLE_MUTE | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| TOGGLE_MUTE_CHANNEL | D1試験　profile conflict, multi-device mute, read all and revoked channel OK | 元のメニューと端末内の保存・タブ間同期。アカウント単位のミュート保存と模擬配信。競合時・実配信は未確認 |
| TOGGLE_MUTE_SERVER | D1試験　custom status and server mute synced | 元のメニューと端末内の保存・タブ間同期。アカウント単位のミュート保存と模擬配信。競合時・実配信は未確認 |
| TOGGLE_PIN_MESSAGE | DM pin after reload passed | 個チャ・一般のピンと一覧。個チャは再読込と取り消し時の解除を検査。旧投稿の一覧は未確認 |
| TOGGLE_REACTION | channel join ACL, reaction, read-only, BAN, back to DM passed | thread.tsx と各会話の操作。メニューの完全一致は未確認 |
| TOGGLE_SCREENSHARE | 元の状態更新のみ（機器・表示は別） | 元の端末内表示状態のみ。通話や機器の動作は未確認 |
| UPDATE_CHANNEL | D1試験　delete batch reads/writes | team.mjs でテキストの追加・編集・削除とKV再試行。一般固定。カテゴリとアナウンスは接続済み、空カテゴリは保持しない |
| UPDATE_MY_ACCOUNT | account deletion and reauthentication passed | LinkedMethods によるログイン方法の追加。ID・表示名・パスワードを接続。削除とパスワード再認証をエミュレーターで検証。Google実機、障害復帰が残る |
| UPDATE_MY_PROFILE | profile saved | 本人の編集をD1で競合検出。フレンドの差分取得。画像サイズ上限と全画面反映が残る |
| UPDATE_MY_PROFILE_FULL | profile saved | 本人の編集をD1で競合検出。フレンドの差分取得。画像サイズ上限と全画面反映が残る |
| UPDATE_SERVER_OVERVIEW | guild created and updated | 所有者・委任された担当者による名前・色・説明の保存と競合拒否。D1の名前は40文字上限、元画面は50文字 |
| UPSERT_SERVER_NICKNAMES | D1試験　unchanged nickname notifications 0 | 本人のサーバー別名をD1に保存、一覧から取得。投稿者名の全表示箇所は未照合 |
| UPSERT_SERVER_ROLE | D1試験　role delegation, hierarchy and revocation OK | 元の編集画面から表示順・色・別表示と限定チャンネルの投稿・投稿管理を保存。絵文字・スタンプの追加と管理を分離。サーバー概要の編集権限を分離。下位ロール管理を条件付きで委任。招待設定値を保持。既定メンバーに招待権限あり。全権限委任は未対応 |
