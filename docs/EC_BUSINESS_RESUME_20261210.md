# Business再開確認とPOS売上読戻し保全（2026-12-10）

## 1. 関連リポジトリのHEADとローカル差分
確認時の4 PRはすべてopen / Draft / 未merge。Website #34: 5499355ae8e884313092fcba8f8d1ac6a6042473、Sales-Manager #127: 969b2ef7235d887b408f429a8ed2c4e64b3cdcc6、T-shirts-Stock #42: 6ab2df631b27424144b071f6918237ad63f05283、Accessories #22: 37e7331e53aa1a893b244aff450185e8d4c16e94。
mainも12/7記録と一致（Website 6d5971d、Sales 81c1f08、T-shirts d39c818、Accessories 366205b）。本保存はSalesの後続commitになる。

既存引継ぎルートの13 Git作業コピーをstatusで再監査。5コピー29未コミットファイルはすべて保全一覧のraw SHA-256に一致。後続HEADに対して20一致・9旧版差異という12/7の判断を維持し、古いコードは再適用しない。
追加で個人側resume-20261209のWebsite（clean、上記HEAD）とSales（上記HEAD、下記3ファイルdirty）を確認。全PC・過去の全作業コピーを網羅した監査ではない。エディターの未保存バッファは対象外。

## 2. 12月9日のPOS実装と限定試験5件
個人側「EC開発引継ぎを再開」チャットの実行記録とローカル原本を照合して特定した。
- isolated/method-b/operations.mjs: bindPosWriterApiへassertIsolatedと既定readerを追加。既存write/authorize/prepare/issueWriterToken契約は維持。
- isolated/method-b/pos-receipt-sale-reader.mjs: receipt・売上・操作lock・sessionを単一readOnly transactionで照合。operation/intent/result hash、固定writer主体、Timestamp、売上status、session、販売全明細、金額/通貨を検査。不一致は成功を返さず、返却項目を4項目に限定。
- isolated/method-b/pos-receipt-sale-reader.test.mjs: API経由の売上/取消、ACK消失後の同操作照会、操作/lock/session/欠落/後続取消の拒否、receipt偽装拒否、不正主体・pathのDB読取前拒否の5ケース。

実行コマンドのexit 0、5 PASS / 0 FAIL / 0 SKIPをチャットのcommandExecution出力から回収。今回の再実行は0。証拠は evidence/pos-receipt-sale-reader-20261209-recovered.json。
これはメモリDB・認証・writer doubleによる限定証拠で、実Firestore、実Firebase認証、operations.mjsの実SDK接続・実POS受入を証明しない。保存時のhashは今回の原本hashであり、実行時に記録されたhashと偽らない。
12/7共通writer候補の追加5件、同日の不採用router5件、runtime3件、主体変更2件とは別suiteであり合算しない。

既存pos-writer-api.mjsのreadSale依存を実データ形に沿って補完するもので、別routerや新writerではない。既存operationsのreceipt schema・lock path・sale stamp・businessProof.sessionIdと静的に一致。後続session操作だけで過去receiptを拒否しない。後続取消済み売上の元販売照会は成功にしない。reader単体は認可を付与せず、APIの操作認可とwriterのrestore検査を前提とする。

## 3. 原本保全とDraft保存
原本は個人側project mirrorのresume-20261209/Sales-Managerに維持。3ファイルをBusiness作業ルートのbusiness-resume-20261210/preservedへコピーしraw SHA-256一致を確認。reset/clean/stash/旧候補の上書きは0。
採用差分3ファイルとこの確認記録・回収証拠だけを既存Sales #127へ保存。改行をLFへ正規化し、ロジック変更なし。既存mode=legacy、一般Checkout停止、正式接続無効を維持。

保存前にhead/base/mainのworkflowを読取。head/baseはGmail expense foundationsのみ、mainの追加2本を含め自動イベントはpaths付きpull_requestのみでpush/pull_request_target/workflow_runなし。変更パスは対象外。commitに[skip ci]、期待旧HEAD一致、force=false。workflow/PR本文は変更しない。保存後にHEAD・差分・内容・Draft・CI runsを読戻す。

## 4. 決済の専用送信主体・独立監督主体
ライブラリの存在と実環境成立を分ける。現時点で下記を完了にしない。
- sender: 固定account/mode、version固定秘密参照、固定SDK、旧credential/旧送信経路の遮断。
- stop-controller: 永続claimと最初の送信・停止を同一実効境界で直列化。assertCurrent後の呼出しだけでは競合区間を閉じない。
- supervisor: sender/finalityとは別の主体と鍵権限、固定private transport、実collector、boot/cgroup対応、wait/reap、socket/egress停止、provider settlementの証拠。
- finality: 独立停止証拠・唯一terminal・独立restore anchor・永続台帳の整合。

最小代替案は既存資産を使い、(1) senderと強制送信gate/stop-controller、(2) 別権限・別実行境界のsupervisor、(3) 既存finalityの読取接続を構成すること。役割数をVM/サービス台数と同一視せず、既存基盤で分離を実証できる場合のみ候補とする。WP filter、Cloud Run max1、同居自己申告、観測固定trueは代替にならない。
既存基盤で成立しなければ新設案は承認対象。追加費用0円で成立すると断定せず、新設・配備せずに必要なIAM差分、秘密参照、通信停止、collector、restore境界と費用を具体化する。別チャット「Google Cloud読取調査を再開」が実資産を確認中のため、本作業でCloud調査を重複実施しない。既存5サービスの設計をsender/supervisor配備済みと扱わない。

## 5. 公開目標と次の優先作業
2026年12月15〜18日を目標として維持。達成確約や未受入条件の免除ではない。
1. 上記の送信・停止・監督境界を実資産の証拠で確定する。
2. 既存H1/H2へ同一PI confirmの永続操作を接続。注文/全明細/金額/通貨/attempt/account/mode/復元世代/決済手段を束縛し、新PI・新keyによる再請求を禁止。応答不明は元操作の照会のみ。
3. requires_actionは同一PI/顧客に束縛した短命session。顧客認証と停止後の確認権限制御を確定。return/webhookを単独の確定根拠にしない。
4. Firestore/POSは今回readerを再利用し、正式認証/操作認可、サーバー側SKU・価格・割引・予約・入金証拠・売上ID/session解決、独立restore anchor、全旧writer/旧タブ/オフライン再送のサーバー遮断を詰める。fixtureのisolated_pendingを正式業務状態へ昇格しない。
5. 真正PI状態＋独立停止証拠→唯一terminal→Woo witnessとFirestore全明細読戻し→unpinを維持。正式接続・切替は個別承認後の残工程。

10月9日の既存税証拠を再利用。税試験専用環境・Cloud Run Job構築は停止のまま。新規/既存試験実行、配備、実決済、Stripe/外部税通信、実在庫変更、CI起動、IAM/Rules変更、クラウドリソース作成、mergeは今回0。追加費用0円。過去承認は転用しない。
