# Covo 2.0 · Phase 1 端末鍵

設定 → セキュリティセンター → この端末の鍵から、メールアドレスを確認済みのアカウントで最初の端末を登録できます。Firebase のパスワードと別の端末用パスフレーズを使用します。登録後は公開鍵の指紋と端末 ID を表示し、パスフレーズで保存した鍵を開けるか確認できます。

## 実装と保存形式

| 用途 | v1 の形式 |
| --- | --- |
| アカウントルート鍵 | Web Crypto で生成したランダムな256ビット AES 鍵。アカウント署名鍵の保護に使用 |
| アカウント署名と端末署名 | 独立した ECDSA P-256 / SHA-256 鍵。アカウント署名で UID・端末 ID・3つの公開鍵を結び付け、端末署名で端末署名鍵を保持していることを検証 |
| 端末鍵合意 | 署名鍵と独立した ECDH P-256 鍵。実際の DM セッションの確立は Phase 2 |
| 保管用鍵 | `@noble/hashes 2.5.0` の Argon2id v1.3。64 MiB、3回、並列度1、出力256ビット、端末ごとに128ビットの乱数 salt。パスフレーズは NFC に正規化 |
| IndexedDB | UID 別の v1 レコード。アカウントルート鍵と端末の秘密鍵を保管用鍵でラップし、アカウント署名鍵はルート鍵でラップ。AES-GCM の96ビット nonce を鍵ごとに生成。認証対象データは UID・端末 ID・鍵の用途・公開鍵情報を含む |
| Firestore | `cryptoIdentities/{uid}` と `cryptoIdentities/{uid}/devices/{deviceId}`。v1、UID、端末 ID、SPKI 公開鍵、ECDSA 署名、サーバー時刻のみ。公開鍵と署名はパディングなしの base64url |

秘密鍵は生成直後のラップ処理でだけ抽出可能です。使用時は Web Crypto の非抽出鍵として読み込みます。IndexedDB には認証付き暗号でラップしたデータを保存し、Firestore・ログ・localStorage へ秘密鍵、パスフレーズ、salt、保管用の暗号文を送るコードは設けていません。端末用パスフレーズと Firebase パスワードの変更は独立しています。

## 初回登録と失敗時の動作

1. Firestore から本人の登録状態を読み、既存鍵の有無を確かめます。オフラインで確認できない場合は初回生成を保留します。
2. 鍵を生成し、IndexedDB の追加専用トランザクションを完了した後に公開鍵を発行します。同じブラウザーで別タブから同時に操作しても、保存した鍵を上書きしません。
3. 保存した鍵が開けることを確認し、アカウントと最初の端末の公開情報を同じ Firestore トランザクションで登録します。再試行ではサーバーから登録結果を読み直し、同じ鍵を使用します。
4. 別の端末に切り替えた場合やブラウザーのデータを消去した場合は、既存登録を検出して新規生成を止めます。保存した情報に不一致がある場合も鍵を変更しません。

Firestore Rules で確認済み本人の単一文書取得と初回の原子的作成を許可します。一覧、他者の読み書き、再登録、上書き、削除、2台目の登録は拒否します。Rules は形式と認可を検証し、公開鍵の証明書署名はクライアント側で検証します。Firebase の認証情報だけで最初の鍵を登録できるため、初回登録時にアカウントがすでに侵害されている場合の本人性は保証できません。相手の鍵確認と独立した鍵の検証は後続フェーズの対象です。

## PWA ライブラリの検証

- Web Crypto の ECDSA・ECDH・AES-GCM と `@noble/hashes 2.5.0` を Phase 1 の実装に使用しました。ブラウザーで鍵のラップ・非抽出鍵としての読み込み・鍵合意・IndexedDB の再読み込みを試験します。
- `ts-mls 2.0.0` は試験用の依存関係です。RFC 9420 の X25519 / AES-128-GCM / Ed25519 スイートを使い、2人のグループへの参加、暗号化・復号、改変した暗号文の拒否を試験します。試験用の資格情報を使用しており、実サービスの MLS 参加認可と外部セキュリティレビューは未実施です。
- Signal 公式の Node 向けパッケージと Olm の WASM 候補は Phase 2 の選定対象です。この版では DM の暗号プロトコルを使用していません。

## 検証コマンド

```bash
npx --yes bun install --frozen-lockfile
npm run lint
npm test
npm run build
npm run test:rules
npx playwright install chromium firefox webkit
npm run test:browser
```

`test:rules` は Java 21 以降とローカル Firebase Emulator を使用します。`test:browser` は検証用ページで Web Crypto と IndexedDB、端末鍵の設定 UI、MLS の動作を確認します。単一のエンジンを確認する場合は `COVO_TEST_BROWSER=chromium`、`firefox`、`webkit` のいずれかを指定します。

Chromium、Firefox、Linux 上の WebKit でブラウザーテストが通過しました。Auth と Firestore の Emulator に接続した Covo の設定画面でも、ログイン・端末登録・再読み込み後の復号確認を実行しました。

ブラウザーや OS による IndexedDB の消去と、実行中のアプリに対する XSS は別の脅威です。Phase 1 に復旧・失効・鍵のローテーション・アカウント削除時の鍵登録の消去は含まれません。実機 iOS のホーム画面からの起動や、実サービスのデプロイは検証対象外です。

## 参考資料

- [W3C Web Crypto API](https://www.w3.org/TR/WebCryptoAPI/) · [RFC 9106 Argon2](https://www.rfc-editor.org/rfc/rfc9106.html)
- [noble-hashes](https://github.com/paulmillr/noble-hashes) · [RFC 9420 MLS](https://www.rfc-editor.org/rfc/rfc9420.html) · [ts-mls](https://github.com/LukaJCB/ts-mls)
- [Cloud Firestore の原子的処理と `getAfter()`](https://firebase.google.com/docs/firestore/manage-data/transactions#security_rules_limits)
