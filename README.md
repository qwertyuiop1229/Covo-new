# Covo

[フォルダー案内](FOLDERS.md) · [画面の検証](full-app/checks/) · [通信の検証](chat-lab/checks/)

現行版はこのフォルダー直下で開発します。[旧Covoの保存版](legacy-covo/SOURCE-ARCHIVE.md) と [互換試験の手順](legacy-covo/compat/README.md) は比較用です。

## 最初のビルド

ルートで次を実行します。現行版は site に生成されます。公開を伴わない総合試験は Windows で `./publish.ps1` を引数なしで実行します。

```powershell
npm ci
npm ci --prefix chat-lab
npm run lint
npm test
npm run build
node build-setup.mjs --full --check
npm run check:paths
```

現行版は legacy-covo を置かずに開発・検証・公開準備ができます。Node.js 24.12 以降、Java、Firebase CLI（firebase.cmd）、Playwright の Chromium を用意してください。既存の依存バージョンで npm ci を再現するため、プロジェクトの .npmrc で peer 依存の自動解決を無効にしています。

- `npm run dev` はビルド後にローカルの Firebase エミュレーターと模擬チャットを起動します。管理画面を閉じると終了します。変更後は再起動してください。
- `npm run preview` はビルド工程を省いて同じローカル環境を開きます。公開用の画面はビルド後に `node full-app/checks/hosting-check.mjs --local` で検証します。
- `npm run test:preview` は画面起動、`npm run test:browser` はログインから会話までを自動確認します。エミュレーターを使う試験は順番に実行します。
- `./publish.ps1` は引数なしで公開前試験と Worker のドライランを実行します。実際の公開には別途、権限・本番設定・リリース条件の確認が必要です。
- 従来版のコマンドは `npm run dev:compat`、`npm run test:compat` などに分離しました。従来の個別試験は test:rules → test:compat:rules のように読み替えてください。

検証は各領域の直下で実行します。たとえば chat-lab に移動してから `node --import tsx checks/channel-check.mjs` を実行します。

## ローカルでの通信量の再計測

依存関係とエミュレーターの準備後、このディレクトリで次のコマンドを実行します。環境変数は子プロセスだけに設定します。

```powershell
pwsh -NoProfile -Command '$env:COVO_FULL="1"; $env:COVO_PROTECTED_TEST="1"; $env:COVO_TRAFFIC_CHECK="1"; $env:COVO_GUILD_HISTORY_TEST="1"; ./admission/try-friends.ps1 -LiveCheck'
```

「channel traffic」はピン一覧の表示、2人の投稿と既読、ピン留めと解除までの合計です。「visibleMs」は送信操作から相手の画面に表示するまでのミリ秒です。「open traffic」「resume traffic」はサーバーを開き直したときと回線復帰時の計測です。通常の往復だけを測る場合は COVO_GUILD_HISTORY_TEST の指定を省きます。

D1は対象時間内のローカルWorkerとDurable Objectの読み書き行数です。gateGetとgateOtherは認証処理からFirestoreエミュレーターへのGETとその他の要求数です。ブラウザーの購読やルール評価を含む課金対象の文書数は本番の集計で別途確認します。計測用の処理はローカル試験だけで動きます。

## ビルドと配信前の照合

ルートと `chat-lab/` の開発依存を用意してから、このディレクトリで `node build-setup.mjs --full` を実行します。Hosting の配信ファイルと絵文字の索引はここで生成されます。`node build-setup.mjs --full --check` で再現性を確認できます。

配信前の照合表、負荷試験の結果、実環境から保存したスキーマはローカル保管です。チャットの試験は `COVO_FULL=1` と `COVO_PROTECTED_TEST=1` を設定し、`admission/try-friends.ps1 -LiveCheck` を使用します。クラウド試験用の `chat-lab/wrangler.direct.json` は、その試験環境の設定をローカルで用意します。

# Covo 40M-9G（ローカル）

[元の会話画面・D1設定・再検証](full-app/README.md) と [51操作の照合表](full-app/inventory.md)。新環境で既存のD1を使う場合、先に説明列とビューの更新が必要。公開なし。

# Covo 40M-9F（ローカル）

