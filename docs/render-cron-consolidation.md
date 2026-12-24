# CareLink Render Cron consolidation

The October and November 2026 consolidations left the 17 canonical job schedules and
GitHub's backup cron workflow unchanged. The December 2026 merge (next section) moves
six schedules by five minutes and updates that backup workflow to match. Endpoints,
authentication, the 300-second request timeout, HTTP success/failure rules and the
health scripts are unchanged throughout. The consolidation runs on Render,
not ChatGPT scheduled tasks.

## Business runner merge (2026-12-20, four services to two)

The three business runners become one. Render charges at least $1 per cron service
per month, so this saves about $2. `carelink-health-check` stays separate: a monitor
must not share a service with what it watches.

| Service after the merge | Runner ticks (UTC) | Jobs |
| --- | --- | --- |
| carelink-webhook-retry | */15 * * * * | all 16 business jobs, filtered by their canonical schedule |
| carelink-health-check | 2,7,12,…,57 * * * * | unchanged |

Render runs at most one instance of a cron service and delays the next run until the
active one finishes (https://render.com/docs/cronjobs). Merging the old ticks as they
were would leave five minutes between ticks, the same as the request timeout, so a slow
09:00 job could delay the 09:05 reminder past its startup window. Six jobs therefore
move five minutes onto a quarter-hour tick (approved by the owner on 2026-12-20):

| Job | JST before | JST after |
| --- | --- | --- |
| booking-reminder (sends only in the 9 o'clock run) | hourly :05 | hourly :00 |
| threads-backfill | hourly :50 | hourly :45 |
| weekly-report | Mon 07:10 | Mon 07:15 |
| hpb-menu-scrape | 02:20 | 02:15 |
| schema-drift-check | 02:40 | 02:45 |
| threads-token-refresh | Wed 14:25 | Wed 14:30 |

Ownership and times both switch at `CARELINK_CRON_MERGE_FROM`, decided by the nominal
slot. While it is absent every service keeps its previous jobs and times, so deploying
the code changes nothing. `CARELINK_CRON_MERGE_UNTIL` switches back the same way.

Both values must be 01:52 UTC, which is 10:52 JST (`YYYY-MM-DDT01:52:00Z`); anything else
is rejected and the run fails without calling a job. That instant is after the day's
reminders, between two slots, and more than three hours before the next daily or weekly
job, so a service whose deploy failed can be repaired before anything once-a-day is due.

While `carelink-booking-reminder` is active it calls `booking-reminder` at :05 even when
merged. Services that hold different values could otherwise each leave 9 o'clock JST to
the other. The extra call cannot send twice (`sent_reminders` has a unique key on booking,
date and kind); it ends when the service no longer exists.

### Rules for both directions

- Set a value at least two hours ahead. Every run logs `merge_from=… merge_until=…`.
  Wait for a run of each of the three services and confirm the two values are identical.
- Never move or remove a value that has been saved, even if a deploy failed: services
  would hold different instants. Redeploy the failed service with the same value instead.
- If a service still differs after the instant, keep repairing that service until 14:00
  JST. From 14:25 JST (Wednesday) or 15:00 JST (other days) a daily or weekly job could be
  without an owner; until the values match, run each such job by hand at its time with
  `node scripts/cron-call.mjs <job>`, after the owner's confirmation. Reminders are covered
  by the guard above.

### Switch procedure (each production step needs the owner's confirmation)

1. Merge the code with `CARELINK_CRON_MERGE_FROM` absent. The Blueprint no longer defines
   `carelink-booking-reminder` and `carelink-daily-summary`; that alone does not stop or
   delete them. Confirm in the logs that all three business services print
   `merge_from=none merge_until=none`. Do not continue while one prints no such line: it
   runs older code, would ignore the switch and run its jobs a second time.
2. Add `CARELINK_CRON_MERGE_FROM` to `carelink-cron-env` and follow the rules above.
3. After the instant, confirm in the logs that `carelink-webhook-retry` prints the moved
   jobs, `carelink-daily-summary` prints `jobs=none`, and `carelink-booking-reminder` prints
   only the :05 guard. Confirm the next 09:00 JST run called `booking-reminder`, and that
   the daily jobs of one full day succeeded.
4. Retire the two services. The plan was to suspend them; on 2026-12-21 the owner chose to
   delete them instead (both deleted about 12:10 JST, after `carelink-webhook-retry` had run
   the moved jobs from 11:00 JST, including `booking-reminder`). Only
   `carelink-webhook-retry` and `carelink-health-check` remain in the Blueprint. Check the
   next invoice for the saving.

### Rollback

The two services were deleted, so they must be recreated first. Every step changes
production and needs the owner's confirmation.

1. Restore their two entries in `render.yaml` from `git show abe6963^1:render.yaml`
   (`carelink-booking-reminder`: `5,50 * * * *`, `node scripts/cron-dispatch.mjs hourly`;
   `carelink-daily-summary`: `0,10,20,25,40 * * * *`, `node scripts/cron-dispatch.mjs
   calendar`; both oregon, `fromGroup: carelink-cron-env`). Keep the drift tests in step,
   merge, then sync the `carelink` Blueprint so Render creates them. They join
   `carelink-cron-env`, so they receive the saved `CARELINK_CRON_MERGE_FROM`.
2. Confirm they print the same `merge_from` as `carelink-webhook-retry`. From here the
   reminder guard is active again.
3. Add `CARELINK_CRON_MERGE_UNTIL` and follow the rules above. Leave
   `CARELINK_CRON_MERGE_FROM` as it is. From the instant the previous owners and times are
   back; earlier slots stay with the merged runner, even when a container starts late.

To merge again later, after the rollback instant has passed, set a new future
`CARELINK_CRON_MERGE_FROM` and clear `CARELINK_CRON_MERGE_UNTIL` in one save, then follow the
rules above. Both the old pair and the new one mean "not merged" until the new instant.

## Services before the merge (2026-11-13 to the switch above)

| Service | Runner ticks (UTC) | Business jobs |
| --- | --- | --- |
| carelink-webhook-retry | */15 * * * * | webhook-retry, flag-reviews, waitlist-notify |
| carelink-booking-reminder | 5,50 * * * * | booking-reminder, threads-backfill |
| carelink-daily-summary | 0,10,20,25,40 * * * * | 11 daily/weekly jobs, filtered by canonical hour and weekday |
| carelink-health-check | 2,7,12,…,57 * * * * (every 5 min) | health probe every tick + cron-heartbeat at its canonical 7,37 slots |

### Monitor merge (2026-11-13)

`carelink-cron-heartbeat` was folded into `carelink-health-check` to reduce the
Render service count. `MONITOR_RUNNER` in `src/lib/cron-dispatch.mjs` is the single
source: the runner ticks are `*/5` shifted by two minutes so both canonical
heartbeat minutes (7, 37) are ticks; the heartbeat business schedule in
`cron-jobs.data.json` is unchanged. The health probe and the heartbeat run
independently in one run, and either failure makes the Render run fail. The
monitors stay separate from the three business runners they watch. After the
Blueprint sync, delete the old `carelink-cron-heartbeat` service (it is no longer
defined, so the Blueprint will not recreate it; until deleted it only sends a
duplicate, harmless heartbeat).

Runner ticks do not change business schedules. All jobs due at a tick start
concurrently; a failure cannot block another due job, and any failure makes the
Render run fail. There are no new automatic retries. The runner logs job names,
nominal UTC slot and HTTP status, never response bodies or credentials. Individual
API cron logs and monitoring job IDs remain intact. The minimum interval between
active slots within each consolidated group is 15 minutes (calendar: 20 minutes),
longer than the five-minute request timeout. Startup delay is attributed to the
tick that launched the container within a per-runner window of
`min(MAX_STARTUP_DELAY_MS (10 minutes), shortest gap between that runner's
ticks)` (`startupWindowMs` in `src/lib/cron-dispatch.mjs`): quarter-hour and
hourly tolerate up to 10 minutes, calendar and the monitor runner up to 5
minutes. Because the window never exceeds the tick gap, the latest tick inside
it is always the launching tick, so a delayed run executes its own slot's jobs
(never `jobs=none` from the next tick) and no slot is resolved by two
containers. A start later than the window does not execute anything; it logs
`[cron-dispatch] MISSED <group> slot=<nominal UTC> delay=<s> jobs=<due jobs>`
and fails the Render run, so the lost slot is named in the alert. A delay of a
full tick gap or more is indistinguishable from the next on-time tick without
shared state; the `/api/health` cron-freshness check (`cron_logs`) is the
backstop for that case. As with the previous Render crons, platform scheduling
and container startup can delay wall-clock execution within the nominal minute.

## Coordinated production cutover

1. Deploy this revision while `CARELINK_CRON_DISPATCH_FROM` is absent. The
   dispatcher invokes only its original legacy job on that job's original slot;
   additional runner ticks are no-ops. Legacy single-job services remain active.
2. Confirm Blueprint sync changed the three retained runner commands/schedules,
   preserved both monitors and existing environment-group links, and created no
   new service. Removing definitions does not by itself prove old services stopped.
3. Confirm all 18 services have successfully built the new revision, including
   the 13 removed definitions. Those legacy services must contain the retirement
   guard before activation. Do not activate while any old code remains deployed.
4. Add `CARELINK_CRON_DISPATCH_FROM` to existing `carelink-cron-env` as an explicit
   future UTC minute (`YYYY-MM-DDTHH:mm:00Z`). Choose a minute that is not any old
   or new cron tick, allowing all linked deployments to finish first. Confirm the
   value has propagated to all 18 linked services before this instant. Ownership is based on the nominal scheduled slot on both owners, including
   delayed pre-cutover starts. Slots before the instant belong to legacy; slots
   at or after it belong to the dispatcher. Old single-job scripts skip only
   dispatcher-owned slots.
5. Observe scheduled executions, including a multi-job quarter-hour tick, an
   hourly job, a calendar runner, and both monitors. Do not manually trigger
   production side effects to simulate a future weekly/daily time. Tests cover
   the full week; calendar runs with no due jobs should log `jobs=none` and exit 0.
6. Suspend the 13 retired services, preserving their configuration for rollback.
   Verify 5 active CareLink crons and 13 suspended; disable their auto-deploys if
   necessary to avoid building unused legacy runners. Record revision, cutover,
   service IDs, scheduled log evidence and CI versus local verification separately.

The monthly minimum changes from $18 to $5 (a $13 reduction before any active-time
overage). Actual invoices depend on active runtime and prorating. Keep the five
service build filters to avoid rebuilding runners on unrelated application edits.

## Rollback

Do not simply remove the activation value while retired services are suspended:
that would stop their business jobs. First resume the 13 retired services with
the retirement guard still active, restore their auto-deploy settings if changed,
and verify all 18 use the same activation value. Move the activation value to a
future UTC instant on all services; this restores legacy ownership while it is
in the future. The three expanded runners then run only their original jobs.
Restore the previous Blueprint schedules and start commands once legacy ownership
is verified. Coordinate the change outside due ticks and verify the next slots.

## Validation

- Every minute of eight days, all weekdays, UTC day rollover and leap-day cases.
- Exact coverage of all registry jobs, runner schedules, and unchanged backup cron.
- Real Node executable fixtures intercept every HTTP call (no production secrets).
- Concurrent peer completion on HTTP/network failure; failure exit status and safe logs.
- Preparation mode, activation boundary, retired-service no-op and manual invocation.
- Admin schedule export retains job IDs, business UTC/JST times and runner mappings.
- Current Render Blueprint JSON Schema validation, lint/typecheck and full coverage gate.

## Production cutover record (read-only check, 2026-10-20 JST)

Read from the Render dashboard of workspace `jimuin` by the owner; no setting was changed.

- Active CareLink crons: exactly the five retained services, each with a successful latest run.
- Suspended by owner about one day earlier: exactly the 13 retired services (not deleted, rollback possible).
- `carelink-cron-env` has `CARELINK_CRON_DISPATCH_FROM=2026-10-19T05:57:00Z`.
- `carelink-daily-summary`: Blueprint managed, command `node scripts/cron-dispatch.mjs calendar`,
  schedule `0,10,20,25,40 * * * *`, deployed main `d9e56ce` (after PR734 `c33a53a`).
- Its 2026-10-20T06:00Z run logged `jobs=daily-summary` and `daily-summary 成功: HTTP 200`;
  06:40, 08:20 and 08:25 logged `jobs=none` as expected.

Steps 1-4 and 6 are confirmed. Step 5 is only partly confirmed: no run of a job that moved
from a retired service (for example `waitlist-notify` or `flag-reviews` on
`carelink-webhook-retry`) has been read yet. The agent's in-app browser blocks every
dashboard.render.com subresource (`ERR_BLOCKED_BY_CLIENT`) and no Render API key or Chrome
extension was available, so this remains unverified rather than assumed.

## CLAUDE.md から移した観測記録（2026-12-04・逐語）

CLAUDE.md の行数を保つため、「cron の現状を確認する際の注意」の節にあった次の観測記録をここへ移した。

【2026年8月12日時点の実態（GitHub API `GET /repos/jimuin0/carelink/actions/workflows` で確認）】
- 実働しているのは【Render のみ】。根拠＝(a) pg_cron 撤去後も cron_logs が SSOT どおりの間隔で記録され続けている（webhook-retry 15分毎・cron-heartbeat 30分毎＝毎時07分/37分・flag-reviews 毎時）、(b) 下記のとおり GitHub Actions 側は無効化されていて発火し得ない。
- 🔴 **`cron.yml` / `health-monitor.yml` / `deploy-watch.yml` は GitHub 上で `state: disabled_manually`＝発火しない**（無効化日時は workflow の `updated_at`：health-monitor と deploy-watch が 2026年7月25日、cron.yml が 2026年7月29日）。**ファイルが `.github/workflows/` に在ることを「保険が効いている」と読まないこと。** 3本とも Render 側に等価物があるため運用の穴は無い（2026年8月12日時点。現在は統合 dispatcher 3サービスが cron 全件を起動し、`carelink-health-check` が外形監視を担う）。再び保険として使いたい場合は、ファイルを足すのではなく GitHub の Actions 画面で **Enable workflow** する必要がある。
- health-monitor.yml の Render 代替は `carelink-health-check`（`scripts/health-check.mjs`・5分毎）。
