# POS transactionServiceと共通在庫writerの接続候補

2026年12月7日。Sales Manager #127 の `c70ce3e758900954cf8041c18da0a4c1784d8913` 基準。

`transactionService.js` が明示的に選べる候補 `createStockWriterTransactionService` を公開する。売上と取消は、認証済みserverが解決した既存売上ID、セッション、在庫revision、全明細で共通operationを組む。ブラウザの価格・割引・在庫数・担当メール・決済フラグを根拠にしない。共通ロック内でpendingの保存と読戻しを行い、異常時は送信0。前回操作が未確定なら元IDの結果照会を行い、新しい販売・取消は実行せず、元の結果を区別して返す。サーバー側の `bindPosWriterEndpoint` は売上・取消だけを認可し、既存 `executeOperation` に渡す。全明細、売上、在庫、receiptの既存の同transactionを維持する。隔離writerの `isolated_pending` を実業務状態に昇格していない。認証・正式trusted staging・復元anchorと本番実効Rules/IAMは未接続。通常のPOS画面は従来の関数を呼ぶため、候補の出力形状と実UIの受け入れも残る。

## 旧writer停止時の業務影響

| 対象 | 停止の影響と成立条件 |
| --- | --- |
| `transactionService.js` の直接販売・取消 | 古いタブやオフライン端末も含め、正本数量と売上・セッションの直接更新をサーバー側で拒否すると旧画面の販売、取消、Stripe入金済み未計上の記録が止まる。事前に未解決の業務を同IDで照合し、完了確認後に入口を切り替える。 |
| `tshirtPhysicalStockService.js`、在庫登録・補正 | 棚卸の数量保存（実数）、アクセサリー欠落行の補填、在庫アプリ側の数量編集は旧経路だと止まる。共通writer候補の正式接続と予約下限・revisionの検証を先に行う。 |
| `inventoryCountService.js`、イベント在庫・履歴 | 開始/終了数の保存、イベント途中補正等はセッションにも書く。売上・セッションdoc全体を一律に閉鎖すると、イベントの準備・終了操作まで止まり得る。数量に影響するフィールドと他の操作を実効Rulesとwriter単位で分類し、読み取り・履歴表示も回帰確認する。 |

現行DraftのRulesは認証済みブラウザに両正本のrevision加算更新を許すため、共通writer専用の境界は成立しない。切替時は正本と関連業務状態への全クライアント書込許可を重複matchまで監査し、承認済みserver主体だけに限定する。Firestore Rulesの対象外のAdmin SDK、在庫アプリ、古いサービス主体とオフライン再送も別途確認する。クライアント内の切替やWeb Locksで別端末を止めた扱いにしない。既存業務を止めるRules/IAM変更は今回実施していない。

Node v24.22.3。operation-client、locked-pos-client、接続候補の限定13 PASS。既存8件、追加5件。メモリstorage/lockと模擬transportを使用し、実POS画面、Firestore、決済・在庫への接続は試験していない。
