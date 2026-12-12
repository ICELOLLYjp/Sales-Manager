# 個人アカウントへのPOS開発引継ぎ — 2026-12-07

全体の再開入口は [Websiteの統合引継ぎ](https://github.com/ICELOLLYjp/Website/blob/codex/ec-emulator-isolated-ci-20261017/docs/EC_INTEGRATED_HANDOFF_20261207.md)。同日のWindows監査追補を含めて読む。過去チャットに依存せず、既存Draft PRで再開する。

保存直前のSales #127 HEADは `aacf01aa5153167dd84063aba03ceff4db92fed0`、branchは `codex/ec-shared-writer-20261027`。Website #34の実装HEADは `deca1560a246a34c34220d1b0060b6c8436ded69`、統合引継ぎ追加HEADは `d1d52d4b2dd5e922bc888ebc7f83419c86c8a8c8`。この文書の保存commitは後続になるため、再開時はPRの最新headを読む。

## 現状と未完了

transactionService→認証付きprepare/commit/lookup→共通writerの配線候補を保存済み。現行modeはlegacyで正式切替はしていない。保存失敗・読戻し失敗は送信せず、結果不明は元IDのlookupのみ。応答本文読取り中の利用者変更でもpendingを保持する。正式サーバー認証/操作認可、価格/SKU/割引/入金証拠/session解決、restore anchor、旧writer/旧タブ/オフライン端末のサーバー遮断、在庫アプリとの実業務保全は未完。クライアントmodeだけを切り替えない。

[既存runtime記録](EC_POS_RUNTIME_WIRING_20261207.md) と [追加2件の結果・source hash](evidence/formal-connection-20261207.json) を参照。保存済み追加5件は [共通writer候補](EC_POS_WRITER_CANDIDATE_20261207.md) の13件（既存8＋追加5）に含まれる。別の不採用routerで通った5件を重複加算しない。最新runtime3件、今回直前の主体変更2件は別suiteの保存記録。実POS/Firestore接続成功の証拠ではない。引継ぎ中は一切再実行していない。

## ローカル作業・未保存変更

元作業ルート: `C:\Users\hirop\OneDrive\ドキュメント\ChatGPT\ICELOLLY _ アプリ・EC開発管理`。ルート自体はGit repositoryではない。

- 今回の実装作業: `formal-connect-20261207/Website` と `formal-connect-20261207/Sales-Manager`。必要なファイルだけ取得した非Git作業フォルダであり、完全checkoutではない。採用コード・試験・結果JSONは上記実装HEADへ保存済み。
- `formal-connect-20261207/Sales-Manager/js/services/posTransactionConnection.mjs`、同フォルダの旧transactionService候補、`isolated/method-b/transaction-connection.test.mjs` は不採用候補。フォルダ全体をpush・上書きしない。
- `draft-save-20261207-website` は945c050c69860f1a24bf309544cfc73f25521eff、`draft-save-20261207-sales` はc70ce3e758900954cf8041c18da0a4c1784d8913のcleanなdetachedコピー。最新HEADではない。
- `tax-job-local-20261207` は停止済み税候補とPOS過去候補のローカル資料。ここからJob/税試験を再開しない。他の非Gitのruntime/preparation/preservationフォルダも原本のまま残す。
- 深さ3までの.git検出で13作業コピーを確認。5コピーの29ファイルに未コミット状態が残る。20ファイルは現PRとLF正規化後一致、9ファイルは異なる。相違は未統合の証明ではなく後続変更を含む可能性があるため、古い版をそのまま反映しない。
- パス、ローカルHEAD、status、各ファイルhash、現PR blobとの一致区分は [未保存変更一覧](evidence/account-handoff-local-inventory-20261207.json) に保存。変更29ファイルの原本は変更せず、同PCの `formal-connect-20261207/handoff-preserved-local/` にコピー保全した。内容そのものをGitHubへ重複登録・秘密情報移動していない。9相違ファイルの内容の完全な意味比較・採否判断は未完。
- 既存Gitコピー以外の全ファイルを網羅的に監査したという意味ではない。秘密情報・環境設定・認証セッションは引継ぎ文書に含めない。

| 未コミットのコピー | ファイル数 | 現PR一致 / 相違 |
| --- | ---: | ---: |
| inventory-work-20261202/Sales-Manager | 3 | 2 / 1 |
| latest-source | 2 | 0 / 2 |
| Website | 8 | 3 / 5 |
| website-five-services-20261203 | 11 | 10 / 1 |
| website-l5-reviewed-20261205 | 5 | 5 / 0 |



## 再開と制約

個人アカウントで既存PRへの読取/作業権限を確認し、新しい空ディレクトリで `git clone --single-branch --branch codex/ec-shared-writer-20261027 https://github.com/ICELOLLYjp/Sales-Manager.git Sales-Manager-resume`。HEADをPRと比較してから作業する。既存dirtyコピーへreset/clean/一括上書きしない。古いローカルoperation-clientと最新PRの相違は意味比較して必要な部分のみ扱う。秘密値・セッションを移動しない。アカウント権限や別PCからのローカル保全物アクセスは未確認。

次は正式接続に必要な既存実装への残配線を優先し、Gatewayの唯一送信/永続認可・終端/UNKNOWN停止・Firestore/POS共通writer・Cloud/WP認証を継続する。新規試験や重複検証は今回不要。税専用環境/Cloud Run Jobは停止し公開必須条件から外す。10月9日の商品124の実機税証拠を再利用し、現Checkoutとの差分・初回販売対象国の必要範囲だけを残す。旧税予算POST5/設定GET3/登録GET3、送信前計上、retry禁止、ledger、停止排他は維持するが通信承認ではない。

追加費用0円。配備、CI起動、Stripe/外部税通信、実決済、実在庫変更、IAM変更、リソース作成、秘密情報移動、mergeは禁止。Draft・一般Checkout停止を維持。今回コード変更・新規試験0、文書と一覧のみ保存。
