# Windows 版の回帰試験

初版は Windows 11 x64 で実行し、OS の完全なビルド番号、WebView2 の版、対象コミットと試験結果を記録する。未実施の試験は合格に含めない。Windows 10 22H2 x64 の試験は初版の公開条件から除き、紹介画面とリリースノートに「動作未検証」と明記する。

## 開発機での準備

リポジトリのルートから 64 ビットの PowerShell で実行する。Rust と MSVC、Windows SDK、WebView2 およびプロジェクトの Node 依存関係を使う。

```powershell
$env:CARGO_TARGET_DIR=Join-Path $env:LOCALAPPDATA 'Covo-dev-tools/windows54-target'
cargo test --manifest-path windows/app/Cargo.toml --locked --release
cargo build --manifest-path windows/app/Cargo.toml --locked --release
./windows/setup/build.ps1 -Lab
./windows/checks/pack-platform.ps1
```

各コマンドの終了コードが 0 であることを確認する。最後のコマンドが表示したフォルダーと同名の ZIP が検証用。テスト鍵で署名した架空の更新版を含むため配布には使わない。開発機の署名用秘密鍵とユーザーのデータは ZIP に含めない。

## Windows 11 開発機での通知消去の結合試験

`./windows/checks/notice-history.ps1` で試験用の通知先を2つ登録し、同一のタグを4件ずつ送る。片方の個別消去と一括消去の後も、もう片方に4件残ることを確認する。通知先には試験専用の識別子を使う。配布版のバナーからの起動先は別途確認する。

リポジトリのルートから `./windows/checks/notice-history.ps1 -Ledger` を実行する。Node と Cargo が必要。テスト専用の登録先で、個チャとチャンネルに同じメッセージ ID を用意する。実際の配信判定・履歴管理と Rust の通知登録・照合・消去を接続し、Windows 通知センターの残りが新着 4 件、既読後 3 件、削除後 2 件、復帰後 1 件、再送後 1 件、ログアウト後 0 件になることを確認する。ポップアップと音は無効。再送時に通知を再発行しないことも確認する。通信相手と保存領域は模擬し、アプリ内の IPC は試験用の標準入出力に置き換える。実会話・バナー・インストール版での試験は別途行う。

## OS 別の確認

検証用 ZIP を展開し、そのフォルダーで以下を実行する。テスト用のプロファイルと登録先を使う。ログイン画面は実際の Web 版から取得する。通知センターに無音の試験通知を登録し、1 件ずつ消去する。通常利用中のテストアプリが開いている場合は実行を中止する。

```powershell
./verify-platform.ps1 -SoakSeconds 900
```

同じフォルダーに `Covo-result-*.json` が残る。OS と WebView2 の版、検証キットの識別用ハッシュ、試験結果、時刻、待機秒数を記録する。自動送信はしない。通常はバナーを表示せず、下記の URL 起動試験まで実行する。バナーをクリックできる環境では `-InteractiveBanner` を追加すると、その結果も記録する。インストール済みの環境で URL の登録があると、起動試験は既存の登録を保護するため停止する。

インストール先と登録の競合、全起動方法、更新中の強制終了、容量不足の模擬、署名拒否、更新ツール破損、修正版優先、切り戻し、失効版拒否、復旧停止、通知履歴、トレイ復帰と完全終了を検査する。復旧の分岐試験では起動結果を模擬する。子プロセスの異常終了・起動応答の有無は別に検査する。メモリ計測はネイティブプロセス単体。

### Windows の通知からの起動

検証キットの `./banner.ps1 -ProtocolOnly` は通知センターに無音で試験通知を登録し、別途 Windows に通知用 URL を開かせ、試験用の常駐プロセスで ID の一致と復帰を確認する。実バナーのクリック試験は引数なしの `./banner.ps1` で行い、「Covo 通知テスト」の本文を表示中にクリックする。表示が抑制された場合やクリックされなかった場合は不合格になる。Windows の設定は変更しない。

どちらの試験も既存の Covo プロセスまたは URL 登録があれば停止する。検証中は一時的に `covo://` を検証用実行ファイルに割り当て、終了時に試験用の登録だけを解除する。実際のアカウントでの遷移はインストール版で別途確認する。

## Web との結合

- `node windows/checks/slow-login.mjs` はビルド済みのログイン画面を通常条件と遅延 350 ms、gzip 換算 64 KB/秒、CPU 4 倍減速の模擬条件で開く。実際の認証情報は使わない。
- `node windows/checks/profiles.mjs` は Chrome と Edge の各 2 プロファイルを分離して連携、解除、別アカウントを確認する。通知先 API は模擬する。
- `node windows/checks/desktop-ui.mjs` はタブ、検索、ドラッグ、通知からの選択、画面の一時停止と復帰、未送信入力の保護を確認する。
- `node windows/checks/drafts.mjs` は暗号化保存、再読み込み、参加状態の変更、同時編集、削除を確認する。
- `node windows/checks/desktop-notices.mjs` は部分既読、投稿削除、競合、コールド起動を確認する。
- `node windows/checks/download.mjs` は未公開と公開の 2 条件で紹介画面を確認する。検証時だけ公開版の番号を差し込み、外部からファイルを取得しない。

