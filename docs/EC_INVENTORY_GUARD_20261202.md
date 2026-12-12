# EC共存在庫の旧writer保護 — 2026-12-02

## 範囲と結論

EC公開に必要な最小範囲を進める。既存アプリ全体の完成・機能改善は公開前提としない。正式ledger / authority / 購入gate / 独立restore anchor / 配備commitは利用者から未確定と回答済み。推測・自動初期化・実在庫接続はしない。本変更は隔離されたDraftの保護追加で、全writer移行や公開可能の判定ではない。

既存の `isolated/method-b/inventory.mjs` と `reservations.mjs`、Woo全明細経路は再利用対象として保持し、別の台帳・在庫正本・有料資源は作成していない。正式値を待たず進められる旧writer迂回、UNKNOWN保持、欠落文書の拒否を実装した。実環境変更・Rules変更・配備・決済・mergeは0件。

## 最新参照とmainとの差

| repo | 開始Draft HEAD | main | ahead / behind |
|---|---|---|---|
| Sales-Manager #127 | a7815c3d5d43aca4b162c3ed465b5a95f35279fd | 81c1f087d54fb4803aa5665acce17b86abbe8e53 | 33 / 11 |
| T-shirts-Stock #42 | 64d935d48df433c66a393e9aff02f7d0a0ded9b6 | d39c818fccd57de304812d8188a51a068ab68a36 | 2 / 0 |
| Accessories #22 | cd7107db45c1abe3ed8450cea72402b5a73f84b3 | 366205b677e6997c5e1a6a3852e0ef44fd336d9b | 1 / 0 |

#127のbaseは `codex/stage-a-method-b-isolated-20261012`、#42のbaseは `codex/inventory-concurrency-a-20261012`。main向けPRではない。Website #34の指定文書は `37f29a117c67367866e8f930fb142b170ed1ebf9` で読んだ。Websiteの最新HEAD確認・編集は本作業の対象外。

Sales main側の11コミットには、Fast POS終了後の遷移、持参在庫編集/リセット、SKU不足診断/登録、商品名修復、session切替時の再読込、持参サイズ表示、session日付が含まれる。共通祖先から両側で編集されたファイルは `js/services/inventoryCountService.js` と `sw.js`。前者のmain変更はflow entryのitemメタデータ保持。自動merge/rebase/cherry-pickはしていない。機能同等とは宣言しない。

## 経路照合と変更

既存 `METHOD_B_WRITE_PATHS.md` と `EC_RESERVATION_PRODUCER_20261027.md` を読み、次の境界を確認した。

| 経路 | 現在の入口 / 今回の保護 | 残る接続 |
|---|---|---|
| POS確定・取消 | transactionService → inventory-firestore → guardedTransaction | 既存売上/lock/movement/session全効果と予約消費/戻しを同一サーバーtransactionに接続。新guardは予約管理文書で旧経路を拒否するだけ |
| 通常終了・保留終了・未特定終了 | eventCloseService / closeWithPendingInventoryService / closeWithUnidentifiedService → 同adapter | exact売上を再減算せず、未特定を推測配賦せず、確定済差分だけを共通境界へ接続 |
| 後日SKU・金額売上配賦 | eventLateSkuResolutionService / fastAmountAllocationService → 同adapter | 事前session編集と正本変更を区別し、正式確定の全効果を保持 |
| 実数棚卸 | tshirtPhysicalStockService → saveInventoryEdit | 全明細CAS・予約下限をサーバー側で検証。新guardは予約管理文書の旧保存を拒否 |
| T-shirts手動数 | setFinishedInventoryAbsolute → 既存manual client（設定null） | 結果照会/再試行の409ではpending IDを消さない。初回の明確な競合だけ従来どおり破棄 |
| 制作・材料・入荷 | completeProductionTask / applyFinishedPlusMode / receiveSelectedBodyOrders → saveMasterData → saveInventoryEdit | 完成品と材料/タスク/発注を分割せず同一transactionへ接続。既存methodBRequiredの停止と新guardを維持 |
| T-shirts互換同期 | syncSharedFromMasterはmaster読取とshared更新をtransaction化済み。sharedは派生で正本ではない | 逆輸入禁止。初期化時shared欠落は今回明示拒否へ変更。既存master欠落も拒否 |
| Accessories共有在庫 | mainはsetDoc全体保存。既存Draft #22はflushDesigns → saveInventoryEdit | 同じ共通moduleのguardだけ適用。数量以外の名称/追加/削除を数量APIに偽装しない |
| 外部計数・カタログ | event-count-v2 / products / productVariants / cost履歴 | 正本数量とは別。終了処理への入力であるため必要な版/認可確認は残る |
| 隔離Sales互換writer | isolated/method-b-sales/manual-compat.mjs は旧v1 | 予約下限未接続。共通writerと同等ではなく、公開経路に使用不可 |

