# Covo 通知 Worker · Phase 0

プレーンテキストを扱っていた通知経路を停止した。`POST /notify` と `POST /subscribe` は `503` を返す。`POST /unsubscribe` では署名・プロジェクト・有効期限・メール確認を検証した Firebase ID トークンで本人の通知購読を解除する。`GET /health` は稼働確認用。

ローカルではルートの `npm test` で通知停止を検証できる。運用環境の `FIREBASE_PROJECT_ID`、`ALLOWED_ORIGINS`、`COVO_PUSH_KV` は既存の解除処理で使用する。配信を再開する条件は [Phase 0 実装設計](../../../docs/security/security-phase-0.md#firebase-と-worker-の認可) に記載している。