```powershell
$env:COVO_COLD_CLICK='1'
$env:COVO_DESKTOP_CHECK='1'
$env:COVO_DESKTOP_NINE='1'
$env:COVO_TRAFFIC_CHECK='1'
$env:COVO_CHAT_OPEN='1'
$env:COVO_RESUME='1'
$env:COVO_BASELINE='1'
./admission/try-friends.ps1 -Develop -Check
```

新しい PowerShell で環境変数を引き継がずに Web 単独の `npm run build` と引数なしの `./publish.ps1` も実行する。

## 別途必要な確認

インストール版で実際の通知バナーをクリックし、該当アカウントの個チャ・チャンネル・9 タブ時の選択先を確認する。実際のスリープと回線変更、別 PC との同時受信、Google ログイン、更新後の初回起動、実際のサインイン時の起動を確認する。テスト用に送った投稿が別端末で既読または削除された場合、該当通知だけが消えることを確認する。

更新の署名は Windows の発行元署名とは別に検証する。公開候補を作る際は `./windows/setup/build.ps1` の後に `./windows/checks/package.ps1` を使う。予備鍵での検証は両方に `-Reserve` を指定する。再ビルドすると署名やハッシュが変わるため、公開直前に同じ一式を照合する。公開対象は CovoSetup.exe、Covo.exe、app.gz、windows.release の 4 件。公開リンクの取得と再照合が成功するまで Web の公開バージョン欄を空に保つ。

## Google の本人確認

Windows では既定のブラウザーで [Google のデスクトップ向け OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) を開く。登録した Desktop app のクライアント ID をビルド時の COVO_GOOGLE_DESKTOP_ID に設定する。必要な場合のみ同じデスクトップ用の COVO_GOOGLE_DESKTOP_SECRET をビルド時に設定する。インストール版に含めた値は利用者から読み取れる。Web 用シークレット、管理鍵、認証情報ファイルを入れない。設定変更後は本体とインストーラーを再ビルドする。

```powershell
./windows/checks/build-candidate.ps1 -ClientFile $desktopJson -ValidateOnly
./windows/checks/build-candidate.ps1 -ClientFile $desktopJson
node windows/checks/google.mjs
firebase emulators:exec --config admission/firebase.json --project demo-covo-40b --only auth "node windows/checks/google-emulator.mjs"
```

$desktopJson はリポジトリ外のデスクトップ用設定 JSON のパス。最初のコマンドは種類とプロジェクトだけを検査する。次のコマンドは Windows PowerShell 5.1 で実行し、本体、隔離インストール試験、署名、配布候補の分離と照合まで行う。設定値はコマンド引数や出力に記載しない。

模擬試験と設定の有無の検査だけでは、実際の Google ログインは確認できない。公開前に対象プロジェクトと Windows の組み合わせで、ログイン、再認証、別アカウントの拒否、連携、取り消し、復帰を確認する。確認中に表示された認証コードやブラウザーの戻り先 URL は記録しない。

### 本人操作をまとめて確認する場合

設定済みの本体をビルド後、`./windows/checks/pack-platform.ps1 -ClientFile $desktopJson` でこの PC 専用のキットを生成する。展開先で `./verify-platform.ps1 -InteractiveGoogle -InteractiveBanner` を実行する。Google の選択画面を既定ブラウザーで開き、認証後にアプリ側の処理で ID トークンを受け取って破棄する。トークンや個人情報は結果ファイルに書き込まない。続いて Windows のテスト通知をクリックする。Google での許可を取り消した場合も通知試験を続ける。

`googleOAuth` は Google からの応答までを記録する。Firebase ログインと会話の表示はインストール版で確認するため、`googleLogin` とは別に扱う。設定入りキットは配布しない。

## 一般版とベータ版を同時に検証する場合

`./windows/checks/coexistence.ps1` は一時フォルダーと試験専用のレジストリで、両版の登録順・削除順を入れ替えて4通りを検証する。デスクトップ、スタートメニュー、固定リンクの修復、自動起動、通知の識別子、URL 起動と削除登録を確認する。起動先はダミーファイルで、実際のタスクバー操作や本体の起動は別途確認する。

