import { DISPATCH_GROUPS, MERGED_RUNNERS, SCHEDULES_BEFORE_MERGE, SWITCH_UTC, mergeTime, MONITOR_RUNNER, matchesSchedule, cutoverTime, retiredLegacyJob, dispatchPlan, monitorPlan,
  MAX_STARTUP_DELAY_MS, MissedSlotError, minTickGapMs, startupWindowMs, missedJobs } from '../cron-dispatch.mjs';
import jobs from '../cron-jobs.data.json';

test('UTC minute offsets, weekdays, midnight and leap days remain exact', () => {
  expect(matchesSchedule('7,37 * * * *', new Date('2028-02-29T23:37:59Z'))).toBe(true);
  expect(matchesSchedule('7,37 * * * *', new Date('2028-02-29T23:38:00Z'))).toBe(false);
  expect(matchesSchedule('*/15 * * * *', new Date('2026-10-19T00:45:00Z'))).toBe(true);
  expect(matchesSchedule('0 15 * * 1', new Date('2026-10-19T15:00:00Z'))).toBe(true);
  expect(matchesSchedule('0 15 * * 1', new Date('2026-10-20T15:00:00Z'))).toBe(false);
});
test.each(['* * *', '0 0 1 * *', '0 0 * 1 *', '60 * * * *', '0 24 * * *',
  '0 0 * * 7', '*/0 * * * *', '*/60 * * * *', '1-5 * * * *', '0 0 * * mon'])(
  'new/unreviewed syntax fails closed: %s', schedule => {
    expect(() => matchesSchedule(schedule, new Date())).toThrow();
  },
);
test('invalid dates and cutover values cannot silently activate runners', () => {
  expect(() => matchesSchedule('* * * * *', new Date(NaN))).toThrow();
  expect(cutoverTime(undefined)).toBe(Infinity);
  expect(cutoverTime('')).toBe(Infinity);
  expect(cutoverTime('2026-10-19T06:12:00Z')).toBe(Date.parse('2026-10-19T06:12:00Z'));
  expect(() => cutoverTime('tomorrow')).toThrow();
  expect(() => cutoverTime('2026-02-30T06:12:00Z')).toThrow();
  expect(() => cutoverTime('2026-10-19T24:00:00Z')).toThrow();
  expect(() => cutoverTime('2026-99-99T99:99:00Z')).toThrow();
});
test('preparation preserves legacy ownership; activation disables only consolidated legacy jobs', () => {
  const at = new Date('2026-10-19T06:00:00Z');
  expect(retiredLegacyJob('webhook-retry', jobs, Infinity, at)).toBe(false);
  expect(retiredLegacyJob('webhook-retry', jobs, at.getTime(), at)).toBe(true);
  expect(retiredLegacyJob('cron-heartbeat', jobs, 0, at)).toBe(false);
  expect(retiredLegacyJob('health-check', jobs, 0, at)).toBe(false);
  expect(retiredLegacyJob('unknown', jobs, 0, at)).toBe(false);
});
test('parallel peers are selected only at their own UTC schedule', () => {
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-10-19T06:00:35Z'), 0).jobs)
    .toEqual(['webhook-retry', 'flag-reviews']);
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-10-19T06:30:25Z'), 0).jobs)
    .toEqual(['webhook-retry', 'waitlist-notify']);
  expect(dispatchPlan('calendar', jobs, new Date('2026-10-21T05:25:20Z'), 0).jobs)
    .toEqual(['threads-token-refresh']);
  expect(dispatchPlan('calendar', jobs, new Date('2026-10-19T05:25:20Z'), 0).jobs).toEqual([]);
});
test('startup delay resolves the intended tick and fails on excessive delay', () => {
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-10-20T00:01:20Z'), 0).slot)
    .toBe('2026-10-20T00:00:00.000Z');
  expect(dispatchPlan('hourly', jobs, new Date('2026-10-19T06:06:30Z'), 0).jobs).toEqual(['booking-reminder']);
  // hourly ticks are >=15 minutes apart, so a 5-minute delay still owns 06:05.
  expect(dispatchPlan('hourly', jobs, new Date('2026-10-19T06:10:00Z'), 0).slot).toBe('2026-10-19T06:05:00.000Z');
  expect(() => dispatchPlan('hourly', jobs, new Date('2026-10-19T06:04:00Z'), 0)).toThrow();
  expect(() => dispatchPlan('unknown', jobs, new Date(), 0)).toThrow();
  expect(() => dispatchPlan('hourly', [], new Date('2026-10-19T06:05:00Z'), 0)).toThrow();
});
test('before activation an expanded runner invokes only its original job at its original time', () => {
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-10-19T06:00:20Z'), Infinity).jobs).toEqual(['webhook-retry']);
  expect(dispatchPlan('hourly', jobs, new Date('2026-10-19T06:50:20Z'), Infinity).jobs).toEqual([]);
  expect(dispatchPlan('calendar', jobs, new Date('2026-10-19T17:20:20Z'), Infinity).jobs).toEqual([]);
});
test('exhaustive 8-day schedule equivalence includes all weekdays and every minute', () => {
  const start = Date.parse('2026-10-18T00:00:00Z');
  const groups = DISPATCH_GROUPS as {name: string; schedule: string; jobs: string[]}[];
  for (let n = 0; n < 8 * 24 * 60; n++) {
    const date = new Date(start + n * 60_000);
    for (const group of groups) {
      const expected = jobs.filter(j => group.jobs.includes(j.name) && matchesSchedule(j.schedule, date)).map(j => j.name).sort();
      const actual = matchesSchedule(group.schedule, date) ? dispatchPlan(group.name, jobs, date, 0, 0).jobs.sort() : [];
      expect(actual).toEqual(expected);
    }
  }
}, 20000);