[元画面と署名承認後の接続試験](full-app/README.md) と [移行照合表](full-app/inventory.md) を追加。公開用ビルドとは分離。

# Covo 40M-9E（ローカル）

[元アプリを起点にした比較とD1接続](full-app/README.md) を追加。既存の試作経路は動作検証用に残す。新しい guild.sql はサーバー色と所有上限に対応。既存の新環境D1に変更を加える場合はスキーマの差を先に確認する。公開していない。

# Covo 40M-9D（新環境ローカル）

新規の試験DBでは channel-activity.sql の後に reaction-mask.sql が必要。既存の公開DBや現行Covoには適用していない。旧 Worker の列数指定なし INSERT は追加列と互換性がないため、単独で先行適用しない。申請の却下には新環境の admission/firestore.rules が必要。素材はサーバー共通の管理データで、暗号化された添付とは保存方式が異なる。移行状況は下記を参照。

チャット本文と入力は admission/thread.tsx から新環境の DM と一般チャンネルに接続。画面全体の一致は未完。下記の機能照合表で 9C の追加分を先に確認する。

元の画面を使うための接続は admission/workspace.tsx、auth-ui.tsx、display.tsx にある。旧環境からは画面や表示処理だけを取り込み、端末鍵は既存の分離方式を維持する。新環境の chat-lab/friends.mjs と guild-ui.mjs から新環境の Worker だけに接続する。旧環境のデータ移行・公開なし。

- [画面と機能の進捗](chat-lab/feature-audit.md)
- 元画面と操作ごとの接続表はビルド時に `chat-lab/ui-audit.md` に出力。
- ルートで node build-setup.mjs と node build-setup.mjs --check。保護されたチャットは chat-lab で node build-live.mjs。実行テストは admission/try-friends.ps1 -LiveCheck がローカル環境を用意する。クラウドを使う -CloudCheck とは異なる。

## Covo 40M-9A（ローカル）

画面は既存Covoを基準にする。新しいデータ層への接続に必要な変更だけを加える。元の認証画面・設定からの連携は admission/AuthScreen.tsx と LoginMethods.tsx に移し、認証は auth-bridge.ts 経由で新環境に限定する。build-setup.mjs で元画面との比較と account.css 生成、admission/try-friends.ps1 -LiveCheck で使い捨て環境を検証する。メール未確認の管理者承認は署名に含む password-manual と Rules と Worker の同時対応が必要。添付の使用量管理用テーブル追加も必要。公開用の差分適用と本番テストは未実施。

## 40M-8の記録

本番は40M-5のまま。新環境の試験には使い捨てD1へ channel-activity.sql、channel-files.sql、channel-mls.sql を順に追加し、専用の CHANNEL_MEDIA をローカルにバインドする。新しいスキーマは chat-lab/checks/live-check.mjs を参照。一般チャンネルの通常画面では鍵配布と予備補充を裏で進め、本文は個別HPKEを維持。個チャはMLS。添付は3日・暗号文合計768MiBまで。IndexedDBの送信待ちを確認して再送し、世代が変わった場合は選び直す。アップロード回数制御と本番用マイグレーションは未完。

## 40M-7の記録

40M-5からの公開準備には新環境限定で channel-activity.sql と channel-files.sql、専用KV CHANNEL_MEDIA、Workerとブラウザーの同時更新が必要。40M-6の使い捨てローカルDBには上書き適用せず、新しい試験DBで実行。添付は3日間の試験保存。KVの利用制限と期限後の索引清掃を整えるまで公開しない。MLSは依然別試験で、配布中断後120秒以上経ち全員に予備パッケージがある場合に別の投稿可能端末で再開。通常画面の配布はHPKEのまま。

40M-6 の一般チャンネルでは channel-activity.sql が必須。40M-5 の公開D1に適用していないため、そのままWorkerのみ公開しない。channel-mls.sql と channel-files.mjs は隔離した Miniflare 専用。CHANNEL_LOAD=yes で node --import tsx checks/channel-check.mjs を実行すると公開鍵の事前登録、交換、強制終了、タブ競合、添付取得中の取消、容量試算を確認できる。

