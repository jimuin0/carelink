# 運営通知の再開と ON-29 の検証

前の記録：`/Users/kam/Projects/carelink/work/operator-notify/docs/ai-handoffs/operator-notify-20261212-8.md`
本人の判断（2026-12-15）：「運営通知の作業と検査を再開し、ON-29修正込みで進める」

- CareLink の codex/operator-notify-on29-1215。比較元は 4fdd812d4a182470b3d191d51aa06c2085f11467。退避済み e803691d9c29ad2e37c49c1568a977d89498a63a の続き。別件扱いにしない。8冊目は delta / fail / blocked。最終合格の引き継ぎなし。
- ChatGPT が修正を担当。PR #1021、本番変更、実送信は範囲外。移行SQLの本番適用と送信変更を含むマージには本人確認が必要。
- 8冊目の合格基準1〜9をすべて維持する。書類提出・朝の確認待ち・審査待ちと PAY.JP の送信待ち登録、期限・重複の制御、実行時間、送信済みの記録、権限、障害通知を含む。最新 main の Slack スレッド対象を変えない。
- ON-29 は取り出し処理の開始と応答の両方を対象とする。DB が正常な空配列を返した場合だけ取り出し完了。同期例外、拒否、応答停止、DB エラー、応答の欠落・非配列は何件目でも巡回を止め、送信済み件数と既存の失敗数を保って失敗に1件加え、deferred を true とする。実行履歴は error、meta.operatorNotices に内訳を残す。失敗した取り出しから送信しない。
- 修正範囲は src/lib/operator-notice-outbox.ts の取り出し処理、同名テストと cron-heartbeat のルート試験。実際の関数に模擬DBを渡し、初回と途中の失敗を検証する。送信・本番の接続は使わない。
- 必須の試験：`npx jest src/lib/__tests__/operator-notice-outbox.test.ts src/app/api/cron/cron-heartbeat src/lib/__tests__/operator-notify.test.ts`

## Claude経由のCodex判定（2026-12-15T10:54:29+09:00・0dc5f3ad0e76）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 最終（refs/remotes/origin/main の先端 4fdd812d4a182470b3d191d51aa06c2085f11467 から）・gpt-6.2-sol・high
- 対象SHA: `0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341",
  "summary": "不合格です。必須73件は通過し、ON-29の取り出し失敗処理は初回と途中の両方で確認できました。送信済みの更新で同期例外が起きるか応答が欠けると、後続の通知が止まり、巡回結果の件数も失われます。",
  "scope": "比較元4fdd812d4a182470b3d191d51aa06c2085f11467からの全40ファイルを読み、受け渡し記録の基準1〜9とON-01〜ON-30を照合しました。書類提出、朝の集計、PAY.JPの受信、送信期限と再試行、障害通知、Slackのスレッド設定、移行SQLの権限と指紋を、模擬応答と静的照合で確認しました。必須Jestは3スイート73件、周辺Jestは11スイート334件が通過しました。独立試験は11件中9件が通過し、2件で同じ不具合を再現しました。型検査、Lint、SQLの静的照合は通過しました。全体Jestは19,961件中19,956件が通過し、分岐網羅率は100%（15,864/15,864）でした。残る既存5件は、実行環境がローカルHTTPの待受を拒否したため失敗しました。",
  "findings": [
    {
      "id": "ON-12",
      "kind": "通知漏れ",
      "severity": "high",
      "detail": "src/lib/operator-notice-outbox.ts:80–85、174。送信済みの更新処理を組み立てる際の同期例外と、更新応答がnullの場合の参照エラーが、行単位の失敗処理をすり抜けます。死活監視ルートに模擬DBを渡し、1件目の更新だけをそれぞれの形で失敗させると、送信可能な2件目はどちらも未試行で、meta.operatorNoticesには件数の代わりに「failed」だけが残りました。同じ障害が続くと後続に積まれたチャージバックなどの通知が滞留し、再送期限内に届かないおそれがあります。"
    }
  ],
  "tests": [
    {
      "command": "npx jest src/lib/__tests__/operator-notice-outbox.test.ts src/app/api/cron/cron-heartbeat src/lib/__tests__/operator-notify.test.ts",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/email.test.ts src/lib/__tests__/operator-notice-outbox.test.ts src/lib/__tests__/strict-iso-date.test.ts src/lib/__tests__/operator-notify.test.ts src/lib/__tests__/listing-evidence-backlog.test.ts src/lib/__tests__/moderation-backlog.test.ts src/lib/__tests__/payjp-operator-notice.test.ts src/app/api/cron/cron-heartbeat src/app/api/payjp src/app/api/admin/listing-verification/documents src/lib/__tests__/cron-logger.test.ts src/lib/__tests__/deadline.test.ts --silent",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npx jest --runInBand --silent --testMatch '**/.codex-review/*.test.ts' --runTestsByPath .codex-review/operator-notice-review.test.ts",
      "result": "fail",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npx jest --runInBand --silent --testMatch '**/.codex-review/*.test.ts' --runTestsByPath .codex-review/payjp-notice-review.test.ts",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npx tsc --noEmit",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npm run lint",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npm run lint:debt",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "python3 .codex-review/operator-notice-sql.py",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "git diff --check 4fdd812d4a182470b3d191d51aa06c2085f11467 0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "git diff --exit-code 4fdd812d4a182470b3d191d51aa06c2085f11467 0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341 -- src/lib/alert.ts src/lib/cron-jobs.data.json src/lib/inquiry-backlog.ts",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "npm run test:coverage:ci -- --runInBand --silent",
      "result": "fail",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "python3 scripts/check-local-postgrest-head.test.py",
      "result": "fail",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    },
    {
      "command": "git diff --exit-code 4fdd812d4a182470b3d191d51aa06c2085f11467 0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341 -- src/lib/__tests__/public-read-transport-runtime.test.ts src/lib/__tests__/authorization-read-wire.test.ts src/__tests__/postgrest-head-connection.test.ts scripts/check-local-postgrest-head.test.py",
      "result": "pass",
      "sha": "0dc5f3ad0e76c32b3b44588bb7bd902c0bcd5341"
    }
  ]
}
````
