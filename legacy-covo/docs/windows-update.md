# Windows の元プロジェクトへ反映する

この ZIP は、元の ZIP を展開して使っている Covo フォルダーに、ファイルを上書きするためのものです。2026年12月11日に行った Phase 7 再レビュー版を収録しています。

## 1. 元のフォルダーに上書きする

1. Windows のエクスプローラーで、今使っている Covo フォルダーを複製してバックアップします。
2. 今回の ZIP を別の場所へ展開します。
3. 展開したフォルダーを開き、`package.json`、`src`、`public` が見える階層の**中身**をすべて選択します。元の Covo フォルダーの `package.json` がある階層に貼り付け、「ファイルを置き換える」を選びます。

ZIP には実際の `.env`、`.env.local`、`.env.production`、`.firebaserc`、`firebase.json`、`firebase-applet-config.json`、`cloudflare-worker/wrangler.toml`、サービスアカウント鍵を含めていません。元のフォルダーへの上書きコピーで、これらのローカル設定を引き継げます。空のフォルダーで始める場合は、元の ZIP を先に展開します。

## 2. 設定を確認してビルドする

- 既存の `.env` では、`VITE_COVO_SECURITY_API_URL` に稼働中の端末管理 API の HTTPS URL を設定します。Pages などでフロントから API へ中継する構成なら `/` を指定します。既存の `VITE_PUSH_WORKER_URL` は購読解除用に利用できます。
- `firebase-applet-config.json` の `projectId`、`firestoreDatabaseId` を確認します。端末管理 API の `COVO_FIREBASE_PROJECT_ID` と `COVO_FIRESTORE_DATABASE_ID` は同じ値にします。既定の Firestore の場合は API 側でデータベース ID の指定を省略できます。
- API は Node.js のサーバー環境で `npm run security:start` を起動します。`COVO_APP_ORIGIN` には公開する PWA のオリジン（末尾のスラッシュなし）を設定し、Firebase Admin の認証はサーバー側で設定します。静的ファイルを Pages に置く手順とは別です。

Node.js 22 以降を使い、CMD で元の Covo フォルダーを開きます。

```cmd
cd /d "C:\path\to\Covo"
npx --yes bun install --frozen-lockfile
npm run lint
npm test
npm run build
```

デモを試すときは別の CMD で同じフォルダーを開きます。

```cmd
set "VITE_COVO_DEMO_ONLY=1"
npm run dev
```

`http://localhost:3000` では元のデモ画面を確認できます。公開用ビルドでは、CMD と `.env`・`.env.production` などの `VITE_COVO_DEMO_ONLY` を未設定または `0` にします。

### Covo の Cloudflare Workers 構成

本番では端末管理 API を独立した Cloudflare Worker の covo-security-api で実行する。Cloudflare Pages のフロントは .env の VITE_COVO_SECURITY_API_URL でこの Worker を参照する。フロントの作り直しは API の URL を変更したときに必要。

Worker の設定は security-server/wrangler.jsonc にある。Google の認証情報は Worker シークレットの COVO_FIREBASE_SERVICE_ACCOUNT で管理する。認証情報を開発フォルダー、フロント用 .env、dist に書き出さない。

API の更新前に Wrangler のドライランと Firebase Emulator の検証を行う。ローカル Wrangler を Auth と Firestore の Emulator に接続した状態で、COVO_TEST_REST_STORE=1 と COVO_SECURITY_WORKER_URL=http://127.0.0.1:47993 をテストプロセスに設定すると、npm run test:rules で REST トランザクションと Worker の HTTP 経路を検証できる。テスト用の Worker には demo-covo-rules、Firestore の (default)、オリジン http://127.0.0.1:5173、両 Emulator のループバックアドレスを指定する。

グループチャットは画面を表示中に更新通知を購読し、更新時に差分を取得する。既存のサーバーメンバー購読から権限変更を検知する。参加者が自分だけの場合、グループと自分の端末の更新通知が利用できる間は API の定期確認を停止する。ほかの参加者や参加待ちがいる場合は、別の端末や権限の変化を検査するため、15秒の定期確認を残す。グループの更新通知を利用できない場合は2.5秒の確認に戻り、タブが非表示の間はグループの購読と定期確認を停止する。

## 3. 元の公開先へ反映する

1. 先に検証環境で端末管理 API を起動し、Firestore と Realtime Database のルールを更新してログイン、DM、グループ、復旧を試します。本番でも API・Rules・フロントを同じ Firebase プロジェクトにそろえます。
2. Firebase CLI を使う場合は、既存の `firebase.json` が `firestore.rules` と `database.rules.json` を参照し、利用中の**名前付き Firestore データベース**を対象にしていることを確認します。既存の構成を確認したうえで、必要な対象だけ指定して更新します。

```cmd
npx firebase-tools deploy --only firestore:rules,database --project YOUR_FIREBASE_PROJECT_ID
```

3. Firestore Rules の更新が完了してからフロントを公開します。新しいクライアントが暗号化DMに保存する宛先鍵世代を、新Rulesが受け付けて検証します。Cloudflare Pages の既存プロジェクトへ公開する場合は、ルートで以下を実行します。別名で運用している場合は現在のプロジェクト名を使います。

```cmd
npm run build
npx wrangler pages deploy dist --project-name=covo-talk
```

元の通知 Worker を本番で使っている場合は、保存していた Worker の設定を確認し、元と同じ Worker に更新版を反映します。今回の Worker は新規購読と通知配信を停止し、購読解除を扱います。

```cmd
cd cloudflare-worker
npx wrangler deploy
```

公開後は、2つの検証用アカウントで DM とグループの送受信、端末管理 API の接続を確認します。iPhone ではホーム画面に追加した PWA からも起動してください。Cloudflare Pages 以外を使う場合は [本番用 PWA のヘッダー](security-phase-7.md#本番用-pwa-のヘッダー) を参照してください。

## 暗号化 DM の小容量添付

開発版の添付は、Workers Free に含まれる KV を使用する。上限は1ファイル25 MiB（暗号化タグ16バイトを含む）、保存期間は3日。KV の容量と日次操作の枠は、通知など同じアカウントの利用分との合計で管理する。期限切れと空き容量不足のときは送信・保存を拒否する。ファイル選択やチャット表示だけでファイル本体を転送せず、明示操作時にのみ送信・受信する。画像と動画の初期選択は圧縮で、失敗してもオリジナルへ自動変更しない。画像は長辺と画質を調整し、透明画像は透明度を保持する。動画の圧縮は対応ブラウザー・コーデックで20秒以内。対応できない場合や上限を超える場合は画面に理由を表示する。

テスト環境では security-server/worker.ts の COVO_DM_ATTACHMENTS バインディングに専用 KV を指定し、フロントに VITE_COVO_DM_ATTACHMENTS=1 を設定してビルドする。ローカル Worker では KV を模擬できる。本番の既定ビルドでは添付ボタンが無効。添付の閲覧には対応版のクライアントが必要なので、公開時はクライアントの更新経路も確認する。

ファイルは送信端末で AES-GCM によって暗号化され、Worker はバイナリだけを DM のパスにひも付けて保存する。ファイル名と復号情報は既存の Olm 暗号文に含まれる。Worker はアップロード時に DM の参加者・ブロック・有効な端末を確認し、ダウンロード時に参加者・有効な端末を確認する。受信済みのファイルは、他のチャット履歴と同じくブロック後も閲覧できる。