新環境は40M-5。channel-retention.sql の後に channel-replies.sql を一度適用済み。端末交換の承認には新しい start.js が必要。Firestore の streamControl/generation は承認と同じトランザクションで更新する。Worker は追加端末への配信前に世代を確認し、失敗・変更時は権限を再確認する。旧版を開いたままの場合は更新する。chat-lab/checks/channel-stream-check.mjs は認証と世代取得を模擬した配信単体試験。CHANNEL_LOAD=yes で node --import tsx checks/channel-check.mjs を実行すると容量試算とローカルMLS交換を含む。公開版のサーバー投稿は個別HPKE。channel-relay.mjs は試験用で本番D1にはテーブルを作成しない。

新URLは https://covo-talk.web.app 。現在の https://covo-talk.pages.dev は別のプロジェクトで配信中。

- このフォルダーだけで検証・公開する。ルートの Firebase 設定、Pages、Worker、既存の管理者署名を使い回さない。
- JRE 21 以上とルートの開発依存関係、Playwright Chromium が必要。PowerShell で ./publish.ps1 はローカル検証のみ。-Publish を付けた場合だけ新環境に公開する。公開済みの検査は node check.mjs --live を使う。
- 公開先は https://covo-talk.web.app/ 。Googleまたはメールで登録し、登録済み管理者のChromeで /admission.html の申請を承認する。ユーザーIDを決めてフレンドを承認すると個チャを開ける。初回端末が手元にないときは「手元にないのでCovo運営に頼む」で番号を照合する。追加端末と、自分か相手の初回端末のどちらかで同じ個チャを開く。直近最大50件を引き継ぐ（暗号化後のデータ量により減少）。メール確認前・承認前は個チャを利用できない。
- 40M-3 は channel.sql の後に channel-retention.sql を1回だけ適用。公開Workerは従来の端末別暗号化を使用し、MLSを二重に適用する経路は検証専用。自分の投稿の取り消しは投稿可能な人が行う。所有者・管理者は他の投稿も取り消せる。ピンもこの2役。最新100件とピンを除く7日経過分は次回のチャンネル操作で整理。再送防止IDは保持。旧タブは再読み込みが必要。新しい長文の圧縮と取り消し通知は旧版未対応。
- 受信時は最大80件の差分をまとめる。4台以下は即時、5台以上は登録台数に応じ最長32秒の待ち時間。定期取得なし。投稿・権限変更・手動取り消し・ピンは待機させない。node checks/channel-window-check.mjs と CHANNEL_LOAD=yes の node --import tsx checks/channel-check.mjs で負荷を再現。無料枠の値は投稿頻度と送信者の分布に依存。
- 40M-2 は新D1に chat-lab/channel.sql を適用し、保護した本体を含むWorkerを更新。サーバーを開いて「# 一般」を選ぶ。旧タブは再読み込みが必要。1投稿2,000文字、履歴30件ずつ。既存のDMのMLSと独立。投稿ごとに本文鍵を生成し、宛先ごとにHPKEで保護する。端末登録前・再参加前の投稿は読めない。履歴の再配布と既読はまだない。端末の公開鍵の配信は認証済みWorkerを信頼し、MLSの前方秘匿性は備えない。node --import tsx checks/channel-check.mjs で検証する。
- 40M は chat-lab/guild.sql と covo-next-chat のみ。フレンド → サーバー → 作成する → フレンドを招待。招待先はサーバー一覧で7日以内に参加。上限は所有者込み30人。管理者はメンバーと閲覧のみの利用者を退出・BANでき、所有者は役割変更とBAN解除ができる。所有者は退出不可。サーバー名・役割・所属・招待はD1上の管理情報。40M-2 の「# 一般」でテキストを送受信する。node --import tsx checks/guild-check.mjs は chat-lab で実行する。
- 40L-5 は新環境の D1 に chat-lab/direct-archive.sql を追加。最初の端末で会話ごとに「履歴のバックアップ」→「保存して復元コードを表示」。コードは本人だけで保管。初回端末で同期した本文が対象で、直近最大200件・暗号化データ256 KiBまで。取り消した分は遡って補充しない。次回からは新着分だけを開いた会話で保存する。
- 承認済みの2台目で同じ会話を開き「復元コードで履歴を開く」を選択。両者の最初の端末が不在でも保存済みの本文は閲覧可能。新端末の通信鍵の更新にはどちらかの初回端末で会話を開く必要がある。ネット接続は必要。復元コードを紛失した場合は元の端末で再表示する。端末の確認番号やアカウントのパスワードは使えない。
- 公開用Worker・D1は covo-next-chat 専用。DirectSignals はWebSocketで更新を知らせる。認証と承認の照合は各APIで行い、本文・端末秘密鍵を通知に載せない。DB初期化と端末申請用索引は適用済み。40L-4 の追加テーブルとトリガーは chat-lab/direct-history.sql。既存DBに direct.sql を再実行しない。公開版には開発用の署名経路を含めない。
- admission/try-friends.ps1 -LiveCheck でローカルのFirebaseとMiniflareを使い中継なしの経路を検査。chat-lab/checks/public-check.mjs は本番に一時Authユーザーを作成・削除するため明示的に本番確認するときだけ実行する。
- 本番用 dist、秘密情報、過去の退避ファイルはこのサイトに置かない。次の認証画面は公開可能なシェルに限定し、保護された本体は別途承認後に取得する。サイトをまたいだCookieに依存しない。
- HostingのロールバックでDBやAuthは元に戻らない。障害時は現行サイトを案内し、新DBへの書き込みは停止したままにする。

