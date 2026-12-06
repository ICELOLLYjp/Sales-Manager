# POSの既存入口と共通writerの組込み結果

2026年12月7日。Sales Manager #127 `ff42a81b5906b9447566b891e743b3de1f069f96` 基準。

既存のPOS画面、売上履歴の取消、Stripe入金済みの反映、オフラインキューが呼ぶ `transactionService.js` の公開関数にwriter選択を組み込んだ。切替を有効にするには配備物で `posWriterMode` を `shared` とする。現行の `legacy` では既存関数を呼ぶ。shared選択時は障害が起きても直接Firestoreへ切り替えない。

sharedモードではFirebase ID tokenを同一originの固定 `/api/pos/writer/prepare`、`/commit`、`/lookup` へ送る。prepareと一回の送信を対象ユーザー別のWeb Lockで直列化し、結果不明時には元操作IDだけ照会する。確定receiptと元売上IDの一致を見てからPOS画面へ返す。新規の公開Functions exportはなく、サーバーは既存隔離HTTPへ任意の明示配線を追加した。Firebase tokenの署名、失効、verified email、操作ごとのサーバー認可を要求し、共有writerは既存 `executeOperation` を呼ぶ。正式なサーバー接続・切替は未実施。

| 配備に必要な依存関係 | 本番切替前の確認 |
| --- | --- |
| ブラウザ | `transactionService.js`、`posWriterRuntime.mjs`、既存sales clientとpending storageの依存を同一revisionで配信。CDN・古いタブ・オフライン端末で旧JSが残る前提でサーバー遮断を確認。 |
| サーバー | `pos-writer-api.mjs`、隔離HTTP、共通writerと名前付きの要求/receipt契約を用意。既存の正式SALE IDとセッションへ結び付け、SKU、価格、割引、支払済み証拠、売上集計、イベント引当をサーバーが再計算・照合する。候補の `isolated_pending` やクライアントのStripe入金フラグを正式な売上証拠に使わない。正式認証、復元anchor、認可とcommitの競合制御、paid未反映時の照会を実機で確認。 |
| 旧writerと既存業務 | 実機のRules・Admin SDK・旧書込主体・オフライン再送を棚卸し。売上・取消の二重writerを閉じ、手動棚卸、イベント開始・終了、在庫補正、履歴、Stripeの入金済み未反映、未特定商品の後日配賦が保全されると確認後に切替。クライアント側選択だけで旧writerを停止した扱いにしない。 |

切戻しは受付停止、元操作IDで進行中・確定不明を照合、在庫・売上・イベント集計・receiptを読戻す順。未確定が残る間は再開しない。切替前後のJSやサーバーrevisionだけを戻して旧writerを再開しない。旧経路に戻す場合は独立した切替手順と承認が必要。

新規限定Node試験3件合格。既存POSが使う結果形式、認証付きprepare/commit、同IDのlookup、別売上のreceipt拒否、認可拒否、通信不能をメモリダブルで確認。既存試験の反復や実Firestore・POSの受入は行っていない。今回の追加費用0円。将来は既存ストア再利用時の従量費と既存サービス内の実施可否を確認する。
