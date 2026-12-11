/**
 * @jest-environment @stryker-mutator/jest-runner/jest-env/node
 */
import { strictIsoDate } from '@/lib/strict-iso-date';

test.each([
  ['2026-12-12T00:07:00Z', '2026-12-12T00:07:00.000Z'],
  ['2026-02-28T23:59:59.123456+09:00', '2026-02-28T14:59:59.123Z'],
  ['2024-02-29T00:00:00Z', '2024-02-29T00:00:00.000Z'],
])('実在する日時 %s は Date にする', (value, expected) => {
  expect(strictIsoDate(value)!.toISOString()).toBe(expected);
});

test.each([
  ['13月', '2026-13-01T00:00:00Z'],
  ['0月', '2026-00-01T00:00:00Z'],
  ['11月31日', '2026-11-31T00:00:00Z'],
  ['0日', '2026-11-00T00:00:00Z'],
  ['平年の2月29日', '2026-02-29T00:00:00Z'],
  ['24時', '2026-11-01T24:00:00Z'],
  ['60分', '2026-11-01T00:60:00Z'],
  ['60秒', '2026-11-01T00:00:60Z'],
  ['時差の時が24', '2026-11-01T00:00:00+24:00'],
  ['時差の分が60', '2026-11-01T00:00:00+09:60'],
  ['時差なし', '2026-11-01T00:00:00'],
  ['日付だけ', '2026-11-01'],
  ['空', ''],
])('%s は null', (_l, value) => {
  expect(strictIsoDate(value)).toBeNull();
});

test('文字列でなければ null', () => {
  expect(strictIsoDate(1)).toBeNull();
  expect(strictIsoDate(null)).toBeNull();
});
