# Covo new のフォルダー案内

新しい画面を直すときは [full-app](full-app/)、共通部品は [src/components](src/components/)、旧版と見比べるときは [legacy-covo/src](legacy-covo/src/) から開きます。

## 現行版（ルート直下）

ルートの [firebase.json](firebase.json) は現行版専用です。Firestore は admission 内のルールと索引、Realtime Database はルートの database.rules.json を参照します。従来版の試験用ルールは [互換試験用設定](legacy-covo/compat/config/firebase/compat/) に分離しました。

| フォルダー | 役割 |
| --- | --- |
| [admission](admission/) | ログイン、申請・承認、起動、チャット画面の入口。icons は画面用アイコン |
| [full-app](full-app/) | 共通UIと新環境をつなぐ処理、サーバー管理、通知、履歴、D1の更新用SQL |
| [full-app/checks](full-app/checks/) | 画面、権限、復帰、配信状態などの検証。ローカルの results は計測結果と検証入力 |
| [chat-lab](chat-lab/) | DM・チャンネルの通信、Worker、D1の定義、負荷計測。計測用JSONには再試験で読み込むものがある |
| [chat-lab/checks](chat-lab/checks/) | 通信、端末交換、切断・再接続などの検証 |
| [chat-pages](chat-pages/) | 標準の通信先に接続できない場合の予備経路。covo-talk.pages.dev の /_chat/ から新環境のチャットWorkerへ転送。内部の site はその配信用ファイル |
| [site](site/) | 新環境の Hosting 用。setup.html、welcome.css、covo.png、firebase-messaging-sw.js とビルド出力が同居 |

## 共通コードと従来版の開発元

| フォルダー | 役割 |
| --- | --- |
| [src](src/) | 従来版のアプリと、新環境も読み込む共通コード |
| [src/components](src/components/)・[hooks](src/hooks/)・[state](src/state/) | 画面部品、操作処理、画面の状態管理 |
| [src/crypto](src/crypto/)・[security](src/security/)・[services](src/services/) | 暗号化、端末の安全管理、外部サービスとの接続 |
| [src/data](src/data/)・[types](src/types/)・[utils](src/utils/) | データ定義、型、共通関数 |
| [src/assets/images](src/assets/images/)・[emoji-assets](src/emoji-assets/) | コードから読み込む画像と絵文字素材 |
| [public](public/) | 公開用の静的ファイル。assets/aistudio は画像、ios-startup は起動画面、twemoji-17 は絵文字 |

## 従来版の互換試験 [legacy-covo/compat](legacy-covo/compat/README.md)

この中だけが従来版の作業用です。親フォルダーにある同名の保存版とは区別してください。ルートの src と public を共用します。

| compat 内のフォルダー | 役割 |
| --- | --- |
| [security-server](legacy-covo/compat/security-server/)・[cloudflare-worker](legacy-covo/compat/cloudflare-worker/) | 従来版の端末・権限管理APIと通知用Worker |
| [config](legacy-covo/compat/config/) | 従来版のPWA設定、Firebaseのルール・索引と設計資料 |
| [tests](legacy-covo/compat/tests/)・[tests/browser](legacy-covo/compat/tests/browser/) | 従来版のルール・連携試験とブラウザー操作試験 |
| [scripts](legacy-covo/compat/scripts/) | 配信準備、データ比較、利用量の確認 |
| [standalone](legacy-covo/compat/standalone/) | 単独で動くメモ画面 |
| dist・.aistudio・chat-relay | 従来版のビルド結果、ローカルの制作素材、旧中継の空の作業場所。dist を直接公開しない |

## 旧Covoの保存版

[legacy-covo](legacy-covo/) に当時の構成を一式で保存しています。[保存元の説明](legacy-covo/SOURCE-ARCHIVE.md) と [ファイル一覧・ハッシュ](legacy-covo/SOURCE-MANIFEST.json) で出所と内容を確認できます。

- [src](legacy-covo/src/)・[public](legacy-covo/public/)・[standalone](legacy-covo/standalone/) は当時の画面、素材、単独アプリ。
- [security-server](legacy-covo/security-server/)・[cloudflare-worker](legacy-covo/cloudflare-worker/) は当時のサーバー処理。
- [config](legacy-covo/config/)・[scripts](legacy-covo/scripts/)・[tests](legacy-covo/tests/)・[docs](legacy-covo/docs/) は当時の設定、作業手順、試験、資料。

保存版は比較専用です。新環境のビルドは作業フォルダー直下の src を参照します。[旧版との機能差分](docs/legacy-feature-comparison.md) も参照してください。

## 検証・資料・ローカル作業

| フォルダー | 役割 |
| --- | --- |
| [scripts](scripts/) | 現行版の参照パスと Firebase 設定の照合 |
| [docs](docs/)・[docs/security](docs/security/) | 機能比較、運用手順、セキュリティ設計と検証記録。implementation はローカル進捗 |
| logs | 各作業場所で過去に出力されたログ。ツール実行時には元の場所にも再生成される |
| node_modules | 現行版と従来版で共有する開発用パッケージ |
| .git・.firebase・.wrangler | Git 履歴、Firebase と Cloudflare のローカル状態 |

現行版は legacy-covo なしで npm run dev、npm run build、npm test、npm run test:browser を実行できます。従来版は同じ場所で npm run build:compat を実行します。

## ローカル確認の例

次の各行は Covo new 直下から実行します。各機能のフォルダー内で実行する場合は、たとえば full-app 内で `node --import tsx checks/composer-recovery-check.mjs` と指定します。

```powershell
npm run lint
npm test
npm run build
node full-app/checks/hosting-check.mjs --local
npm run check:paths
node full-app/inventory.mjs
node chat-lab/feature-audit.mjs
```

checks 内には本番接続やテスト用アカウント作成を行うものもあります。check:paths はビルドで検査用の CSS などを生成してから、各検証スクリプトを実行せずに相対インポートと固定のファイル参照を調べます。
