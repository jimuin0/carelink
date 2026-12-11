# Slack の「解決済みにする」の結果をスレッドに返す（受け渡し記録）

- リポジトリ：/Users/kam/Projects/carelink/work/slack-resolve-thread（ブランチ fix/slack-resolve-thread-reply）
- 比較元：origin/main 66700930f77d5b58026f936df3513c104d2d0015
- 依頼：Slack の未完了問い合わせ通知の「解決済みにする」ボタンを押したとき、結果を元のメッセージのスレッドに返信し、どの問い合わせを解決済みにしたかが分かるようにする（2026-12-11 本人指示「あなただけに表示されています、の返事は不要で、誰を解決済みにしたか分かるように」）。権限エラーなど失敗の理由は押した本人にだけ返す。
- この記録より前の検査：codex exec を直接起動して5回検査し、指摘 SLACK-01〜08 を受けた（全文は各回のログ。1〜4回目の指摘は直し、5回目で SLACK-06 は解消・SLACK-07 未解消・SLACK-08 新規）。

## 合格基準

1. 解決に成功したら、元のメッセージのスレッドに、対象の問い合わせが分かる返信を出す。押した人だけの返事は送らない。
2. 名前が取れない・伏せ字・同名・同日の場合でも、返信から問い合わせを1件に特定できる（SLACK-07）。
3. bot の投稿が拒否されても、response_url（in_channel・thread_ts）でスレッドに返す経路を試し、それも届かなければ押した本人にだけ知らせる（SLACK-08）。
4. 失敗の理由（権限が無い等）は押した本人にだけ返す。
5. 利用者の入力（問い合わせの名前など）を Slack の書式として解釈させない（SLACK-01）。
6. Slack が受け付けたかの判定は、HTTP の成功と、Web API では ok が真偽値の true のときだけ（SLACK-05・06）。
7. 管理画面の一覧 API は、新しく受付番号（UUID）だけを受け付け、それ以外の入力を増やさない。運営管理者だけが読める。
8. 分岐の網羅率100%の設定を緩めない。テストの削除・skip をしない。

## 確認範囲

origin/main からの差分すべて（src/lib/slack.ts、src/lib/inquiry-slack-actions.ts、src/lib/inquiry-label.ts、src/lib/inquiry-backlog.ts、src/lib/admin-inquiry-list*.ts、src/app/api/admin/inquiries/route.ts、src/app/admin/inquiries/page.tsx と各テスト）。

必須の試験：`npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/inquiry-slack-actions.test.ts src/lib/__tests__/admin-inquiry-list.test.ts src/app/api/admin/inquiries`

実際の Slack・本番には送らないこと。秘密値を出力に書かないこと。

## Claude経由のCodex判定（2026-12-12T00:59:02+09:00・a8b783f1c528）

- 判定（codex-review の台帳）: 不合格
- 検査の種類・モデル・深さ: 最終（refs/remotes/origin/main の先端 66700930f77d5b58026f936df3513c104d2d0015 から）・gpt-6.2-sol・high
- 対象SHA: `a8b783f1c528ba099a8ad67ca3c179f1abe02252`

Codex の最終出力（全文）:

````text
{
  "verdict": "fail",
  "target_sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252",
  "summary": "必須の Jest は7スイート・245件すべて合格しました。追加の独立試験10件のうち5件で基準違反または回帰を再現したため、マージ前検査は不合格です。",
  "scope": "比較元 66700930f77d5b58026f936df3513c104d2d0015 からの全15ファイルの差分を読み、SLACK-01〜08を再検査しました。通常のスレッド返信、同名・同日・伏せ字・名前なしでも識別できる受付番号、投稿拒否時の代替経路、運営管理者限定のUUID検索を模擬応答で確認しました。分岐100%の設定とCIゲートは差分で照合し、テストの削除・skipがないことを確認しました。全体の網羅率は再測定していません。指定Jest、関連回帰試験、追加の模擬試験、型検査、lint、lint:debtを作業フォルダ内で実行しました。実Slack、実DB、外部サービスとの通信はありません。",
  "findings": [
    {
      "id": "SLACK-09",
      "kind": "認証判定",
      "severity": "high",
      "detail": "src/lib/slack.ts:223 の users.info は HTTP ステータスを確認せず、本文の ok が true ならメールアドレスを採用します。HTTP 503 と ok:true の本文を返す模擬応答で、本人確認を打ち切るべきところ、解決RPCが1回呼ばれ、公開スレッドへの投稿まで進みました。合格基準6に違反します。"
    },
    {
      "id": "SLACK-10",
      "kind": "失敗通知",
      "severity": "medium",
      "detail": "src/lib/slack.ts:254,276 は response_url の型を確かめる前に startsWith を呼びます。投稿拒否に加え、受信JSONの response_url が数値だった場合を模擬すると、解決後に TypeError が発生し、既知のチャンネルと利用者への chat.postEphemeral が呼ばれませんでした。SLACK-02・08の代替経路がこの入力で途切れます。"
    },
    {
      "id": "SLACK-11",
      "kind": "失敗通知",
      "severity": "medium",
      "detail": "src/lib/inquiry-slack-actions.ts:202,261 では更新RPCが例外を返すと、押した本人への失敗返信に進みません。模擬RPCを例外終了させると、返信の呼び出しは0件でした。合格基準4の失敗理由を本人に届けられません。"
    },
    {
      "id": "SLACK-12",
      "kind": "画面動作",
      "severity": "medium",
      "detail": "src/app/admin/inquiries/page.tsx:151–155,492–498 では、受付番号リンクで詳細を自動展開する際に返信履歴を取得しません。模擬画面で対象の詳細は開きましたが、返信履歴APIへのリクエストは0件で、返信欄が無効のままでした。いったん閉じて手動で開き直すと取得が始まります。"
    },
    {
      "id": "SLACK-13",
      "kind": "画面動作",
      "severity": "medium",
      "detail": "src/app/admin/inquiries/page.tsx:477 のログインリンクは戻り先から受付番号を落とします。受付番号リンクを開き、一覧APIがセッション切れで401を返す状況を模擬すると、ログイン後の戻り先が通常一覧になり、対象の1件を開けませんでした。"
    }
  ],
  "tests": [
    {
      "command": "npx jest src/lib/__tests__/slack.test.ts src/lib/__tests__/inquiry-slack-actions.test.ts src/lib/__tests__/admin-inquiry-list.test.ts src/app/api/admin/inquiries",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "npx jest --silent src/app/admin/inquiries src/app/api/slack/interactions src/lib/__tests__/inquiry-backlog.test.ts src/__tests__/slack-single-egress.test.ts",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "npx jest --silent --runInBand --testMatch \"<rootDir>/.codex-review/offline-*.test.*\"",
      "result": "fail",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "npx tsc --noEmit",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "npm run lint",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "npm run lint:debt",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "git diff --exit-code 66700930f77d5b58026f936df3513c104d2d0015 a8b783f1c528ba099a8ad67ca3c179f1abe02252 -- jest.config.js .github/workflows/ci.yml package.json package-lock.json",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    },
    {
      "command": "git diff --check 66700930f77d5b58026f936df3513c104d2d0015 a8b783f1c528ba099a8ad67ca3c179f1abe02252",
      "result": "pass",
      "sha": "a8b783f1c528ba099a8ad67ca3c179f1abe02252"
    }
  ]
}
````
