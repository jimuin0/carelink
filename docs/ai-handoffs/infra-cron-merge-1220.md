# Render の定期実行を4本から2本へまとめる（受け渡し記録）

- リポジトリ：jimuin0/carelink　ブランチ：claude/infra-cron-merge-1220（比較元 origin/main `57657e04`）
- 本人の依頼（2026-12-20）：「定期実行の統合を進めて」「見送らない」、6処理の時刻を5分ずらすことへ「ずらしてよい」
- リスク：高（定期実行の時刻・対象、予約リマインドの送信時刻、render.yaml）。独立検査の対象
- 本番の切替（main への取り込み、`CARELINK_CRON_MERGE_FROM` の登録、旧2サービスの停止）は未承認。段階ごとに本人へ確認する

## 方式
- 業務の3サービスを `carelink-webhook-retry`（15分ごと）1つにまとめる。死活監視 `carelink-health-check` は分離のまま変えない。
- Render は同じ定期実行を重ねず、前の実行が終わるまで次を遅らせる。起動間隔15分（要求の打ち切り5分より長い）を保つため、6処理の時刻を15分刻みへ5分だけ動かす。
- 担当と時刻は `CARELINK_CRON_MERGE_FROM` を境に同時に切り替わる。判定は予定時刻だけで行う。未設定なら今と同じ担当・同じ時刻のまま。
- 切替時刻は毎時52分だけを受け付ける（新旧どちらの予定時刻もその時間内はすべて終わり、次の時間は始まっていない）。それ以外は処理を呼ばずに失敗する。
- 予備の `.github/workflows/cron.yml`（GitHub 上で停止中）は、同じ毎時0分になる2処理を両方呼べるようにした。

## 合格基準
1. 切替時刻が未設定なら、3サービスとも担当・時刻が変更前と分単位で同じ（8日間の全分で照合）。
2. 切替の前後で、どの処理も実行回数が変更前と同じ（二重も漏れも無い）。起動が遅れても担当は変わらない。
3. 切替後、旧2サービスは何も呼ばない。1処理の失敗で同時刻の他の処理は止まらず、実行は失敗として残る。
4. 予約リマインドは JST 9 時台に1回だけ送る（送る相手・文面は変更なし）。
5. 時刻の正本・render.yaml・cron.yml・schedules.json・CLAUDE.md の表が一致する。
6. 文書の切替手順と戻し方が、コードの動きと矛盾しない。

## 既知の制約
- 旧2サービスが古いコードのまま切替時刻を迎えると二重実行になる。手順で、3サービスとも新しい版になったことを先に確かめる。
- 停止した定期実行に最低料金がかかるかは Render の文書に記載が無い。請求で確かめる。
- CLAUDE.md は、時刻の正本と一致しないと `claude-md-matches-code.test.ts` が落ちる表6行と、サービス数の記述1か所だけを変えた。作業の規則は変えていない。

## 検査
必須の試験：`npx jest --coverage=false cron-dispatch cron-jobs-drift render-yaml-drift reminder-schedule booking-reminder claude-md-matches-code`
必須の試験：`node --test scripts/export-admin-schedules.test.mjs`

2026-12-20、手元（macOS・Node 22.23.3。CI は Node 24）で CI 定義と同じ検査を実行した。
- 全単体試験 927 suites・20,018件 合格、分岐カバレッジ 100%・行 99.7%
- lint、React Compiler の負債検査、型検査 合格。Node 試験 109件 合格、`export-admin-schedules.mjs --check` 一致
- 静的な契約試験 21件 合格、npm audit（moderate 以上）0件
- 未実行：E2E と実 DB の契約試験。この変更は画面・DB を変えない。PR の CI で確かめてから取り込む

