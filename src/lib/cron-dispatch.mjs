// Business schedules remain in cron-jobs.data.json. These are runner wake-ups,
// not replacement business schedules. Render never overlaps two runs of one
// service: it delays the next run until the active one finishes. Keep >=15
// minutes between ticks so the five-minute request timeout cannot delay peers.
//
// 2026-12-20: the three business runners were merged into one (quarter-hour).
// `beforeMerge` is what this runner owns until CARELINK_CRON_MERGE_FROM.
export const DISPATCH_GROUPS = [
  { name: 'quarter-hour', service: 'carelink-webhook-retry', schedule: '*/15 * * * *', legacy: 'webhook-retry',
    beforeMerge: ['webhook-retry', 'flag-reviews', 'waitlist-notify'],
    jobs: ['webhook-retry', 'flag-reviews', 'waitlist-notify', 'booking-reminder', 'threads-backfill',
      'daily-summary', 'customer-segment', 'review-request', 'sync-google-ratings',
      'onboarding-followup', 'birthday-coupon', 'favorites-digest', 'weekly-report',
      'hpb-menu-scrape', 'schema-drift-check', 'threads-token-refresh'] },
];

// Runners retired by the merge. Until CARELINK_CRON_MERGE_FROM, and again from
// CARELINK_CRON_MERGE_UNTIL (rollback, normally absent), they own their jobs at
// the previous times. In between they own only `jobs`, also at the previous times.
// booking-reminder stays there as a guard: whatever values the services hold, the
// 9:05 JST run still happens while this service is active, so a failed deploy can
// never leave the day without reminders. The second call cannot send twice: the
// route claims each (booking, date, kind) through a unique key.
// Keep both until their Render services are suspended and rollback is not needed.
export const MERGED_RUNNERS = [
  { name: 'hourly', service: 'carelink-booking-reminder', schedule: '5,50 * * * *', legacy: 'booking-reminder',
    beforeMerge: ['booking-reminder', 'threads-backfill'], jobs: ['booking-reminder'] },
  { name: 'calendar', service: 'carelink-daily-summary', schedule: '0,10,20,25,40 * * * *', legacy: 'daily-summary',
    beforeMerge: ['daily-summary', 'customer-segment', 'review-request', 'sync-google-ratings',
      'onboarding-followup', 'birthday-coupon', 'favorites-digest', 'weekly-report',
      'hpb-menu-scrape', 'schema-drift-check', 'threads-token-refresh'], jobs: [] },
];

// Times (UTC) used before the merge by the six jobs whose business time moved
// five minutes onto a quarter-hour tick (approved by the owner, 2026-12-20).
export const SCHEDULES_BEFORE_MERGE = {
  'booking-reminder': '5 * * * *',
  'threads-backfill': '50 * * * *',
  'weekly-report': '10 22 * * 0',
  'hpb-menu-scrape': '20 17 * * *',
  'schema-drift-check': '40 17 * * *',
  'threads-token-refresh': '25 5 * * 3',
};

// Both monitors run on one Render service (carelink-health-check). The health
// probe runs on every tick; cron-heartbeat keeps its canonical 7,37 business
// slots. Ticks are offset by two minutes so both heartbeat minutes are ticks.
// Monitors stay separate from the business runners they watch.
export const MONITOR_RUNNER = {
  service: 'carelink-health-check',
  schedule: '2,7,12,17,22,27,32,37,42,47,52,57 * * * *',
  jobs: ['cron-heartbeat'],
};

// Deliberately support only the registry's reviewed UTC syntax; fail closed
// instead of silently interpreting future calendar/range extensions incorrectly.
export function matchesSchedule(schedule, date) {
  const fields = schedule.split(' ');
  if (fields.length !== 5 || fields[2] !== '*' || fields[3] !== '*' || !Number.isFinite(date.getTime())) {
    throw new Error('Unsupported UTC schedule');
  }
  const values = [date.getUTCMinutes(), date.getUTCHours(), 0, 0, date.getUTCDay()];
  return fields.map((field, i) => {
    if (field === '*') return true;
    if (i === 0 && /^\*\/[1-9]\d*$/.test(field) && Number(field.slice(2)) <= 59) {
      return values[i] % Number(field.slice(2)) === 0;
    }
    const max = [59, 23, 0, 0, 6][i];
    if (!/^\d+(,\d+)*$/.test(field) || field.split(',').some(n => Number(n) > max)) {
      throw new Error('Unsupported UTC schedule');
    }
    return field.split(',').map(Number).includes(values[i]);
  }).every(Boolean);
}

export function cutoverTime(value, name = 'CARELINK_CRON_DISPATCH_FROM') {
  if (!value) return Infinity; // Preparation deploy preserves the previous owners.
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00Z$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(Date.parse(value)).toISOString().replace('.000Z', 'Z') !== value) {
    throw new Error(`Invalid ${name}`);
  }
  return Date.parse(value);
}

