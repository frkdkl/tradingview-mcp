/**
 * Fork `lokal`: a date-time string without a zone ("2026-07-21T01:00") is read by JavaScript as LOCAL
 * time, while every time in the vault is UTC — the target bar was missed by the local offset.
 * Date-only strings are UTC in JavaScript already; date-times without Z or an offset get a Z.
 */
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

export function parseUtc(input) {
  const s = String(input).trim();
  if (/^\d+$/.test(s)) return Number(s) * (s.length > 11 ? 1 : 1000);
  return new Date(NO_ZONE.test(s) ? s.replace(' ', 'T') + 'Z' : s).getTime();
}