## 40C-2 管理者端末の準備

ルートで node build-setup.mjs を実行してから検証する。署名端末は https://covo-talk.web.app/setup.html の通常のChromeで設定する。登録ファイルは公開鍵と署名、環境情報、管理者UIDを含むので公開しない。秘密鍵はブラウザー外に出さない。

登録時には管理用APIで新環境の管理者UIDを独立に確認して COVO_REVIEWER_ID に渡し、admission/verify-setup.mjs に保存ファイルのパスと本人から聞いた照合番号を渡す。標準出力の公開鍵を固定するまで承認を開放しない。公開ルールでは reviewer のカスタムクレームに加え reviewers/{uid}.active が必要。失効時は active を false にし、クレーム削除、セッション失効、配信ポリシーの無効化を行う。配信の試作は admission/gate.ts と node admission/gate-test.mjs。旧確認用Workerは現在のチャット配信に使わない。

## 40C の登録テスト

admission/ を直接配信しない。build-setup.mjs で許可したファイルだけ出力する。次のコマンドを admission/ で実行する。Googleのポップアップ用に apis.google.com から SDK スクリプトを読み込む。認証情報は架空で、エミュレーターにだけ渡す。

    firebase emulators:exec --project demo-covo-40b --only "auth,firestore" "node check.mjs"

テストでは模擬管理者の公開鍵をメモリー内で使用。公開ビルドでは admission/reviewer.pub の照合済み公開鍵を使う。

承認記録は申請時の公開鍵に対する署名。Firestore Rules は署名の正しさを検証しない。チャット側は独立した署名検証と最新の停止・失効確認を必須とし、status だけで許可しない。申請を承認しても端末の正式登録や旧履歴の移行は行わない。旧3件のログイン情報は切り離し済み。

## 40C-3 公開順

publish.ps1 はエミュレーターと配信テストを実行。-Publish のときだけ新環境の Rules、専用 Worker、Hosting の順で公開。Worker の設定は公開用Web設定から作成し、生成されたファイルをコミットしない。署名鍵を変更する場合は事前に失効し、確認済みの新公開鍵と reviewers 文書を合わせる。旧署名を自動で再承認しない。


## 40L-2 開発用個チャ

admission/try-friends.ps1 -Check はローカルの試験。-CloudCheck は専用の covo-next-direct-40l を再配備して一時的な開発中継の公開鍵を登録し、専用の永続D1に合成アカウントの暗号文を記録する。同時実行不可。承認と通知にはローカル環境が必要。テストに実際のメールや本文を使わない。専用DBは初回に direct.sql と direct-freeze.sql を適用済み。再試験時の再適用不要。通常公開の経路と分離し、新規ブラウザーにエミュレーターの認証を公開しない。
