# POS操作pendingの限定補強

2026-12-06（Asia/Shanghai）。基準 `98f9ace57b5f0a7d833887c5fae9ea29e8e88281`。Website指定HEAD `cfab8b065e1ea41ec014a0278442d7b279312a78` の公開優先表が参照する在庫側コミットと一致。開始時作業コピーclean。未commit・未push・未配備。

`isolated/method-b/operation-client.mjs` で、保存済み操作をcloneしてtransportへ渡し、receiptを元intentと照合する。transportによる入力の変更で別売上を受理してpendingを消す問題を防ぐ。また、応答待ちにpendingが別操作へ変わった場合、遅延receiptでその別操作を削除しない。別台帳・実接続先・新しいFirestore writerは追加していない。

`node --test isolated/method-b/operation-client.test.mjs`、Node v24.21.0、Windows。4 PASS、FAIL/SKIP 0（1回実行）。transport mutation、遅延receipt、同client重複submit、既存POS facadeの売上応答消失→再読込→UNKNOWN→409→元ID照会→取消を検証。UNKNOWN/409では保存pendingとIDを維持する。元売上が未解決なら取消要求でも元売上のlookupだけを行う。

storage/transportはメモリdoubleであり、実在庫・Firebase app・Emulatorは起動しない。タブ間の排他や正式サーバーの認証/restore/CASをこれだけで保証しない。実transactionServiceとtrusted staging、SKU/価格/割引/lock/movement/session、旧writer遮断は引き続き未接続。既存191件は再実行・加算していない。

Website側の決済binding・終端・hold限定回帰37件も成功したが、別suiteとして記録。詳細とsource hashは同時作業コピー `website-l5-reviewed-20261205/docs/evidence/ec-launch-local-20261206.json`、判断は `docs/EC_PAYMENT_IMPLEMENTATION_20261206.md` に保存。配備、実在庫変更、実決済、外部税通信、IAM変更、push、mergeなし。追加費用0円。
