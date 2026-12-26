# 旧Covoと新Covoの機能差分

旧Covoの公開ソース（`bc7a7cd`）と、新Covoの画面とコードを比較しました。旧Covoの公開サービスへのログインや外部サービスとの実通話は、この比較には含みません。

| 機能 | 旧Covo | 新Covo |
|---|---|---|
| 接続状態と自動退席 | RTDBで接続を検知。背景・操作・再接続から表示を変更 | 接続単位の実装を追加。検証環境で利用可能。本番有効化は承認・停止連動の確認後 |
| 音声・映像・画面共有 | DM通話とボイスチャンネルに通話処理がある | 一部の画面と操作状態のみ。端末間の音声・映像通信は未移植 |
| Windowsネイティブ版 | Tauriのインストーラー、ネイティブ通知、自動更新、再インストール、ショートカット | Web／PWAとWeb Push・PWA更新。ネイティブ版の配布と管理機能は未移植 |
| チャット履歴エクスポートと閲覧 | 復号履歴の書き出し、暗号化ファイル形式、閲覧画面 | E2EE鍵の復旧や端末間の履歴同期はある。ファイルとしての一括書き出しと閲覧は未移植 |
| 地理学習ツール | アプリ内に地理学習の独立した画面がある | 未移植 |
| 開発者用の画面検査 | 長押しで要素の情報を取得、レイアウトの診断、画面内コンソール | 運営向けの診断情報とテストUIはある。要素インスペクターと画面内コンソールは未移植 |
| 固定メッセージの表示 | ピン留めした投稿をチャット上部で展開・折りたたみできる | ピン留め自体は実装済み。旧版のチャット上部に置く専用表示は未移植 |

旧版の参考箇所は [接続状態と通話の処理](https://github.com/qwertyuiop1229/Covo/blob/bc7a7cd/public/js/main.js)、[Windows版](https://github.com/qwertyuiop1229/Covo/tree/bc7a7cd/src-tauri)、[履歴アーカイブ](https://github.com/qwertyuiop1229/Covo/blob/bc7a7cd/public/js/local_archive_ui.js)、[地理学習](https://github.com/qwertyuiop1229/Covo/blob/bc7a7cd/public/js/geo_study.js)、[ブラウザー内診断](https://github.com/qwertyuiop1229/Covo/blob/bc7a7cd/public/js/debug_ui.js)です。
