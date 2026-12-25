const ISO = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/;

/**
 * ISO 8601 の日時（タイムゾーン付き）を、暦に実在する値のときだけ Date にする。
 * 「13月」「11月31日」のように形だけ合う値は、Date が繰り上げてしまうので null にする（Codex 指摘 ON-07）。
 */
export function strictIsoDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const m = ISO.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, zone] = m;
  const month = Number(mo), day = Number(d);
  if (month < 1 || month > 12 || day < 1 || Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59)) return null;
  if (day > new Date(Date.UTC(Number(y), month, 0)).getUTCDate()) return null;
  // ここまでで暦と時刻の範囲を確かめたので、Date は必ず有効な値になる
  return new Date(value);
}
