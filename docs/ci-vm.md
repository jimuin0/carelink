# CareLink 専用の試験環境（結合試験・E2E）

試験用 DB を Mac で直接起動すると、Mac 全体で32枠の共有メモリを使い切り、他の案件まで止まる。CareLink の結合試験と E2E は、専用の仮想環境（VM）の中だけで動かす。

## 担当の分け方

| 対象 | 置き場所 | 役割 |
|---|---|---|
| 試験の開始・隔離の照合・回収 | 共通の `~/.agents/bin/db-test --carelink-vm` | 統括担当が管理。この案件では変更・複製しない |
| VM の起動・照合・停止・新設 | `scripts/ci-vm.mjs` と固定値 `scripts/ci-vm.lock.json` | CareLink 固有 |
| DB・Docker を使う検査の入口 | `scripts/disposable-db-guard.mjs`・`scripts/disposable_db_guard.py` | 使い捨て環境以外では、DB に触る前に終了コード 75 で止める |
| Playwright の入口 | `playwright.config.ts`・`scripts/managed-vm.cjs` | GitHub の使い捨て環境か専用VM以外では始めない（`--list` だけ可） |

## 普段の使い方

```bash
node scripts/ci-vm.mjs check                        # 設定と実態の照合だけ（何も変えない）
node scripts/ci-vm.mjs start
~/.agents/bin/db-test --carelink-vm recover         # 前回の残りがあれば、所有を照合して回収
~/.agents/bin/db-test --carelink-vm stack-check     # 隔離だけの確認
~/.agents/bin/db-test --carelink-vm stack-contract  # migration 全件＋契約試験
~/.agents/bin/db-test --carelink-vm stack-e2e       # 上に加えて E2E 全件
node scripts/ci-vm.mjs stop
```

`start` は次のとき保留する：他案件の25GiB級の全体検査が動いている、VM の設定が固定値と違う、状態を読めない。起動後の照合に外れたら、その場で停止する。
起動中に他案件の全体検査が始まったときも、こちらのVMを止めて譲る。ただし起動が済んだ後に始まる検査までは防げない。長い E2E の前に、統括担当と時間を分ける。

## 守る条件

- VM：名前と Docker の ID、4 CPU・メモリ12GiB・データ48GiB・ルート20GiB を `ci-vm.lock.json` に固定する。
- Mac のフォルダ、SSH エージェント、SSH 鍵、ポートを VM に渡さない。Mac 側の Docker の選択を変えない。
- `mounts: null` の設定のまま `colima start` だけを打つと、Colima の既定で Mac のホームが共有され得る。必ず `scripts/ci-vm.mjs start`（`--mount none`）を使う。
- 試験コンテナ：非root・読み取り専用・専用 IPC・外向き経路なしの内部ネットワーク・Docker ソケットなし。データは tmpfs だけに置き、名前付きボリュームは作らない。
- コンテナのイメージは digest で固定する。

## 終了と回収

- 正常終了・試験の失敗・中断では、`db-test` とその監視役が、ラベル・名前・ID・隔離条件を照合できたコンテナとネットワークだけを消す。
- 両方が強制終了した場合や VM が落ちた場合は、台帳 `~/Projects/carelink/work/db-test-v1/*.stack` が残り、次回の起動時か `recover` で回収する。**台帳を手で消さない。**
- `ci-vm.mjs stop` は、コンテナか未回収の台帳が残っている間は停止しない。
- 照合できないものは消さずに保留する。Mac の共有メモリを自動では消さない。

## 作り直すとき

既存の VM の削除は自動化していない（本人の確認が要る。削除は `colima delete --profile carelink-ci-1216 --data --force`）。VM が無い状態で次を行う。

1. `node scripts/ci-vm.mjs create`：同じ条件で新設し、固定した digest のイメージを入れて照合する。他案件の全体検査が始まるなどで途中で止まったときは、VM を停止した状態で残すので、もう一度 `create` を実行すると続きから進む。
2. 表示された新しい識別情報を `ci-vm.lock.json` の `identity` に入れ、統括担当に共通 `db-test` 側の期待値の更新を依頼する。`db-test` を変えると、その照合値を固定している ai-hooks の `bin/mac-ci-1215.json` と `bin/db-test-routes` も同じ変更でそろえる必要がある（そろえないと、他案件の試験の入口が止まる）。両方がそろうまで試験は始まらない。
3. `check` → `stack-check` → `stack-contract` → `stack-e2e` の順に合格を確かめ、作り直し前と同じ件数・除外理由であることを照合する。

## 対象コミットを変えるとき

共通の `carelink_stack.py` は、対象コミット、作業場所、Linux 用の依存、migration の本数、E2E の件数を固定している。別のコミットを試験するときは統括担当に更新を依頼する。E2E の件数は `npx playwright test --list` で数え、増減があれば理由を依頼に書く。