test('delayed runs on both sides of cutover have exactly one nominal-slot owner', () => {
  const cutover = Date.parse('2026-10-18T22:12:00Z');
  const delayed = new Date('2026-10-18T22:13:00Z');
  expect(retiredLegacyJob('weekly-report', jobs, cutover, delayed)).toBe(false);
  expect(dispatchPlan('calendar', jobs, delayed, cutover).jobs).not.toContain('weekly-report');
  const next = new Date('2026-10-18T22:16:00Z');
  expect(retiredLegacyJob('webhook-retry', jobs, cutover, next)).toBe(true);
  expect(dispatchPlan('quarter-hour', jobs, next, cutover).jobs).toContain('webhook-retry');
  expect(() => retiredLegacyJob('weekly-report', [], cutover, delayed)).toThrow();
  expect(retiredLegacyJob('weekly-report', jobs, cutover, new Date('2026-10-18T22:16:00Z'))).toBe(false);
  expect(() => retiredLegacyJob('weekly-report', jobs, cutover, new Date('2026-10-18T22:20:00Z'))).toThrow(MissedSlotError);
});

test('monitor runner runs cron-heartbeat only at its canonical 7,37 slots', () => {
  expect(monitorPlan(jobs, new Date('2026-10-19T06:07:25Z'))).toEqual({slot: '2026-10-19T06:07:00.000Z', jobs: ['cron-heartbeat']});
  expect(monitorPlan(jobs, new Date('2026-10-19T06:37:40Z')).jobs).toEqual(['cron-heartbeat']);
  expect(monitorPlan(jobs, new Date('2026-10-19T06:02:10Z'))).toEqual({slot: '2026-10-19T06:02:00.000Z', jobs: []});
  // Startup delay resolves to the latest tick, including across the hour.
  expect(monitorPlan(jobs, new Date('2026-10-19T06:11:59Z')).jobs).toEqual(['cron-heartbeat']);
  expect(monitorPlan(jobs, new Date('2026-10-19T07:01:30Z')).slot).toBe('2026-10-19T06:57:00.000Z');
  expect(() => monitorPlan([], new Date('2026-10-19T06:07:00Z'))).toThrow('Missing cron registry job');
});
test('monitor ticks contain every heartbeat slot and keep a five-minute health cadence', () => {
  const heartbeat = jobs.find(j => j.name === 'cron-heartbeat')!;
  const start = Date.parse('2026-10-18T00:00:00Z');
  let ticks = 0;
  for (let n = 0; n < 24 * 60; n++) {
    const date = new Date(start + n * 60_000);
    if (matchesSchedule(heartbeat.schedule, date)) expect(matchesSchedule(MONITOR_RUNNER.schedule, date)).toBe(true);
    if (matchesSchedule(MONITOR_RUNNER.schedule, date)) {
      ticks++;
      expect(monitorPlan(jobs, date).jobs).toEqual(matchesSchedule(heartbeat.schedule, date) ? ['cron-heartbeat'] : []);
    }
  }
  expect(ticks).toBe(24 * 12);
  // The monitors stay apart from the business runners they watch.
  for (const group of DISPATCH_GROUPS as {jobs: string[]; service: string}[]) {
    expect(group.jobs).not.toContain('cron-heartbeat');
    expect(group.service).not.toBe(MONITOR_RUNNER.service);
  }
});

