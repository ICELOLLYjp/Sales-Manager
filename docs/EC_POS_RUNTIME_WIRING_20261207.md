## 2026-12-11 中断後の接続差分（現在状態）

`pos-commercial-reader` は既存 `products` の通貨別価格、Tシャツ `productVariants` の正確な4キー、アクセサリー在庫のdesign/種別と既存SKUを同transactionで読む。商品名からの推測・価格0への補完をしない。支払証拠はsource/session/通貨/総額/商業内容hash/evidence IDを照合する。割引と権限の正式readerは必須注入で、未設定を通さない。

`createPosCommercialApi` は既存prepare→endpoint→executeOperation→receipt読戻しへ同readerを接続。endpointは認証済みprincipalを内部optionsで渡す。commit時に再読取し、価格/権限/支払変更を全書込前に拒否。商業hashを既存receipt.businessProofへ保存し、取消は現在価格へ再計算せず元の商業/支払証拠と照合する。旧writer無効・共通writer唯一・restore正常の読戻しがなければ拒否。新しいDB/collection/直接writerは作らない。

**未完**：支払/割引/操作権限の正式adapterと保存元、正式売上stageと既存salesSummary互換、Quick/未特定SKU、負在庫販売・終了後取消の既存業務差分。`executeOperation` のdemo project・emulator・fixture actor・isolated_pending制約は残す。これを本番接続済みとは扱わず、単に制約を削除して配備しない。実Rules/旧Admin writer/オフライン再送の遮断も未実施。現行ブラウザ許可リストとFirestore RulesのsignedIn判定の差は正式サーバー認可で解決が必要で、Rulesは今回変更しない。

[新規5＋影響既存4の証拠](evidence/resume-connection-20261211.json)。既存32全件の反復ではなく、endpoint/読戻しの変更影響4件のみ再確認。実サービス・実在庫0。以下は過去時点の記録。

# POSの既存入口と共通writerの組込み結果

## 2026-12-11 保存済み売上からのprepare読取（未配備）

createPosPreparationReaderを既存createPosWriterFirestoreApiのpreparationオプションへ接続。salesTransactions、salesSessions、tshirtStock/master・accessoryStock/shared、inventoryReservationAuthoritiesを同じread-only transactionで読む。既存inventoryのSKU/数量/revision/authority検査を再利用し、ブラウザnativeの価格・SKU・支払申告は採用しない。session権限と正式商業証拠のreaderが一致しなければ拒否する。正式価格/SKU/支払証拠reader、server側売上stage、commit時の同一証拠照合は未接続で、実データ受入とはしない。既存writerのisolated_pendingとopen限定取消を正式業務へ読み替えない。

新規3＋影響既存composition4の7 PASS（DB/Auth/商業証拠double）。既存12/9読戻し5件と在庫191件は再実行なし。legacy設定・実在庫・実権限は変更なし。[証拠](evidence/pos-prepare-20261211.json)。M1は承認済みで再承認待ちに戻さない。正式接続の不足と切戻しはWebsite #34の[Stagingパケット](https://github.com/ICELOLLYjp/Website/blob/codex/ec-emulator-isolated-ci-20261017/docs/EC_GATEWAY_STAGING_PACKET_20261211.md)を参照。

## 2026-12-11 receipt読戻しの具体的composition（未配備）

createPosWriterFirestoreApiで既存API/認可endpointと12/9のcreatePosReceiptSaleReaderを直接接続。既存HTTPのposApiへ明示注入する構成で、新しいサーバー・DB・writerを作らない。commit/読戻し後にもFirebase token失効と操作権限を再確認し、別売上/別操作・ACK消失・権限喪失ではpendingを保持。同ID lookupでのみ回復する。認可喪失後に既にcommitされた効果を取消した扱いにはしない。

新規限定4件合格（同じ4件の入力clone補強後再確認は重複加算なし）。実runtime→API→認可endpoint→receipt/sale/lock/session readerを接続し、Firestore/Auth/共通writerはdouble。12/9の既存5件・在庫191件は再実行0。[証拠](evidence/launch-connection-20261211.json)。正式prepare/価格・SKU・支払証拠・restore/旧writer遮断は残る。legacy設定・一般Checkout停止を維持し、実Firestore/POS受入・配備は未実施。

負在庫警告で販売継続する現POSと、予約下限/不足拒否の共通writerとの差、open限定取消と終了後取消の差は未解決。EC確保を侵食せず照合待ち業務を保全する範囲を管理窓口で判断し、旧機能を無断削除しない。全体責任境界と公開残工程はWebsiteの[標準Gateway接続記録](https://github.com/ICELOLLYjp/Website/blob/codex/ec-emulator-isolated-ci-20261017/docs/EC_STANDARD_GATEWAY_CONNECTION_20261207.md)の12/11節を参照。固定費原則0円・暫定EC/将来Shopify、専用基盤保留を維持。

---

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
