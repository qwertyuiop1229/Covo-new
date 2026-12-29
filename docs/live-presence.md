# オンライン状態

アプリに入った端末ごとに、Realtime Database の接続記録を1件だけ作ります。画面を表示していて操作から5分以内の端末が1台でもあればオンライン、接続中の端末がすべて非表示または5分間無操作なら退席中、最後の接続が切れたらオフラインになります。取り込み中と手動の退席中は接続中に優先します。「オンライン状態を隠す」を選ぶと接続記録の読み取りが遮断されます。タブやウィンドウの移動時は退席中に切り替え、ページの停止または裏に回って15分経過したときは、このタブの接続だけを解放します。復帰ではページ表示、フォーカス、または最初の操作を拾います。OSがページイベントを送らずに終了した場合は、Firebaseが接続断を確認するまで時間差があります。

対象はホームのフレンド・DM相手、または表示中のサーバーメンバーです。対象が重なれば、購読を再利用します。アプリ側の定期ポーリング、Firestoreへの接続状態の読み書き、Cloud Functionsは追加していません。手動で設定を選んだときは、旧版互換のためFirestoreの設定も更新します。

## Safariとホーム画面アプリ

iOS・iPadOSのバックグラウンドでは、ブラウザーのタイマーが止まる場合があります。Covoは復帰の時点でも背景に移った時刻を確認し、期限を過ぎた接続だけを開き直します。短時間のフォーカス移動は400ms以内に戻れば連続した操作とみなします。先読み中のページは可視になるまでオンラインを公開しません。[WebKitのバックグラウンド実行の説明](https://webkit.org/blog/8970/how-web-content-can-affect-power-usage/)

旧版にあったページ離脱時の送信は、OSによる強制終了でページイベントが配られなければ実行できません。新Covoは接続前にFirebaseへ切断処理を登録し、OSのイベントとは独立に接続記録を消去します。回線が物理的に途切れた場合の反映時刻はFirebaseの検知に依存します。[WebKitの強制終了に関する報告](https://bugs.webkit.org/show_bug.cgi?id=199854) [Firebaseの切断処理](https://firebase.google.com/docs/database/web/offline-capabilities#managing_presence)

2026年12月17日時点のSafari正式版27.3と27.4ベータの公開情報を確認しました。ローカルではPlaywrightのWebKit 26.5と、iPhone・iPad相当の表示幅で、復帰時に起こるイベントを再現します。Apple実機のOSスケジューリングや、Safariのバックグラウンド通信を実測する場合は実機が必要です。[AppleのSafariリリースノート](https://developer.apple.com/documentation/safari-release-notes)

## 検証環境での有効化

このページは従来版用です。以下の Firebase コマンドは `legacy-covo/compat` 内で実行します。

1. Firebase の検証用プロジェクトに `database.rules.json` を反映します。旧メッセージや旧在席パスへの読み書きは閉じたままです。
2. Security Worker（Node 版ではサーバープロセス）の設定 `COVO_PRESENCE_RTDB_URL` に同じ Firebase プロジェクトの RTDB URL を指定します。本番Workerでは同じプロジェクトの Firebase Web API キーを `COVO_PRESENCE_AUTH_API_KEY` に設定し、専用の非対話ユーザー `covo-presence-writer` を使用します。短命のFirebase IDトークンをリクエスト時に取得し、在席のユーザー別パスだけに許可します。通常の管理APIには使用できません。
3. フロントの `VITE_COVO_PRESENCE_DATABASE_URL` に同じ URL を指定してビルドします。空なら従来の手動ステータス表示を使用します。
4. Google とメールの登録承認、停止、解除、削除、以前の端末からの再接続を確認します。手動の利用者リストは不要です。初回だけ、承認済みアカウントが通常どおりログインすると権限を補完します。一時停止が期限切れの場合も次の認証済み登録状態確認で復帰します。

停止・削除では Firestore に確定する前に RTDB を閉じ、古い端末の記録をまとめて消します。許可側は Firestore の確定後に反映します。RTDB が応答しないと停止リクエストをエラーで返します。RTDB を閉じた後に Firestore が失敗した場合は閉じたままで、同じ操作を再試行できます。削除後、RTDB に残るのは過去の許可を無効にする最小限の拒否記録だけです。

登録状態を確認した時点で在席権限に変化がなければ、RTDBの管理用読み取り1回・書き込み0回です。新規承認、普通の停止や解除、削除開始では通常、管理用の読み取り1回と書き込み1回です。競合時は最大5回かつ4秒以内で比較更新を試みます。開いたタブが回線に再接続するだけでは管理APIは呼びません。

1ブラウザータブが1接続です。PC20タブとスマホ20タブなら40接続です。Sparkの100同時接続枠には他のRTDB利用も含まれます。回線切断の直後はFirebaseが切断を確定するまで時間差があります。

```powershell
npx --yes firebase-tools@15.39.0 emulators:exec --config firebase.emulator.json --project demo-covo-presence-access --only auth,firestore,database "tsx --test tests/browser/presenceAccess.test.ts"
npx --yes firebase-tools@15.39.0 emulators:exec --config firebase.emulator.json --project demo-covo-presence --only database "tsx --test tests/browser/livePresence.test.ts"
```