test('startup window is min(MAX_STARTUP_DELAY_MS, shortest tick gap) for every runner', () => {
  expect(MAX_STARTUP_DELAY_MS).toBe(10 * 60_000);
  expect(minTickGapMs('*/15 * * * *')).toBe(15 * 60_000);
  expect(minTickGapMs('0,10,20,25,40 * * * *')).toBe(5 * 60_000);
  expect(minTickGapMs('0 15 * * 1')).toBe(7 * 24 * 60 * 60_000);
  expect(minTickGapMs('0 15 * * 1')).toBe(7 * 24 * 60 * 60_000); // cached
  expect(startupWindowMs('*/15 * * * *')).toBe(MAX_STARTUP_DELAY_MS);
  expect(startupWindowMs('0,10,20,25,40 * * * *')).toBe(5 * 60_000);
  for (const s of [...(DISPATCH_GROUPS as {schedule: string}[]).map(g => g.schedule), MONITOR_RUNNER.schedule]) {
    // Uniqueness: no later tick can fall inside the window of an earlier tick.
    expect(startupWindowMs(s)).toBeLessThanOrEqual(minTickGapMs(s));
  }
});
test('every delay inside the window runs the launching slot exactly once (no adoption of the next tick)', () => {
  for (const group of DISPATCH_GROUPS as {name: string; schedule: string}[]) {
    const window = startupWindowMs(group.schedule);
    const start = Date.parse('2026-10-19T00:00:00Z');
    const owners = new Map<string, number>();
    for (let n = 0; n < 24 * 60; n++) {
      const tick = start + n * 60_000;
      if (!matchesSchedule(group.schedule, new Date(tick))) continue;
      for (const delay of [0, 59_000, window - 1000]) {
        const plan = dispatchPlan(group.name, jobs, new Date(tick + delay), 0);
        expect(plan.slot).toBe(new Date(tick).toISOString());
      }
      owners.set(new Date(tick).toISOString(), (owners.get(new Date(tick).toISOString()) || 0) + 1);
    }
    for (const count of owners.values()) expect(count).toBe(1);
  }
});
test('the delayed quarter-hour run keeps its own jobs instead of resolving to none', () => {
  // 06:00 (webhook-retry, flag-reviews) delayed by 8 minutes.
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-10-19T06:08:30Z'), 0))
    .toEqual({slot: '2026-10-19T06:00:00.000Z', jobs: ['webhook-retry', 'flag-reviews']});
});
test('a start beyond the window raises MissedSlotError with the lost slot and its jobs', () => {
  let error: MissedSlotError | undefined;
  try { dispatchPlan('quarter-hour', jobs, new Date('2026-10-19T06:11:00Z'), 0); } catch (e) { error = e as MissedSlotError; }
  expect(error).toBeInstanceOf(MissedSlotError);
  expect(error!.slot.toISOString()).toBe('2026-10-19T06:00:00.000Z');
  expect(error!.delayMs).toBe(11 * 60_000);
  expect(missedJobs('quarter-hour', jobs, error!.slot, 0)).toEqual(['webhook-retry', 'flag-reviews']);
  expect(missedJobs('quarter-hour', jobs, error!.slot, Infinity)).toEqual(['webhook-retry']);
  expect(() => missedJobs('unknown', jobs, error!.slot, 0)).toThrow('Unknown dispatch group');
});

// --- 2026-12-20: three business runners merged into one ---
type Runner = {name: string; service: string; schedule: string; beforeMerge: string[]; jobs: string[]};
const runners = [...DISPATCH_GROUPS, ...MERGED_RUNNERS] as Runner[];
const merged = DISPATCH_GROUPS[0] as Runner;
const newSchedule = (name: string) => jobs.find(j => j.name === name)!.schedule;
const oldSchedules = SCHEDULES_BEFORE_MERGE as Record<string, string>;
const oldSchedule = (name: string) => oldSchedules[name] ?? newSchedule(name);

