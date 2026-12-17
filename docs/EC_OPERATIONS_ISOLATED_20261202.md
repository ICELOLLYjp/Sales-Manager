# EC公開必須経路の隔離接続 — 2026-12-02

## 起点・範囲

指定Draft PRの最新HEADを読取り、同じHEADの作業コピーに追加した。

| PR | 開始HEAD |
|---|---|
| Sales-Manager #127 | `9ab02173ab5ac373e55151b068b82c385307111c` |
| T-shirts-Stock #42 | `222a63fc0119567d740b0d7e67c47c6fcd7811bc` |
| Accessories #22 | `8f82f80ca5b2dfb11b4efa88536c762c713035e2` |

既存在庫正本 `tshirtStock/master` と `accessoryStock/shared`、既存共通writerの `normalize / target / updatedField / revision / reservationFloor / assertReservationAuthority`、`inventoryWriteReceipts`、予約producerのcommitment IDを再利用する。別の物理在庫台帳・有料サービス・月額固定費を追加しない。新しい操作adapterは `isolated/method-b/operations.mjs`。既存manual/producer/Woo実装と同一正本revisionで競合する。

正式authorityと独立restore anchorは未確定のまま。fixtureのreconciliation IDは正式契約ではない。固定loopbackのAuth/Firestore Emulatorと `demo-icelolly-method-b` 以外を拒否し、ADC設定も拒否する。実在庫、実注文、配備、Rulesファイル変更、mergeは行っていない。

## 接続した最小範囲

| 経路 | 隔離入口と同一transaction内の効果 |
|---|---|
| 確定SKU POS | `pos-adapter.commitQuickSale` → `executeOperation`。serverが事前配置した `salesTransactions` の全明細と一致必須。同SKU合算、両正本のCAS、confirmedイベント予約の消費、物理数減算、売上status/lock/session stamp/movement/receiptを原子的に保存。金額・通貨・その他既存フィールドを保持 |
| POS取消 | `voidSaleTransaction`。元sale receipt・session・全明細・reconciliation IDと結合。元売上の数量だけを物理在庫とイベント予約へ戻す。取消lockとvoid状態で二重取消を拒否。open sessionのみ |
| 手動在庫・棚卸 | T-shirts/Accessoriesの `isolated/operations-adapter.mjs`。既存SKUの明示数量と期待数量/revisionのみ。予約下限割れ、同SKU重複棚卸、null/欠落SKUを拒否。複数明細は全体成功または全体失敗 |
| 制作タスク完了 | `completeProductionTask`。既存 `production_tasks` をserver読取。`products/tshirt.productionMethods` と `sheet_settings` を同一transactionで読む。自社制作は無地と必要なmain/subシートを消費。stock目的のみ完成品を増やし、order目的は増やさない。タスク除去も原子的。silkscreenはシートを消費しない |
| 選択無地入荷 | `receiveSelectedBodyOrders`。既存 `blank_orders` の明示発注残と一致する選択項目だけ `blank_stock` へ加算し、発注残を0にする。再送はreceipt replay。発注残不一致・重複選択・未知材料は全体拒否 |
| 結果不明 | 共通 `operation-client.mjs`。送信前永続化、再読込後の同一ID照会、明示再試行。同ID異内容拒否。UNKNOWN・競合・不一致resultでもpendingを消さない。resultのintent SHA-256も照合 |

T-shirts/Accessoriesのアダプターは新しい共通clientを注入する隔離compositionで、実HTMLからimportしていない。POSも既存 `transactionService.js` を置換していない。既存画面から実在庫への接続完了や全業務効果の移植完了を意味しない。旧UI/SW/offline queueは従来の保護により予約管理文書への保存を拒否する。

## 検証

最終 **191 PASS / 0 FAIL / 0 SKIP**（合格した実行だけを合算）。

- 既存保護回帰: **60 PASS**。Sales 17、T-shirts A1 17 + manual client 11、Accessories 15。元の保護コード・テストは無変更。
- 新規Auth/Firestore Emulator統合: **34 PASS**。全明細、同SKU合算、不足時の売上を含む全体巻戻し、並行POS、EC producer/POS競合、既存manual writer/POS競合、取消と二重取消、制作/材料/タスク、入荷/発注残、native production method、旧SDK writer拒否、UNKNOWN保持、commit応答消失、再起動replay、認可、異なるproject/host拒否、アダプターからの実呼出し。
- 既存Emulator回帰: **97 PASS**。manual API、reservation producer、event release、Woo全明細。合成Woo proofによる全明細引当・同SKU・最終明細不足・並行処理・未知結果保持を再実行。

証拠: `docs/evidence/ec-operations-20261202.tap`、`ec-operations-regression-20261202.tap`、`inventory-guard-followup-20261202.tap`、`ec-operations-20261202.json`。最終ソースhashをmanifestに記録。

初期新規試験で予約floorへ渡すnormalize用入力不足が判明し、修正後に最終34件を実行した。広めの初回回帰では旧 `woo-bridge.test.mjs` 20件が `woo-envelope.json` 不在でsetup失敗。この20件は合格に含めない。実PHP/HPOS bridge、PHP全明細reader、MySQL、実ブラウザは今回未検証。旧回帰の過去PASSや初期実行を重複加算しない。

## 再現

3repoを同じ親ディレクトリに配置（新規試験は他2repoの隔離adapterをimport）。Sales内の既存lockで `npm ci --prefix isolated/method-b --ignore-scripts` と `npm ci --prefix tests/emulator --ignore-scripts`。既存 `isolated/method-b/firebase.json` を用いてdemo projectのFirestore `127.0.0.1:8087`、Auth `127.0.0.1:9098` を起動する。CLI設定は作業コピー内の空 `XDG_CONFIG_HOME`、Java21と既存Firestore emulator JARを使用した。

```powershell
$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8087'
$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9098'
node --test --test-concurrency=1 --test-reporter=tap --test-timeout=60000 isolated/method-b/api.test.mjs isolated/method-b/reservations.test.mjs isolated/method-b/event-release.test.mjs isolated/method-b/woo-order.test.mjs
node --test --test-reporter=tap --test-timeout=60000 isolated/method-b/operations.test.mjs
```

同一demo DBをclearするため各suiteを並列起動しない。Rulesの検証は既存隔離RulesをEmulatorにロードしたもので、本番Rulesの変更・認可検証ではない。

## 公開前に残ること

1. 実POSの確定済み価格/割引、variant→SKU、既存lock・movement形式、session集計/後日配賦等を維持するtrusted staging adapter。今回の `isolated_pending` はfixture専用で、既存POSの全業務状態との互換を主張しない。
2. 実UIの呼出切替、手動追加制作・シート入荷・材料調整、closed session取消、未特定/Quick売上・終了/後日配賦等の必要経路。未確定SKUを推測しない。物理棚卸とイベント最終計数/hold解放は別経路で、後者の既存producerは回帰検証のみ。
3. 稼働旧writer/SW/queue/Adminの全閉鎖と同時切替、実IAM・本番認証・Rules、mainとの差分統合。今回だけの配備は禁止。
4. 正式authority・独立restore anchorの確定とfresh write/lookup/replayへの世代検証。reconciliation ID変更は検出するがDB全体巻戻しは検出できず、独立anchor検証済みとはしない。

既存アプリ全面完成は対象外。次も公開に採用する経路の実adapter接続を優先し、正式値が未確定の間は実在庫接続を行わない。
