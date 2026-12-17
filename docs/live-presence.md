# オンライン状態

アプリに入った端末ごとに、Realtime Database の接続記録を1件だけ作ります。画面を表示していて操作から5分以内の端末が1台でもあればオンライン、接続中の端末がすべて非表示または5分間無操作なら退席中、最後の接続が切れたらオフラインになります。取り込み中と手動の退席中は接続中に優先します。「オンライン状態を隠す」を選ぶと接続記録の読み取りが遮断されます。急な回線断の反映時刻はFirebaseの切断検知に従います。

対象はホームのフレンド・DM相手、または表示中のサーバーメンバーです。対象が重なれば、購読を再利用します。アプリ側の定期ポーリング、Firestoreへの接続状態の読み書き、Cloud Functionsは追加していません。手動で設定を選んだときは、旧版互換のためFirestoreの設定も更新します。

## 検証環境での有効化

1. Firebase の検証用プロジェクトに `database.rules.json` を反映します。旧メッセージ、旧ステータスなどのパスは引き続き拒否されます。
2. Firebase Console などの管理権限で `presenceAccess/{uid}` に `true` を登録します。この一覧はクライアントから読み書きできません。既存のアプリ入場が承認されたユーザーを対象とし、本番への適用前に承認・停止・削除との連動を用意します。
3. `VITE_COVO_PRESENCE_DATABASE_URL` に検証用インスタンスのURLを指定してビルドします。空なら現行の手動ステータス表示を使います。

1端末ではなく1ブラウザータブが1接続です。PC20タブとスマホ20タブなら40接続です。Sparkの100同時接続枠には他のRTDB利用も含まれます。回線切断の直後はFirebaseが切断を確定するまで時間差があります。

```powershell
npx --yes firebase-tools@15.39.0 emulators:exec --config firebase.emulator.json --project demo-covo-presence --only database "tsx --test tests/browser/livePresence.test.ts"
```
