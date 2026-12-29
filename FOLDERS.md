# Covo new のフォルダー案内

新しい画面を直すときは [next-covo/full-app](next-covo/full-app/)、共通部品は [src/components](src/components/)、旧版と見比べるときは [legacy-covo/src](legacy-covo/src/) から開きます。

## 新環境 [next-covo](next-covo/)

新環境とルートには、それぞれ専用の firebase.json、firestore.rules、database.rules.json があります。新環境のビルドや Firebase 操作は next-covo 内で行い、適用先を区別します。

| フォルダー | 役割 |
| --- | --- |
| [admission](next-covo/admission/) | ログイン、申請・承認、起動、チャット画面の入口。icons は画面用アイコン |
| [full-app](next-covo/full-app/) | 共通UIと新環境をつなぐ処理、サーバー管理、通知、履歴、D1の更新用SQL |
| [full-app/checks](next-covo/full-app/checks/) | 画面、権限、復帰、配信状態などの検証。ローカルの results は計測結果と検証入力 |
| [chat-lab](next-covo/chat-lab/) | DM・チャンネルの通信、Worker、D1の定義、負荷計測。計測用JSONには再試験で読み込むものがある |
| [chat-lab/checks](next-covo/chat-lab/checks/) | 通信、端末交換、切断・再接続などの検証 |
| [chat-pages](next-covo/chat-pages/) | 標準の通信先に接続できない場合の予備経路。covo-talk.pages.dev の /_chat/ から新環境のチャットWorkerへ転送。内部の site はその配信用ファイル |
| [site](next-covo/site/) | 新環境の Hosting 用。setup.html、welcome.css、covo.png、firebase-messaging-sw.js とビルド出力が同居 |
| chat-relay/service | ローカルに残る空の作業場所。現行のチャット処理は chat-lab にある |

## 共通コードと従来版の開発元

| フォルダー | 役割 |
| --- | --- |
| [src](src/) | 従来版のアプリと、新環境も読み込む共通コード |
| [src/components](src/components/)・[hooks](src/hooks/)・[state](src/state/) | 画面部品、操作処理、画面の状態管理 |
| [src/crypto](src/crypto/)・[security](src/security/)・[services](src/services/) | 暗号化、端末の安全管理、外部サービスとの接続 |
| [src/data](src/data/)・[types](src/types/)・[utils](src/utils/) | データ定義、型、共通関数 |
| [src/assets/images](src/assets/images/)・[emoji-assets](src/emoji-assets/) | コードから読み込む画像と絵文字素材 |
| [public](public/) | 公開用の静的ファイル。assets/aistudio は画像、ios-startup は起動画面、twemoji-17 は絵文字 |
| [security-server](security-server/)・[cloudflare-worker/src](cloudflare-worker/src/) | 従来版の端末・権限管理APIと通知用Worker |
| [config](config/)・[config/firebase](config/firebase/) | PWA の設定、Firebase データ設計とルール草案。実際のルールは各環境の直下 |
| [standalone/covo-web-notes](standalone/covo-web-notes/) | 単独で動かすメモ画面 |

## 旧Covoの保存版

[legacy-covo](legacy-covo/) に当時の構成を一式で保存しています。[保存元の説明](legacy-covo/SOURCE-ARCHIVE.md) と [ファイル一覧・ハッシュ](legacy-covo/SOURCE-MANIFEST.json) で出所と内容を確認できます。

- [src](legacy-covo/src/)・[public](legacy-covo/public/)・[standalone](legacy-covo/standalone/) は当時の画面、素材、単独アプリ。
- [security-server](legacy-covo/security-server/)・[cloudflare-worker](legacy-covo/cloudflare-worker/) は当時のサーバー処理。
- [config](legacy-covo/config/)・[scripts](legacy-covo/scripts/)・[tests](legacy-covo/tests/)・[docs](legacy-covo/docs/) は当時の設定、作業手順、試験、資料。

保存版は比較専用です。新環境のビルドは作業フォルダー直下の src を参照します。[旧版との機能差分](docs/legacy-feature-comparison.md) も参照してください。

## 検証・資料・ローカル作業

| フォルダー | 役割 |
| --- | --- |
| [tests](tests/)・[tests/browser](tests/browser/) | 共通のルール・連携試験とブラウザー操作試験 |
| [scripts](scripts/) | 配信準備、データ比較、利用量の確認 |
| [docs](docs/)・[docs/security](docs/security/) | 機能比較、運用手順、セキュリティ設計と検証記録。implementation はローカル進捗 |
| logs | 各作業場所で過去に出力されたログ。ツール実行時には元の場所にも再生成される |
| node_modules・dist | インストールした依存関係とビルド結果。dist を直接公開しない |
| .git・.aistudio・.firebase・.wrangler | Git 履歴、開発ツールの設定、Firebase と Cloudflare のローカル状態 |

ルートの package.json、ロックファイル、index.html、Vite・TypeScript・Firebase の設定、環境変数は各ツールや既存のコマンドが参照する位置にあります。

## ローカル確認の例

次の各行は Covo new 直下から実行します。従来のフォルダー内で実行する場合は、たとえば full-app 内で `node --import tsx checks/composer-recovery-check.mjs` と指定します。

```powershell
npm run lint
npm test
Push-Location next-covo
try {
  node build-setup.mjs --full
  node full-app/checks/hosting-check.mjs --local
} finally { Pop-Location }
npm run check:paths
node next-covo/full-app/inventory.mjs
```

checks 内には本番接続やテスト用アカウント作成を行うものもあります。check:paths は検証スクリプトを実行せず、相対インポートと固定のファイル参照を調べます。