3アプリの `inventory-concurrency.mjs` は同一内容。読み取った正本に `inventoryReservationAuthority` または `inventoryReservations` が存在すれば、値がnull/不正でも `reservation-writer-required` で拒否する。saveInventoryEditでは旧receipt再送も成功扱いせず、guardedTransactionではupdate/set前に拒否するため、そのtransaction内の売上等もコミットされない。正本欠落・削除の既存拒否は維持。

このguardはブラウザ認可ではない。旧配備版、直接SDK、Admin writer、authorityだけが存在して正本marker/ledgerが欠落した状態は閉じていない。予約未導入文書の従来操作は維持する。予約管理文書に切り替えると旧POS/制作等は停止するため、この変更だけを配備して通常業務が継続できるとは主張しない。

## 合成試験

Nodeのネットワークを使わない既存transactionモデル/VM試験を実行。**60 PASS / 0 FAIL / 0 SKIP**。Sales 17、T-shirts A1 17 + client 11、Accessories 15。ログは `docs/evidence/inventory-guard-20261202.tap`。

- 同SKU/異SKU競合、棚卸と販売、取消と調整、制作と材料/タスクの原子性、unknown/zero区別、応答消失再送など既存回帰を継続。
- 予約管理marker/ledger（正常/欠落値/null）がある文書で旧編集と旧receipt replayを拒否。
- 両正本でupdate/setを試み、同じtransactionに先に入れた合成売上も保存されない。
- 手動clientの照会409・UNKNOWN後の再試行409で元ID/intentを維持。修正前は新規2試験が失敗し、修正後に成功。
- 実init関数のshared欠落分岐で、端末内合成データのバックアップだけを行い、setDocを呼ばない。

今回Firestore/Auth Emulator、実ブラウザ、実Rules、稼働Admin、独立restore anchor試験は未実施。既存producerやWoo全明細の過去PASSを今回の件数に加えていない。「restore後の応答競合」client試験は独立anchorの検証ではない。実在庫qty0/無地1は成功fixtureに使用していない。

## EC公開までの最小残工程

1. 既存共通server writer/producerに、採用する販売経路の全効果を接続する。同SKU合算、全明細不足/競合で全体拒否、stock/ledger/revision/authority/receiptを同一Firestore DB transactionに保持する。未知SKUの売上を勝手に確定/解放しない。
2. 全writerを列挙し、移行済みwriter以外をサーバー認可/Rulesで拒否する切替案を作る。旧ブラウザ/SW/offline queue/Adminも対象。実Rules変更は別承認。
3. 正式restore anchorの契約を確定してから、fresh writeだけでなくreceipt照会/replayにも世代照合を接続する。現authorityのhash照合だけではDB全体巻戻しを検出できない。未確定値をfixture契約から本番へ流用しない。
4. 共通writerとproducerに対し実Emulatorで複数明細/同SKU合算/不足/競合/旧writer/復元/UNKNOWNの統合試験を追加する。現在の60件だけでは公開条件に足りない。

## Work限定読取パケット

顧客本文や全在庫ダンプは不要。各アプリ/API/Adminの稼働commit・bundle digest・実行主体・DB project/database ID・更新パスを対応づける。正式ledgerパスとschema/completeness/hash、authority pathとreconciliation ID、購入gate path/版/停止値、独立restore anchorの保存先と信頼主体・epoch/generation/keyGeneration/target・バックアップから独立する理由を限定出力する。現段階ではすべて未確定。文書不存在を空ledgerで補わない。

## main追従・切替・切戻しの承認パケット

- main追従: 既存Draftを固定して別の統合検証用コピーでmainと照合。上記2重複ファイルはflow item保持とwriter adapterを両立させ、swは旧クライアント更新戦略と整合させる。main追加のPOS回帰も実行する。merge/rebaseは別承認まで実行しない。
- 切替: 稼働writer/正式文書を確定→購入停止とwriter凍結→既存全予約/実数照合→承認済み移行→同一DBでの全効果/認可/復元試験→承認後に限定配備。未知情報やUNKNOWNが残れば再開しない。
- 切戻し: 最初に購入/新規更新を停止し、receiptと未確定IDを保持。予約有効のまま旧writer/旧Rulesへ戻す、DBだけを巻き戻す、UNKNOWNを解放することは禁止。世代を含む照合・復旧案を承認してから再開する。
- 今回のpushはDraft保存だけ。実在庫、顧客、権限、Rules、DDL、配備、費用、決済、公開、mergeの承認を含まない。追加月額固定費0円。

## 作業コピー保全

`inventory-work-20261202` に3repoを新規cloneし、EC guest失効作業と分離。既存Websiteの変更/未追跡8ファイルとlatest-sourceの変更2ファイルを読み取りのみでhash記録。今回作成したコピー以外を編集していない。merge/rebase/reset/clean/stashなし。エディタ内だけの未保存バッファとこのworkspace外の過去コピーは未検査。