test('the merged runner covers every business job and every job sits on one of its ticks', () => {
  expect(DISPATCH_GROUPS).toHaveLength(1);
  expect((MERGED_RUNNERS as Runner[]).flatMap(r => r.jobs)).toEqual(['booking-reminder']); // guard
  const before = runners.flatMap(r => r.beforeMerge).sort();
  expect(before).toEqual([...merged.jobs].sort());
  expect(new Set(before).size).toBe(before.length);
  // Render delays a run while the previous one is active, so ticks stay >= 15 minutes apart.
  expect(minTickGapMs(merged.schedule)).toBe(15 * 60_000);
  for (const name of merged.jobs) {
    const minute = newSchedule(name).split(' ')[0];
    if (minute !== '*/15') expect([0, 15, 30, 45]).toContain(Number(minute));
  }
});
test('moved jobs shift by exactly five minutes and keep their hour and weekday', () => {
  expect(Object.keys(oldSchedules).sort()).toEqual(['booking-reminder', 'hpb-menu-scrape', 'schema-drift-check',
    'threads-backfill', 'threads-token-refresh', 'weekly-report']);
  for (const [name, old] of Object.entries(oldSchedules)) {
    const [oldMinute, ...oldRest] = old.split(' ');
    const [minute, ...rest] = newSchedule(name).split(' ');
    expect(rest).toEqual(oldRest);
    expect(Math.abs(Number(minute) - Number(oldMinute))).toBe(5);
  }
});
test.each(['CARELINK_CRON_MERGE_FROM', 'CARELINK_CRON_MERGE_UNTIL'])('%s is inactive when absent and accepts only 10:52 JST', name => {
  expect(mergeTime(undefined, name)).toBe(Infinity);
  expect(mergeTime('', name)).toBe(Infinity);
  expect(mergeTime('2026-12-21T01:52:00Z', name)).toBe(Date.parse('2026-12-21T01:52:00Z'));
  for (const value of ['2026-12-21T01:47:00Z', '2026-12-20T23:52:00Z', '2026-12-21T05:52:00Z', 'tomorrow']) {
    expect(() => mergeTime(value, name)).toThrow(`Invalid ${name}`);
  }
});
test('the switch instant is clear of every slot and leaves three hours before the next daily or weekly job', () => {
  expect(SWITCH_UTC).toBe('01:52');
  expect(() => mergeTime('2026-12-21T02:52:00Z')).toThrow('Invalid CARELINK_CRON_MERGE_FROM');
  for (let day = 0; day < 7; day++) {
    const at = Date.parse(`2026-12-${20 + day}T${SWITCH_UTC}:00Z`);
    for (const name of merged.jobs) {
      for (const schedule of [oldSchedule(name), newSchedule(name)]) {
        const [minute, hour] = schedule.split(' ');
        if (minute !== '*/15') expect(Number(minute)).toBeLessThan(52);
        if (hour === '*') continue;
        for (let t = at; t < at + 3 * 3_600_000; t += 60_000) expect(matchesSchedule(schedule, new Date(t))).toBe(false);
      }
    }
  }
});
test('before the merge instant all three runners keep the previous jobs and times', () => {
  const start = Date.parse('2026-12-20T00:00:00Z');
  for (let n = 0; n < 8 * 24 * 60; n++) {
    const date = new Date(start + n * 60_000);
    for (const runner of runners) {
      const expected = runner.beforeMerge.filter(name => matchesSchedule(oldSchedule(name), date)).sort();
      const actual = matchesSchedule(runner.schedule, date) ? dispatchPlan(runner.name, jobs, date, 0).jobs.sort() : [];
      expect(actual).toEqual(expected);
    }
  }
}, 20000);
/** Which runs each job gets when every service holds its own [from, until] pair. */
type Values = Record<string, [number, number]>;
function callsBetween(from: number, to: number, values: Values) {
  const calls = new Map<string, number[]>();
  for (let t = from; t < to; t += 60_000) {
    for (const runner of runners) {
      if (!matchesSchedule(runner.schedule, new Date(t))) continue;
      const [start, end] = values[runner.name];
      const owned = dispatchPlan(runner.name, jobs, new Date(t), 0, start, end).jobs;
      // A late container never changes the owner.
      const late = new Date(t + startupWindowMs(runner.schedule) - 1000);
      expect(dispatchPlan(runner.name, jobs, late, 0, start, end).jobs).toEqual(owned);
      for (const name of owned) calls.set(name, [...(calls.get(name) || []), t]);
    }
  }
  return calls;
}
const all = (pair: [number, number]): Values => ({'quarter-hour': pair, hourly: pair, calendar: pair});
const HOUR = 3_600_000;
// One instant per weekday, 2026-12-20 being a Sunday.
const instants = [0, 1, 2, 3, 4, 5, 6].map(d => Date.parse(`2026-12-${20 + d}T${SWITCH_UTC}:00Z`));

