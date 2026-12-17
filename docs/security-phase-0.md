# Covo 2.0 セキュリティ設計 · Phase 0

端末鍵の現行実装は [Phase 1](security-phase-1.md) を参照。

Covo は React / TypeScript / Vite の PWA。Firebase Auth がログイン、Firestore がチャット履歴と権限、Cloudflare Worker が通知購読解除を担当する。旧版で使用していた RTDB は移行までクライアントアクセスを停止する。通話の画面はデモで、通話エンジンは未選定。

## この版の動作

- Firebase 接続時は DM・チャンネルへの新規本文と編集を停止。通常の入力欄とプロフィールからのクイック送信を閉じ、クライアントの送信サービスを削除した。Firestore も作成・本文編集・DM プレビュー書き換えを拒否する。
- Firestore の既存履歴は従来の参加者権限で閲覧できる。許可された削除・ピン留めは利用できる。既存データは平文のまま。RTDB のデータは削除せず、旧経路の読み書きを停止した。
- 招待参加時はサーバーメンバー、本人専用の参加参照、メンバー数、招待使用回数を同一バッチで検証する。新しい招待コードは Web Crypto の128ビット乱数から生成する。既存の短いコードは移行時に棚卸し・失効する。既存の招待で参加した利用者の所属情報も公開前に確認する。
- Worker はクライアントからの通知送信と新規購読を拒否。旧購読の解除には検証済み Firebase ID トークンを要求する。Service Worker が表示する通知は、固定テキストと同一オリジンの起動先に限定した。
- セキュリティセンターに E2EE・端末登録・復旧の実装状況を表示する。デモは合成データを端末内で操作する。ライブの Firebase と Worker への反映は行っていない。

## 暗号ライブラリの選定

| 用途 | Phase 1 以降の検証対象 | 採用の条件 |
| --- | --- | --- |
| 1対1 | Signal 系の仕様を優先。公式 `libsignal-client` は Node のネイティブアドオンを要する。PWA の試作候補は Double Ratchet 系の Olm を実装する `vodozemac 0.12.0` の `wasm_js` ビルド | Olm と Signal のワイヤー互換性はない。Olm を採る場合は方式の承認を得る。最新版と既存監査の差分、1回限りの公開鍵管理、相互運用、実ブラウザーでの保存・復元をレビューする |
| グループ | MLS RFC 9420。ブラウザーの相互運用検証候補は `ts-mls 2.0.0`。`mls-rs` と OpenMLS も比較対象 | `ts-mls` は正式な外部監査を受けていない。認証サービス、端末の資格情報検証、RFC テストベクトル、複数実装との相互運用、対象ブラウザー、独立レビューを確認する |
| バックアップ | `@noble/hashes 2.5.0` の Argon2id と Web Crypto の AES-GCM。回復コードは128ビット以上のランダム値、復旧用パスフレーズとは別のラップ方式 | OWASP の基準を下限に実機で時間・メモリを測り、設定範囲と形式を固定する。バックアップごとに salt と nonce を生成する。テストベクトルと復旧失敗を検証する |
| 通話 | WebRTC Encoded Transform と IETF SFrame RFC 9605 の既存実装を調査 | Agora を含む中継の互換性、Safari を含む対象ブラウザー、参加者変更時の鍵更新、中継サーバーで復号できないことを実機で確認する |

各候補は依存関係に追加していない。プロトコルを自作せず、固定バージョンの適合実装を暗号モジュールの内部で使用する。運用中の方式変更は、新バージョンでの新規書き込みと旧バージョンの読み取りを分け、明示的な移行で実施する。

## 鍵と端末のデータ形式案

