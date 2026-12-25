# POS正式接続の前段・Draft保存（2026-12-07）

親98f9ace57b5f0a7d833887c5fae9ea29e8e88281、既存Draft #127に保存。12/06のpending保護実装・4 PASS証拠を保持し再実行しない。Website側37 PASSと合わせた既存41件は ec-launch-local-20261206.json を原本コピーで保存する。

新規 locked-pos-client.mjs は既存operation clientとPOS facadeを明示compositionする。navigator.locks互換のrequestと同一origin localStorage、全タブ共通keyを明示注入し、submit/lookup/retry全体をexclusive lockで直列化する。未解決pendingがあれば別操作を保存せず元ID lookup。応答消失・UNKNOWN・409でpendingを保持。待機前に入力cloneし後続mutationを遮断。lockなしで直接writerへfallbackしない。

新規試験4 PASS（タブ競合、応答消失後lookup、lock/key欠落拒否、待機入力変更拒否）。node --test isolated/method-b/locked-pos-client.test.mjs の1回のみ。docs/evidence/locked-pos-20261207.tap に出力保存（Nodeの既定出力形式でありTAPヘッダ形式ではない）。メモリlock/storage/transport doubleで実ブラウザWeb Locksの受入ではない。既存41件と合算して再試験45件とは表示しない。

製品HTML/transactionService/Firebase/URLには未登録。正式接続には全タブ同一key・secure context・共有localStorage・旧writer切替に加え、サーバー認証、trusted staging（正式SKU/価格/割引/lock/movement/session）、共通writerのCAS/receipt/独立restore anchorが必要。異origin、別端末、Web Locksを使わない旧writerはこのlockの対象外。サーバー境界で処理する。storage例外時は送信前失敗、応答後削除失敗時も同ID照合を継続する。

変更ファイル・差分・完全SHA-256は docs/evidence/draft-save-20261207.json と .patch 参照。12/06文書の未commit/未pushは当日時点の歴史記録。今回の保存は[skip ci]・通常fast-forward、既存コードと証拠を維持。CI・配備・実在庫変更・実決済・税通信・IAM変更・リソース作成・mergeなし。追加費用0円。