test.each(['switch', 'rollback'])('across a %s every job runs exactly as often as before on any weekday', kind => {
  for (const at of instants) {
    const values = all(kind === 'switch' ? [at, Infinity] : [at - 7 * 24 * HOUR, at]);
    const [from, to] = [at - 24 * HOUR, at + 24 * HOUR];
    const calls = callsBetween(from, to, values);
    for (const name of merged.jobs) {
      let expected = 0;
      for (let t = from; t < to; t += 60_000) if (matchesSchedule(oldSchedule(name), new Date(t))) expected++;
      const got = calls.get(name) || [];
      // The retired reminder runner keeps its guard call at :05 while merged.
      const guards = name === 'booking-reminder' ? 24 : 0;
      expect([name, got.length]).toEqual([name, expected + guards]);
    }
  }
}, 60000);
test('services that receive a value late agree with the others until the instant', () => {
  for (const at of instants.slice(0, 2)) {
    const merge = at - 7 * 24 * HOUR;
    for (const [known, unknown] of [[[at, Infinity], [Infinity, Infinity]], [[merge, at], [merge, Infinity]]] as [number, number][][]) {
      const reference = callsBetween(at - 24 * HOUR, at, all(unknown));
      for (const stale of ['quarter-hour', 'hourly', 'calendar']) {
        expect(callsBetween(at - 24 * HOUR, at, {...all(known), [stale]: unknown})).toEqual(reference);
      }
    }
  }
}, 60000);
test('no mix of missing, postponed or outdated values can leave a 9 o\'clock JST hour without reminders', () => {
  const merge = instants[0];
  const pairs: [number, number][] = [[Infinity, Infinity], [merge, Infinity], [merge + 24 * HOUR, Infinity],
    [merge, merge + 24 * HOUR], [merge, merge + 48 * HOUR], [merge + 48 * HOUR, Infinity]];
  for (const single of pairs) {
    for (const hourly of pairs) {
      const values = {...all(single), hourly};
      const calls = callsBetween(merge - 24 * HOUR, merge + 4 * 24 * HOUR, values).get('booking-reminder')!;
      for (let d = 0; d <= 4; d++) {
        const nine = Date.parse(`2026-12-${20 + d}T00:00:00Z`);
        expect(calls.filter(t => t >= nine && t < nine + HOUR).length).toBeGreaterThanOrEqual(1);
      }
    }
  }
}, 60000);
test('once the retired services are suspended the single runner alone covers every job', () => {
  const merge = instants[0];
  for (const name of merged.jobs) {
    for (let t = merge; t < merge + 8 * 24 * HOUR; t += 60_000) {
      const date = new Date(t);
      const called = matchesSchedule(merged.schedule, date) && dispatchPlan(merged.name, jobs, date, 0, merge).jobs.includes(name);
      if (called !== matchesSchedule(newSchedule(name), date)) throw new Error(`${name} at ${date.toISOString()}`);
    }
  }
}, 60000);
test('after the merge the retired runners keep only the reminder guard and 9:00 JST peers start together', () => {
  const merge = instants[0];
  const nine = ['booking-reminder', 'flag-reviews', 'webhook-retry'];
  expect(dispatchPlan('quarter-hour', jobs, new Date('2026-12-21T00:00:20Z'), 0, merge).jobs.sort()).toEqual(nine);
  expect(dispatchPlan('hourly', jobs, new Date('2026-12-21T00:05:20Z'), 0, merge).jobs).toEqual(['booking-reminder']);
  expect(dispatchPlan('hourly', jobs, new Date('2026-12-21T00:50:20Z'), 0, merge).jobs).toEqual([]);
  expect(dispatchPlan('calendar', jobs, new Date('2026-12-21T06:00:20Z'), 0, merge).jobs).toEqual([]);
  expect(missedJobs('quarter-hour', jobs, new Date('2026-12-21T00:00:00Z'), 0, merge).sort()).toEqual(nine);
  expect(missedJobs('calendar', jobs, new Date('2026-12-21T06:00:00Z'), 0, merge)).toEqual([]);
  // Rolled back: the previous owners are named for a missed slot.
  expect(missedJobs('quarter-hour', jobs, new Date('2026-12-22T00:00:00Z'), 0, merge, instants[1])).toEqual(['webhook-retry', 'flag-reviews']);
});