## Claude経由のCodex判定（2026-12-20T18:49:09+09:00・22b202aa3511）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 最終（refs/remotes/origin/main の先端 57657e04b03932015a09fba7df05eff5c42534b3 から）・gpt-6.2-sol・high
- 対象SHA: `22b202aa351173944766cb7bb419db5788c8842f`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "22b202aa351173944766cb7bb419db5788c8842f",
  "summary": "必須試験はすべて合格しました。手順どおりに統合を戻す際、設定の反映時刻がサービス間でずれると、JST 9時台の予約リマインドが一度も実行されないことを再現したため、不合格です。",
  "scope": "比較元 57657e04b03932015a09fba7df05eff5c42534b3 から対象 SHA までの全19ファイルを確認しました。作業コピーでは必須の Jest 165件と Node 6件、8日間11,520分の比較、切替前後の実行回数、予備ワークフローの模擬試験、戻し手順を検証しました。引継ぎ記録と対応履歴に過去の重大指摘はありませんでした。起動元が対象 SHA を Git から取り出し、外部通信を遮断した別コンテナで実ソケットを使う Python 8件と全体 Jest 20,018件を実行し、分岐15,921件の100%を確認した証跡を採用しました。Python の8件、SDK の認可読取、公開読取の GET・HEAD、PostgREST の HEAD 接続を対象 SHA の試験コードと照合しました。",
  "findings": [
    {
      "id": "F-01",
      "kind": "切替手順",
      "severity": "high",
      "detail": "docs/render-cron-consolidation.md:54 の戻し手順は、毎時52〜59分に設定を削除すれば翌時から旧担当に戻るとしています。08:52 JST に削除し、統合サービスには09:00までに反映され、旧サービスには09:05の起動後に反映される場合を検証すると、統合側は旧サービスに任せ、旧側は統合サービスに任せるため、呼び出しは0回でした。予約リマインドは9時台だけが送信対象なので、その日の送信が抜けます。設定の反映完了を各サービスで確認してから、共通の将来の予定時刻で担当を戻せる手順が必要です。"
    },
    {
      "id": "F-02",
      "kind": "切替手順",
      "severity": "medium",
      "detail": "設定が全サービスに同時に反映される場合も、毎時52分の削除はその時間の遅延起動に影響します。統合側が45分に threads-backfill を実行した後、旧側の50分枠が53分に起動すると、削除後の設定で同じ処理を再び呼ぶことを再現しました。Threads への二重投稿は確認していません。戻す前の時間枠には、遅延起動でも統合中の担当を維持する必要があります。"
    },
    {
      "id": "F-03",
      "kind": "文書整合",
      "severity": "low",
      "detail": "docs/render-cron-consolidation.md:3 の冒頭には既存のスケジュールと予備ワークフローが変わらないとあります。直後の節と実装では6件の時刻と予備ワークフローが変更されています。冒頭にどの統合時点の説明か明記すると、現行手順を読み違えずに済みます。"
    }
  ],
  "tests": [
    {
      "command": "npx jest --coverage=false cron-dispatch cron-jobs-drift render-yaml-drift reminder-schedule booking-reminder claude-md-matches-code",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "node --test scripts/export-admin-schedules.test.mjs",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "codex-review-http test 22b202aa351173944766cb7bb419db5788c8842f",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "node --test --test-name-pattern='11,520|every switch hour' .codex-review/verify-cron.mjs",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "node --test --test-name-pattern='removing the setting|documented removal window' .codex-review/verify-cron.mjs",
      "result": "fail",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "node --test .codex-review/check-backup-cron.mjs",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "node scripts/export-admin-schedules.mjs --check",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    },
    {
      "command": "git diff --check 57657e04b03932015a09fba7df05eff5c42534b3 22b202aa351173944766cb7bb419db5788c8842f",
      "result": "pass",
      "sha": "22b202aa351173944766cb7bb419db5788c8842f"
    }
  ]
}
````

## Claude経由のCodex判定（2026-12-20T18:59:37+09:00・73cb8ab24d2a）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 最終（refs/remotes/origin/main の先端 57657e04b03932015a09fba7df05eff5c42534b3 から）・gpt-6.2-sol・medium
- 対象SHA: `73cb8ab24d2abd06273dd4ffa819d53691a24690`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690",
  "summary": "必須試験はすべて合格しました。全サービスが同じ戻し時刻を受け取る場合は前回の欠落が解消しましたが、手順どおりに戻し時刻を延期して一部サービスの再デプロイが失敗すると、JST 9時台の予約リマインドが0回になるため不合格です。",
  "scope": "前回の検査対象 22b202aa351173944766cb7bb419db5788c8842f からの差分8ファイルと、その影響範囲を確認しました。作業コピーで必須の Jest 169件と Node 6件、統合設定なしの8日間11,520分の比較、戻し時刻の共有と遅延起動、延期時の再デプロイ失敗、スケジュール出力と差分の整合性を検査しました。前回の中・低の指摘 F-02 と F-03 は、共通の戻し時刻で遅延枠の担当が維持されることと、文書冒頭の訂正を確認しました。起動元が対象 SHA を Git から取り出し、外部通信を遮断した別コンテナで実ソケットを使う Python 8件と全体 Jest 20,022件を実行し、分岐15,925件の100%を確認した証跡を採用しました。Python の8件と、SDK の認可読取、公開読取の GET・HEAD、PostgREST の HEAD 接続を検証する Jest 3スイートを対象 SHA の試験コードと照合しました。作業コピーではコンテナ試験を重複実行せず、延期時の欠落は合成時刻で再現しました。",
  "findings": [
    {
      "id": "F-01",
      "kind": "切替手順",
      "severity": "high",
      "detail": "docs/render-cron-consolidation.md:68 の手順に従い、07:52 JST の戻しを07:37に確認できず、10:52へ延期する場合を検証しました。統合サービスが延期時の再デプロイに失敗して07:52を保持し、旧リマインドサービスが10:52を受け取ると、統合側は09:00を旧側に任せ、旧側は09:05を統合側に任せます。ディスパッチの判定を実行すると両方が対象外となり、その日の送信対象を処理する9時台の呼び出しが0回でした。延期後も先に配布された時刻が有効なまま残り得るため、前回の送信欠落は解消していません。"
    }
  ],
  "tests": [
    {
      "command": "npx jest --coverage=false cron-dispatch cron-jobs-drift render-yaml-drift reminder-schedule booking-reminder claude-md-matches-code",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "node --test scripts/export-admin-schedules.test.mjs",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "codex-review-http test 73cb8ab24d2abd06273dd4ffa819d53691a24690",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "node --test --test-name-pattern='three runners|shared rollback' .codex-review/rollback.test.mjs",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "node --test --test-name-pattern=postponement .codex-review/rollback.test.mjs",
      "result": "fail",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "node scripts/export-admin-schedules.mjs --check",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    },
    {
      "command": "git diff --check 22b202aa351173944766cb7bb419db5788c8842f HEAD",
      "result": "pass",
      "sha": "73cb8ab24d2abd06273dd4ffa819d53691a24690"
    }
  ]
}
````
