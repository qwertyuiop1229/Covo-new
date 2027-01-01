# Windows 版の配布

Web の受信ボックス左に、ベータ版、一般版の順に入手ボタンを表示する。未ログインでは両方を非表示にする。

## インストール先と本人確認

0.1.11 以降、既存端末の登録と WebView2 のログイン状態を維持するため、旧ベータ版の保存先を Covo Beta が引き継ぐ。一般版は別のアプリとしてインストールする。

| 項目 | Covo Beta | Covo |
| --- | --- | --- |
| LocalAppData 内 | Programs/Covo | Programs/Covo Stable |
| アプリ ID・個人データ | dev.covo.windows | dev.covo.windows.stable |
| 自動起動・削除の登録 | CovoDesktop | CovoStable |
| 通知・連携リンク | covo | covo-stable |
| 署名対象の配布形式 | covo.windows.x64.beta.v1 | covo.windows.x64.stable.v1 |

セットアップの許可待ちは status で照会する。この時点で許可は消費しない。インストール時には confirm で同じ申請の許可を一度だけ消費する。どちらも配布中のセットアップ全体の SHA-256 を照合する。照合は正規クライアントでの整合性チェックであり、OS の発行元証明や改変された別プログラムの実行防止を保証しない。

## 管理者ベータ版

1. Windows のバージョンを上げ、windows/checks/build-candidate.ps1 に -Beta と -ClientFile を指定する。署名鍵、OAuth 設定、出力先はリポジトリの外に置く。
2. node windows/checks/seal-beta.mjs <候補フォルダー> で署名と内容を検証し、暗号化する。バージョンごとに新しい鍵を使う。同じ番号の再利用は禁止。
3. chat-lab/windows-beta.mjs の version と digest を更新する。digest は元の CovoSetup.exe の SHA-256。node windows/checks/beta.mjs <候補フォルダー> と node windows/checks/download.mjs を実行する。chat-lab から node checks/windows-beta-check.mjs <候補フォルダーの絶対パス> で権限と同時承認も検証する。
4. 既存の CHANNEL_MEDIA KV に windows-beta:<バージョン> というキーで beta/key.bin をバイナリ保存する。同じ名前空間で windows-stage:<バージョン> に beta/stage.bin を保存する。鍵はコミット、添付、ログ出力しない。
5. GitHub タグ windows-beta-v<バージョン> に CovoSetup.exe、beta/CovoSetup.exe.enc、windows.release、Covo.exe、beta/app.gz.enc を --prerelease --latest=false で公開する。beta.mjs の試験に --live を加えて復号後の一致を確認し、一般更新先に変更がないことを確認する。
6. 通常の Web 公開前テストと公開を実施。Google でログインした有効な運営所有者が青い矢印で入手する。0.1.6 以降は「本人確認に進む」で軽量の確認画面が開く。セットアップと同じコードを確認して、ブラウザーで「インストールを許可」を押す。セットアップは最大3分待ち、許可を検出すると前面に戻る。「インストール」を押すと、対応する旧版に通常終了を要求してから更新する。保留中の認証や端末解除は強制終了しない。新しい許可は直前の許可を置き換える。承認は発行から2分以内に一度だけ使用できる。許可後の権限変更は発行済みの2分間の許可には反映されない。

運営所有者、権限管理、登録署名のすべてが必要。アプリ内での入手時とインストールの許可時に再判定する。公開URLからの取得は自由。0.1.14以降は初回導入後、ログインした管理者の権限を確認して更新用の鍵を取得し、署名済みの更新を準備する。公開ソースからの独自ビルドや正規取得者によるファイルの再配布まで制御する機能はない。0.1.10 からはベータビルドにだけ実際のバージョンを渡し、ログイン後の手動確認と自動確認で windowsBeta の status を使う。自動確認は同じ利用者と版で成功後12時間省略する。旧版の未ログイン時の誤通知防止のため、公開 release.json の windowsBeta は 0.1.9 に固定する。手動設定時は自動確認しない。新版の「Web 版で入手」から管理者のダウンロード画面を開く。旧版では受信ボックスの左の青いボタンから入手する。セットアップを実行する場合は毎回管理者確認が必要。

### 0.1.12 以降のセットアップ通信の検証

Windows の配布候補では、起動する EXE 自身が .NET Framework 4.8 を対象にしていることを package.ps1 で検査する。PowerShell 内だけで実行するとホストの TLS 設定が適用されるので、単独起動の不具合を見落とす。windows-beta-check.mjs は Windows 上でセットアップと同じソースからテスト用 EXE を作り、ローカルの許可に対して「インストール」が押せる状態になることを確認する。実際のインストールは行わない。

配信後はリポジトリのルートで `node windows/checks/approval-runtime.mjs <候補フォルダー>` を実行する。ランダムな未承認の申請で本番の status に一度接続し、202 が返ることを確認する。許可は発行・消費しない。

## 一般版

-Beta を外して別の新しいバージョンをビルドする。公開タグ windows-v<バージョン> に署名済みの windows.release、app.gz、Covo.exe、CovoSetup.exe を公開して latest とする。windows/checks/package.ps1 -Candidate <候補フォルダー> -Public で照合後、src/components/WindowsDownload.tsx の publishedWindowsVersion にバージョンを設定して Web を更新する。GitHub の一般版ファイルはログインなしでも取得できる。
