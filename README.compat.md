# 従来版の互換試験

現行版の開発手順は [README](README.md) を参照してください。以下の Vite 用 dev・preview は従来版向けです。旧環境のローカル設定は firebase.compat.json に分離しました。ルートの firebase.json は現行版専用です。

**公開開発バックアップ。Covo独自のコード・素材は権利留保です。** [利用条件](LICENSE.md)

[フォルダー案内と検証コマンド](FOLDERS.md) · [現行版](README.md) · [旧Covoの保存版](legacy-covo/SOURCE-ARCHIVE.md) · [旧Covoとの機能差分](docs/legacy-feature-comparison.md)

日本語のチャット PWA。最初の端末を登録し、相手の公開鍵の指紋を照合すると、1対1の DM を Olm で暗号化して送受信できる。テキストチャンネルも MLS で暗号化し、追加・退出・BAN に応じて鍵を更新する。既存の Firestore 履歴は参加者が閲覧でき、RTDB の旧データは移行まで保存したままアクセスを閉じる。

[Phase 2 の DM 実装と検証](docs/security/security-phase-2.md) · [Phase 1 の端末鍵](docs/security/security-phase-1.md) · [セキュリティのロードマップ](docs/security/security-phase-0.md)

[Phase 3 の復旧・端末管理と API の設定](docs/security/security-phase-3.md) に、回復コード、復旧用パスフレーズ、QR 承認、紛失端末の失効の手順を記載しています。

[Phase 4 のグループ E2EE](docs/security/security-phase-4.md) に、チャンネルの使い方、再鍵交換、テストを記載しています。ファイル送信と通話は開発対象外のため Phase 5 と Phase 6 は見送り、[Phase 7 の公開前検証](docs/security/security-phase-7.md) に、実装済みの機能の検証と本番ビルドのヘッダー設定を記載しています。

元の Windows プロジェクトへ上書きする場合は [反映・デプロイ手順](docs/windows-update.md) を参照してください。

## ローカルで確認

Node.js 22 以降を使用する。最初に `firebase-applet-config.example.json` を `firebase-applet-config.json` にコピーする。例の設定はローカル用で、本番の設定と認証情報はリポジトリの外で管理する。添付の `bun.lock` で依存関係を固定する。

```bash
npx --yes bun install --frozen-lockfile
VITE_COVO_DEMO_ONLY=1 npm run dev
```

デモでは Firebase にログインせず、サンプルデータと設定の「セキュリティセンター」を表示する。通常の開発起動は `npm run dev`。Firebase に接続して確認する場合は `firebase-applet-config.json` と Worker の設定を検証環境の値に変更する。

## 検証

```bash
npm run lint
npm test
npm run build:compat
npm run test:rules
npx playwright install chromium firefox webkit
npm run test:browser
npm run test:pwa
```

`test:rules` はローカルの Auth・Firestore・RTDB Emulator と Java 21 以降を使用する。`firebase.emulator.json` の対象は `demo-covo-rules`。実サービスには接続しない。

`config/firebase/compat/firestore.rules` は既存履歴、招待参加、端末公開鍵の初回登録、Olm 暗号文の配信、平文書き込み停止を定義する。`config/firebase/compat/database.rules.json` は旧 RTDB のアクセスを閉じ、オプションのオンライン状態専用パスだけに権限を定義する。[有効化・検証手順](docs/live-presence.md)`cloudflare-worker/` は既存の通知購読解除のみを扱い、新規登録と送信を停止する。

## 絵文字画像

Twemoji graphics © Twitter, Inc. and other contributors. [Twemoji v14.0.2](https://github.com/twitter/twemoji/tree/v14.0.2) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。一部の PNG を原版のまま同梱しています。