| 保存先 | v1 で保持する情報 | 認可・検証 |
| --- | --- | --- |
| 端末 IndexedDB | Firebase UID、ランダムな deviceId、schemaVersion、鍵世代、暗号化された端末状態、配信待ち暗号文、検証済みの相手鍵フィンガープリント | Firebase ログインと別の端末登録・解除。端末鍵とプロトコル状態はデバイスのロック解除後だけ参照する。ブラウザーが対応する場合は非抽出 Web Crypto 鍵も使用する。秘密情報を localStorage に保存しない |
| `cryptoIdentities/{uid}` | アカウント署名公開鍵、鍵世代、前世代への署名、登録状態 | 制御 API だけが更新。クライアントが公開鍵の固定、署名、世代の単調増加を検証。初回は安全性番号・QR を使う。未確認の鍵や想定外の変更は送信停止 |
| `cryptoIdentities/{uid}/devices/{deviceId}` | 端末の署名・鍵合意公開情報、アカウント署名による証明、失効状態、有効期限 | 新規端末は既存の承認済み端末か復旧済みのアカウント鍵で承認する。削除と再登録は新しい deviceId。サーバーには端末の秘密鍵を保管しない |
| `cryptoIdentities/{uid}/devices/{deviceId}/prekeys/{keyId}` | プロトコルとバージョン、署名済み公開鍵、消費状態、有効期限 | 制御 API が署名と承認済み端末を検証し、一度だけ予約・消費。同時取得はトランザクションで直列化 |
| `cryptoBackups/{uid}/versions/{generation}` | 暗号文、形式と世代、Argon2id の塩とパラメーター、nonce、回復方式ごとのラップ情報 | 本人のみ読み取り。作成・差し替えは現行の登録端末または復旧署名と再認証が必要。本文履歴を含める設定は初期状態で無効 |
| `secureRooms/{roomId}` と配信サブコレクション | mode、formatVersion、会員権限の世代、MLS epoch／DM の対象端末、messageId・送信端末・日時・暗号文 | メンバーと有効な端末を API で検証。ID と順序を原子的に確定。既知の型・サイズ・スキーマ版を許可。本文、通知プレビュー、秘密鍵フィールドは禁止 |
| `secureRooms/{roomId}/attachments/{fileId}` と Storage | 認可された暗号化オブジェクトの ID、バイト数、公開が必要な最小限の状態 | チャンネルの会員権限とサイズを検証。名前・MIME・サムネイルなどは暗号化されたメッセージ内で共有。ファイル鍵はファイルごとに独立 |

アカウントルート鍵は乱数で生成し、アカウント秘密情報の保護だけに使う。アカウント署名鍵、端末署名鍵、端末鍵合意鍵、DM、MLS グループ、添付ファイル、履歴バックアップ、通話の鍵は用途ごとに分離する。端末状態の更新と送信待ち暗号文の保存は IndexedDB の同じトランザクションで行う。複数タブで更新を直列化し、再送時は同じ暗号文・messageId を使う。

サーバー認可と相手の鍵確認は別々に行う。Firebase 管理権限で公開鍵を書き換えられても、確認済み端末では署名と固定済みフィンガープリントで変更を検知する。新規端末や初回の接触では、Firebase だけを鍵の信頼元にしない。鍵ディレクトリのロールバックや利用者ごとの異なる鍵を検知できるよう、独立した鍵透明性の仕組みを公開前に検証する。

## Firebase と Worker の認可

- Phase 0 では新しい暗号データのパスを未開放とし、既存ルールのデフォルト拒否を適用する。新しいデータの追加ごとに認可、許容キー、型、バイト数、時刻、端末状態を Emulator テストに含める。暗号文の形状を確認できても、サーバーは暗号文が正しく復号できるかを判定できない。受信端末で認証に失敗した場合は表示を止める。
- チャットのメンバー権限は Firestore の信頼できる管理 API を正とする。Worker は Firebase ID トークン、App Check、端末署名、対象ルームの参加権限を検証する。書き込み拒否は UI だけで行わない。Admin SDK でルールが迂回される操作には同等の認可を API 側で実施する。
- 参加・退出・BAN と MLS commit の認可を同じ会員世代に結び付ける。退出時は先に送信を止め、承認された残留端末の commit を順序付きで確定する。次の epoch が検証されるまで投稿を受け付けない。管理者の権限は会員管理に限定し、ルーム鍵を保管する役割は与えない。
- 通知の配信先は認可済みイベントと会員権限からサーバーが決定する。通知には本文、ルーム名、添付ファイル名を含めない。全文検索は端末内で行う。通知送信の再開にはリプレイ対策、強整合のレート制限、URL の制限、購読の所有権検証をテストする。
- 開発・検証・本番の Firebase プロジェクトを分離し、権限を最小化する。App Check は公開直前の有効化でまとめて済ませず、先に検証環境で適用する。CSP は HTTPS の配信ヘッダーとして検証し、`script-src` の `unsafe-eval`・`unsafe-inline` は外す。Firebase Auth に必要な接続先とフレーム元を限定し、Trusted Types の互換性を調べる。監査済みバージョンの依存関係とリリース由来を記録する。

## 復旧・移行

1. 既存端末の承認では期限付きの公開ペアリング情報を QR に載せ、両端末で接続を照合する。アカウント情報は認証された暗号化チャネルで転送し、使用済みのペアリング情報は失効する。
2. 既存端末がなければ回復コードか復旧用パスフレーズで本人が端末上でバックアップを開く。Firebase パスワードのリセットとは独立。復旧直後にバックアップを検証し、紛失端末を失効する。全端末と回復情報を失った場合は、本人が新しい暗号化 ID の作成を明示的に選ぶ。古い履歴は復号できない。
3. 回復コードの再発行はバックアップ世代を原子的に更新し、旧世代を現行の復旧に使えなくする。既に持ち出された古い暗号化バックアップは回収できない。アカウント鍵も漏れた場合は鍵世代と各プロトコル状態を更新する。
4. 復旧用バックアップに使用済みラチェット鍵を含めない。履歴同期を本人が有効にした場合にだけ、独立した鍵で履歴を暗号化する。このバックアップの前方秘匿性が通常の通信と異なることを設定に表示する。
5. 旧 Firestore・RTDB は別の履歴として棚卸しする。既存メンバーと招待の正当性、件数と重複、削除状態を確認する。旧データには E2EE の表示を付けず、端末で許可されたデータだけを再暗号化できる移行を検証する。削除や公開設定変更は移行結果の照合後に行い、過去のキャッシュ・バックアップの保持期間も明示する。