各版のビルド直後に package.ps1 の検査を済ませ、別々の候補フォルダーに保管する。両版の照合では、各インストーラー内の署名付きマニフェスト、本体、起動プログラム、更新用公開鍵を比較する。同じバージョンでも別ビルドのファイルが混じった場合は、元の一式に戻して再検査する。ベータ版の認証対象を設定したら、以下で両版の署名、実行ファイル、起動プログラム、ベータ版のインストーラーと認証対象の一致をオフラインで再確認する。

```powershell
./windows/checks/channels.ps1 -Stable $stableCandidate -Beta $betaCandidate
```

一般版のテスト中にインストール済みのベータ版が起動していても、既知の別版のインストール先であれば常駐試験を実行できる。同じ版や不明な場所から実行されている場合は停止する。公開時に package.ps1 で使用する最後のビルドは一般版にする。

- 初回インストール画面のショートカットは初期オフ。行全体のクリックとスペースキーで選択し、一般版は Covo、ベータ版は Covo Beta のリンクで固定の起動プログラムが開くことを確認する。
- アプリ情報からも作成できること、繰り返しても増えず、同名の無関係なファイルを上書きしないことを確認する。
- 最大化と復元をボタン、タイトルバーのダブルクリック、Windows キーと矢印で切り替え、アイコンと読み上げ名が次に実行する操作を示すことを確認する。
- 通知が届いてからアカウントを切り替えた場合、別アカウントの会話や招待を開かないこと、招待を処理した後とログアウト時に通知が消えることを確認する。

## 配布候補と公開後の照合

ビルドした package フォルダーはコンパイラーの出力も含むため、そのまま配布しない。上記 4 ファイルだけを空のフォルダーにコピーし、そのパスを $candidate に指定する。

```powershell
./windows/checks/package.ps1 -Candidate $candidate -RequireGoogle
```

必須の OS 別試験と公開前確認がすべて通ったら、照合済みの 4 件を windows-v<版番号> のリリースに添付する。公開後、再ビルドする前に次を実行する。公開先への書き込みは行わない。

```powershell
./windows/checks/package.ps1 -Candidate $candidate -Public
```

版指定の 4 件と latest/download/windows.release の全件が同じ候補と一致してから Web の案内を有効にする。取得失敗や不一致では案内を止め、問題のリリースを取り下げて直前の正常版を最新に戻す。初回公開で正常版がないときは案内を閉じたままにする。すでに取得された更新は取り下げだけでは消えないため、影響範囲を確認し、起動時の復旧と署名済みの修正版を検証する。

## 端末登録を含むアンインストール

- `node windows/checks/removal.mjs` で既定動作、キャンセル、通信失敗、承認端末、別アカウント、重複実行を確認する。
- `COVO_FULL`、`COVO_PROTECTED_TEST`、`COVO_DEVICE_SYNC_CHECK`、`COVO_REMOVE_WINDOWS` をそれぞれ 1 にして `./admission/try-friends.ps1 -LiveCheck` を実行する。エミュレーターで追加端末の自己解除、成功応答、元の端末での投稿を確認する。Windows 側の終了要求だけを模擬する。
- `./windows/setup/build.ps1 -Lab -FilesOnly` は使用中の Covo を停止せず確認できる。テスト用プロファイルの削除再開と隣接ファイルの保持を確認する。常駐時の通知リンク試験は省略されるため、一般配布前には通常の -Lab も実行する。
- 実際の削除試験では使い捨ての Windows ユーザーと試験用アカウントを使う。既定では保存データが残る。削除を選ぶとアプリで対象を再確認し、追加端末の解除成功後に Windows 版の WebView2 プロファイルを削除する。ほかのブラウザーやサーバー上の会話は対象外。承認端末や複数アカウントでは処理を止める。

## タイトルバー両端の操作判定

`channels.ps1` で署名と内容を照合した候補を使い、一般版とベータ版の両方で次の試験を行う。

```powershell
./windows/checks/title-edge.ps1 -Candidate $stableCandidate
./windows/checks/title-edge.ps1 -Candidate $betaCandidate
node windows/checks/desktop-ui.mjs
```

`-Maximize` を付けると、入力中のデスクトップと切り離した試験用デスクトップで、最大化と復元を2回繰り返す。Windows 11 の角丸設定を通常サイズと復元直後に読み取り、復元後のサイズと左右上端、最大化時のリサイズ用ウィンドウの無効化も検査する。ユーザーのデスクトップには切り替えない。

最初の2件は候補の本体を展開してハッシュを照合し、専用プロファイルの非表示ログイン画面を起動する。初期サイズとリサイズ後の2サイズで、子ウィンドウのサイズ変更領域、親の WM_NCHITTEST、画面端までの余白を調べる。左右と下辺のサイズ変更も確認する。最後の試験はブラウザーでタイトルバー両端のクリックを確認する。実際のマウスによる操作、複数ディスプレイ間の移動、タッチ操作は別途確認する。