// The switch and the rollback are allowed only at 01:52 UTC (10:52 JST).
// - Minute 52 is after every previous and new slot of the hour and before the next
//   hour, so no job falls between its previous and new time.
// - 10:52 JST is after the day's reminders and more than three hours before the next
//   daily or weekly job, which leaves time to repair a service whose deploy failed.
// Anything else fails closed. Both instants are values every service knows in
// advance; removing or moving one takes effect service by service, so never do it.
export const SWITCH_UTC = '01:52';
export function mergeTime(value, name = 'CARELINK_CRON_MERGE_FROM') {
  const at = cutoverTime(value, name);
  if (at !== Infinity && new Date(at).toISOString().slice(11, 16) !== SWITCH_UTC) {
    throw new Error(`Invalid ${name}`);
  }
  return at;
}

// Upper bound on Render startup delay that is still attributed to the tick
// that launched the container. The effective window per runner is
// min(MAX_STARTUP_DELAY_MS, shortest gap between its ticks), so the latest tick
// inside the window is always the launching tick: one slot is never resolved
// by two containers (no double run) and a delayed run never adopts the next
// tick's jobs. A start later than the window is reported as a missed slot.
export const MAX_STARTUP_DELAY_MS = 10 * 60_000;

export class MissedSlotError extends Error {
  constructor(slot, delayMs) {
    super('Runner started after its startup-delay window');
    this.name = 'MissedSlotError';
    this.slot = slot;
    this.delayMs = delayMs;
  }
}

const gapCache = new Map();
// Shortest interval between consecutive ticks (UTC). Every supported schedule
// ticks at least weekly, so two weeks always yield a finite gap.
export function minTickGapMs(schedule) {
  if (gapCache.has(schedule)) return gapCache.get(schedule);
  const start = Date.UTC(2026, 9, 18); // two full weeks: weekly ticks pair up
  let prev = null;
  let gap = Infinity;
  for (let n = 0; n < 15 * 24 * 60; n++) {
    const t = start + n * 60_000;
    if (!matchesSchedule(schedule, new Date(t))) continue;
    if (prev !== null) gap = Math.min(gap, t - prev);
    prev = t;
  }
  gapCache.set(schedule, gap);
  return gap;
}

export function startupWindowMs(schedule) {
  return Math.min(MAX_STARTUP_DELAY_MS, minTickGapMs(schedule));
}

function scheduledSlot(schedule, now) {
  const window = startupWindowMs(schedule);
  let slot = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  while (!matchesSchedule(schedule, slot)) {
    slot = new Date(slot.getTime() - 60_000);
  }
  const delay = now.getTime() - slot.getTime();
  if (delay >= window) throw new MissedSlotError(slot, delay);
  return slot;
}

function registryJob(name, jobs, beforeMerge) {
  const job = jobs.find(j => j.name === name);
  if (!job) throw new Error('Missing cron registry job');
  return { name, schedule: (beforeMerge && SCHEDULES_BEFORE_MERGE[name]) || job.schedule };
}

function findGroup(groupName) {
  const group = [...DISPATCH_GROUPS, ...MERGED_RUNNERS].find(g => g.name === groupName);
  if (!group) throw new Error('Unknown dispatch group');
  return group;
}

// Jobs a runner owns at a slot, decided only by the nominal slot so that every
// service agrees on the owner even when a container starts late.
function dueJobs(group, jobs, slot, cutover, merge, until) {
  const at = slot.getTime();
  const merged = at >= cutover && at >= merge && at < until;
  const names = at < cutover ? [group.legacy] : merged ? group.jobs : group.beforeMerge;
  const previousTimes = !merged || MERGED_RUNNERS.includes(group);
  return names.map(name => registryJob(name, jobs, previousTimes))
    .filter(job => matchesSchedule(job.schedule, slot)).map(job => job.name);
}

export function retiredLegacyJob(name, jobs, cutover, now) {
  if (!Number.isFinite(cutover) || !DISPATCH_GROUPS.some(group => group.jobs.includes(name))) return false;
  const job = registryJob(name, jobs, true); // Legacy services keep the previous times.
  // A delayed pre-cutover run still belongs to the legacy owner, even if its
  // container starts after the wall-clock cutover. Both owners use the slot.
  return scheduledSlot(job.schedule, now).getTime() >= cutover;
}

export function dispatchPlan(groupName, jobs, now, cutover, merge = Infinity, until = Infinity) {
  const group = findGroup(groupName);
  // Render starts containers some time after the scheduled minute. Resolve the
  // latest runner tick inside the startup window, including day rollover.
  const slot = scheduledSlot(group.schedule, now);
  return { slot: slot.toISOString(), jobs: dueJobs(group, jobs, slot, cutover, merge, until) };
}

// Jobs that were due at a slot the runner could not claim (for the alert log).
export function missedJobs(groupName, jobs, slot, cutover, merge = Infinity, until = Infinity) {
  return dueJobs(findGroup(groupName), jobs, slot, cutover, merge, until);
}

export function monitorPlan(jobs, now) {
  const slot = scheduledSlot(MONITOR_RUNNER.schedule, now);
  const selected = MONITOR_RUNNER.jobs.map(name => registryJob(name, jobs, false))
    .filter(job => matchesSchedule(job.schedule, slot));
  return { slot: slot.toISOString(), jobs: selected.map(job => job.name) };
}
