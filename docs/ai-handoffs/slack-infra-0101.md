2027-01-01 本人承認。Carelink codex/slack-infra-0101、開始元920c0d0d。Render監視とCloudflare配信の共通処理 tools/cloudflare/slack-thread.mjs と同名試験を変更。通知専用は既存親のみ。未指定は既定、空・不正・別親は送信ゼロ、Slack拒否・非JSON・通信異常は再送ゼロ。別チャンネルは従来通り。実送信せず模擬検査、全CIと独立検査後に反映。DB・時刻変更なし。
必須の試験：`node --test tools/cloudflare/slack-thread.test.mjs`
外部送信先を変更するため独立検査必須。Render scripts/health-check.mjs と tools/cloudflare/notify-slack.mjs を模擬通信で起動し40通り合格。検査では実送信・実DB起動をしない。