## Phase 1 のファイル構成案

| 変更先 | 担当範囲 |
| --- | --- |
| `src/crypto/identity/` | アカウント公開情報の形式、登録済みのアカウントを確認する初期化フロー、アカウント署名。秘密鍵欠損は復旧画面に渡す |
| `src/crypto/devices/` | 端末別の鍵生成、端末証明書の検証、有効・未承認・失効の状態管理 |
| `src/crypto/storage/` | UID と端末ごとの IndexedDB、スキーマ移行、非抽出のローカル保護鍵、ロック時の利用停止、状態と送信待ちデータの原子的更新 |
| `src/crypto/direct/`・`src/crypto/groups/` | 選定済みプロトコルの API を呼び出すアダプター。UI や Firebase を直接呼び出さない |
| `src/crypto/recovery/` | 端末承認、回復コードとパスフレーズによる鍵のラップ、バックアップ世代の検証。Phase 3 で画面につなぐ |
| `src/security/authorization/`・`src/services/` | 認可済みの公開情報と暗号文だけを Firebase と同期。プロトコル状態が利用不可の場合は送信停止を返す |
| `src/hooks/useCovoSession.ts`・`src/components/UserSettingsModal.tsx` | 端末側の鍵状態とエラーを UI に反映。メッセージ送信は暗号化された配信経路が検証できた段階でつなぐ |
| `firestore.rules`・`tests/firebase-rules.emulator.ts` | データ種別の認可を追加した変更と同じ差分で、本人・参加者・失効済み端末の許可と拒否をテストする |

## 実装順と検証

| 段階 | 完了を判断するテスト |
| --- | --- |
| Phase 1 · 暗号化基盤 | 選定ライブラリを Chrome・Firefox・Safari と iOS PWA で検証。秘密鍵がネットワーク・ログ・localStorage に出ないこと、鍵なし・改ざん・未知のスキーマ版で送信が止まること |
| Phase 2 · DM | オフラインでの初回配信、プリキーの消費、順不同到着、重複・再送、鍵変更時の停止。Firebase と Worker の記録に本文がないこと |
| Phase 3 · 復旧と複数端末 | 端末承認、ブラウザーストレージ消去、正しい回復情報、誤入力、破損、世代の巻き戻り、中断後の再開、端末と回復コードの失効 |
| Phase 4 · MLS | 参加・退出・BAN と並行 commit、オフライン復帰。退出または失効後の端末が次の epoch を復号できないこと |
| Phase 5 · ファイル | ファイル送信が未実装のため見送り |
| Phase 6 · 通話 | 通話の実装を見送るため対象外。Phase 4 の次は Phase 7 |
| Phase 7 · 公開前 | Rules、Worker、App Check、MFA、CSP とブラウザー実機、アカウント削除とバックアップ保持、事故対応と外部セキュリティレビュー |

Phase 0 の自動検証は `npm test`、`npm run lint`、`npm run build`、`npm run test:rules` で再現できる。エミュレーターは `demo-covo-rules` を使用する。リリース前に Firebase 管理権限、アプリ配信元、端末侵害の範囲を確認する。E2EE であっても、参加者による保存・撮影や、侵害された端末上の内容までは保護できない。

## 参照資料

- [Signal 公式 libsignal](https://github.com/signalapp/libsignal) · [Double Ratchet 仕様](https://signal.org/docs/specifications/doubleratchet/)
- [vodozemac と公開監査の案内](https://github.com/matrix-org/vodozemac) · [Matrix の端末間鍵確認](https://spec.matrix.org/latest/client-server-api/#device-verification)
- [MLS RFC 9420](https://www.rfc-editor.org/rfc/rfc9420) · [ts-mls](https://github.com/LukaJCB/ts-mls) · [OpenMLS](https://github.com/openmls/openmls) · [mls-rs](https://github.com/awslabs/mls-rs)
- [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [noble-hashes](https://github.com/paulmillr/noble-hashes)
- [Firebase Rules Emulator](https://firebase.google.com/docs/rules/emulator-setup) · [Firebase App Check](https://firebase.google.com/docs/app-check)
- [WebRTC Encoded Transform](https://www.w3.org/TR/webrtc-encoded-transform/) · [SFrame RFC 9605](https://www.rfc-editor.org/rfc/rfc9605)
