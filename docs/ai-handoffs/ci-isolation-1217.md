# CareLink 試験環境の隔離：危険な起動経路の封鎖（2026-12-17）

- 依頼：2026-12-17 神原本人「Mac共有メモリ枯渇の恒久対策・Supabase隔離環境・個別CI移行依頼」「修正を進めて」。
- 作業場所：`worktrees/ci-isolation-1217`、ブランチ `claude/ci-isolation-1217`。比較元 origin/main `7328cfdb`。
- 前身：`ci-ipc-1215`・`ci-private-e2e-1215`・`ci-vm-1216`（候補 `1a7f96e3`、未反映）に最新の main を取り込んだ。当時の独立検査の省略は、この変更には流用しない。

## 合格基準

1. Mac・自己ホストランナー・共有 Docker・別ホスト指定・外部経路ありでは、DB や Docker に触る検査と E2E が、触る前に止まる。環境変数の偽装では通らない。
2. GitHub hosted の Linux と、共通 `db-test` の隔離コンテナでは従来どおり動く。検査件数・期待値・スキップ条件を緩めない。E2E は 82ファイル546件のまま。
3. E2E の CI コンテナにホストのネットワーク・IPC・Docker ソケットを渡さない。
4. 専用VMは固定条件（識別・資源・共有なし・イメージの digest）と照合できたときだけ使う。確かめられなければ終了コード 75。
5. 実データ・秘密値・本番・外部送信に触れない。VM・台帳・共有メモリを自動で消さない。

## 変更の概要

- 共通の入口確認 `scripts/disposable-db-guard.mjs`・`scripts/disposable_db_guard.py` を、DB・Docker を使う手動検査、`gen-schema-fingerprint.sh`、psql を使う Jest に配線。
- `playwright.config.ts`：GitHub hosted か専用VM以外では開始しない（`--list` のみ可）。
- `scripts/ci-vm.mjs`・`ci-vm.lock.json`：専用VMの照合・起動・停止・新設。
- 前身の候補：`ci.yml` の E2E を `--network none --ipc private`・ソケットなしへ。E2E からの `docker exec` を廃止。`test-review-count-private-local.sh` の Mac での initdb を `db-test run` へ。
- `ci.yml` の静的検査に隔離の拒否試験を追加。README のローカル `supabase start` 手順を隔離環境の案内へ変更。手順書 `docs/ci-vm.md`。

## 必須の試験

- 必須の試験：`npx jest src/__tests__/disposable-db-guard.test.ts src/__tests__/salon-intent-fixture-guard.test.ts src/__tests__/salon-storage-upgrade-guard.test.ts src/__tests__/concurrency-scripts-no-fixed-home.test.ts`
- 必須の試験：`node --test scripts/ci-vm.test.mjs scripts/ci-isolation.test.mjs scripts/local-docker-host.test.mjs`
- 必須の試験：`npm run lint`
- 必須の試験：`npx tsc --noEmit`

検査では実 DB・initdb・Docker・Colima・専用VM・外部通信を使わない。

## 自己検証（Mac、2026-12-17）

| 検査 | 結果 |
|---|---|
| `npm run test:coverage:ci` | 928ファイル 20,046件合格、分岐100%の条件を満たし終了0 |
| `npm run lint`・`lint:debt`・`npx tsc --noEmit` | 合格（負債0件） |
| `node --test`（CI の静的検査と同じ一式） | 合格 |
| `npm audit --audit-level=moderate` | 脆弱性0件 |
| gitleaks（ステージ済み差分） | 検出なし |
| `npx playwright test --list` | 82ファイル546件（増減なし） |
| 入口確認を外した対照 | 偽の psql が呼ばれて試験が失敗（検出できる） |
| 隔離コンテナ（`db-test run`）での許可側 | 許可。PGSERVICE・別ホスト・不完全な GITHUB_ACTIONS は拒否 |

専用VMの実地確認（識別 `178f53b2-…`、`ci-vm.mjs start` で起動）

| 確認 | 結果 |
|---|---|
| 隔離（stack-check） | 合格。残りはコンテナ0・ネットワーク0・ボリューム0 |
| Ctrl+C・SIGTERM・親の SIGKILL | 監視役が回収 |
| 監視役の SIGKILL・両方の SIGKILL | 残って台帳も残る → `recover` で回収 |
| auth だけ・db だけの停止 | 試験は終了75、回収済み |
| VM の強制停止 | 試験は終了75、台帳が残り、停止中の開始も拒否。再起動後は、未回収の間は停止を拒否し、`recover` で全て回収 |
| 無関係なコンテナ・ネットワーク | どの場合も残る |
| Mac の共有メモリ | 前後とも 3/32 |

