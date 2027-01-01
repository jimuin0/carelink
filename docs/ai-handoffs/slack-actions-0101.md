2027-01-01 本人承認。Carelink codex/slack-actions-0101、main babcd0b9、監視配信76234723に .github/workflows/{mutation-l4,deploy-watch}.yml と模擬試験を追加。通知専用は既存親のみ、GitHub変数未設定（空文字）は既定、空白・不正・別親は送信なし。拒否・通信異常は再送なし。他宛先と稼働設定を維持。実送信なし。
必須の試験：`python3 -B tools/cloudflare/test_slack_actions.py`
全件CIと隔離VMを維持。本人指示により今回の4経路の独立検査のみ省略、照合値はPR本文に記録。
