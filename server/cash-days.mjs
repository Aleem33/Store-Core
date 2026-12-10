import { date, reject, todayAt } from './validation.mjs';

export function dayStart(day, zone) {
  const utc = Date.parse(day + 'T00:00:00Z');
  let lower = utc - 86400000;
  let upper = utc + 86400000;
  while (lower < upper) {
    const mid = Math.floor((lower + upper) / 2);
    if (todayAt(zone, new Date(mid)) < day) lower = mid + 1;
    else upper = mid;
  }
  return new Date(lower).toISOString();
}
export function shiftDate(day, offset) {
  return new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
}
export function reportWindow(query, today, zone) {
  const from = date(query.from, 'Start date', false) || shiftDate(today, -29);
  const to = date(query.to, 'End date', false) || today;
  if (from > to) reject(400, 'The start date must be on or before the end date.');
  return { from, to, start: dayStart(from, zone), end: dayStart(shiftDate(to, 1), zone) };
}