## 見つかった行き違いと対応

専用VMの起動中（約15秒）にカルサクの25GiB全体検査が始まり、一時的に重なった（01:41、回収後すぐ専用VMを停止）。起動直後にも確かめ直し、重なっていれば専用VMを止めて譲るようにした。起動後に始まる検査までは案件側では防げない。共通 `db-test` での排他が要る。

## 正式CI（下書きPR #1033、2026-12-17 本人の許可で送信）

- 1回目 `fca9eb64`：Security Audit が失敗。この変更とは無関係で、2026-12-16 公開の GHSA-p4f5-76q4-ffq7（vite 8.3.5、main も同じ版）による。別ブランチ `claude/vite-ghsa-1217` で 8.3.7 へ更新する。
- 自己点検で、`ci-isolation.mjs` が自己ホストランナーと、後置の `--network host`・`--volume=` を拒否しないことを見つけた。許可する形だけを通す方式に変え、`ci.yml` の実際の起動行で確かめる試験を加えた。

- 1回目 `fca9eb64` の E2E（546件）：539件合格・6件除外・1件が再試行で合格（`business-periods.spec.ts`、Mobile Safari）となり失敗。サーバーから DB への通信失敗の記録が5件あり、従来の起動方式の11回はどれも0件だった。
- 原因の候補を手元で再現した。(1) `ci-isolation.mjs` の API 中継が、相手に渡し切る前に接続を切る（旧コードは720回中377回失敗、修正後は0回）。(2) 試験用 SQL を同期実行していたため、その間は中継全体が止まる（2ミリ秒→約2.8秒）。再試行の回数や合否条件は変えず、中継を直した。CI で再発しないことは次の実行で確かめる。

- 独立検査の前の読み直しで直した点（2026-12-24）：(1) 入口確認は `RUNNER_ENVIRONMENT` が未設定でも通り、Mac 上の Linux コンテナ・VM で CI の環境変数を名乗る形も拒否できなかった。`github-hosted` の明示、コンテナ内でないこと、ランナー本体の `/opt/hostedtoolcache` の実在をすべて求める。E2E は `ci-isolation.mjs` が渡す中継口があり、Docker ソケットが無いことも求める。(2) 起動スクリプトの自動検出を `docker run`・`supabase start`・`initdb` 等と、`scripts/` の下位・`tools`・`load-tests`・`tests` まで広げた。

- 2回目 `fb51ba03` の公開CI（run 51484950146）：E2E 以外は全て合格。E2E は539件合格・6件除外・1件が再試行で合格となり失敗。DB への通信失敗の記録は5件から0件になり、1回目に落ちた試験は1回で合格した。
- 2回目に落ちた `salon-legacy-resume.spec.ts` は、従来の起動方式の別PR（run 51470646498）でも同じ行・同じ症状で落ちており、隔離とは別の原因。画面の準備が終わる前にファイルを渡していた試験側の待ち忘れなので、入力欄が有効になるのを待つようにした（同じ書き方の `salon-local-draft.spec.ts` 2か所も）。期待値・再試行の回数は変えていない。

- 3回目 `423dab4b` の公開CI（run 51489744456）：全件合格。E2E は82ファイル546件のうち540件合格・6件除外・再試行0件、DB への通信失敗の記録0件。手元でも全体 Jest 930ファイル20,127件（分岐100%）、ビルド、lint・負債検査・型、`npm audit`、静的な契約試験21件、`node --test`、PostgREST 検査の試験に合格。

- 2026-12-24、main に入った #1042（取り込み後の CI で、同じ中身が PR で合格済みの検査を省く）を取り込んだ。競合は `salon-storage-upgrade-guard.test.ts` の1か所で、#1042 の3つの拒否例と、この変更の2つの拒否例を両方残した。

## 未了

- 専用VMでの契約試験・E2E 全件：共通 `carelink_stack.py` が `1a7f96e3` に固定されており、このブランチの SHA で実行するには統括担当の更新が要る。Linux 用の依存も最新の package-lock.json で作り直す。E2E は最長110分で、カルサクの全体検査と時間を分ける必要がある。
- 独立検査：`codex-review check --final --required` で行う。未実行。
