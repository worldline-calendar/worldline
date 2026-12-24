// Recurring events. A series is stored once (its "master" event carries the rule); the
// individual occurrences are generated for whatever date range is on screen.
//
// Time zones: a timed series repeats on the clock of the zone it was created in (`timeZone`),
// so a weekly 3 PM Toronto meeting stays at 3 PM Toronto while you're in Paris or Tokyo —
// even across the weeks when the two places change daylight-saving time on different dates.
// All-day events are dates (see zone.ts), so they never shift between days.
//
// Occurrence ids are "<masterId>@<key>", where key is the occurrence's start instant (timed) or
// its stored date (all-day). Editing one occurrence makes an *exception*: the master lists that
// key in `exdates` and a normal event with `seriesId`/`originalStart` takes its place.
import { format } from 'date-fns';
import type { CalEvent, Recurrence } from '../data/types';
import { decodeDay, encodeDay, epochDay, fromEpochDay, instantOf, localZone, wallClock } from './zone';

const DAY = 86_400_000;

export const isOccurrenceId = (id: string) => id.includes('@');
export const occurrenceId = (masterId: string, key: number) => `${masterId}@${key}`;
export function splitOccurrenceId(id: string) {
  const i = id.lastIndexOf('@');
  return { masterId: id.slice(0, i), start: +id.slice(i + 1) };
}

// An all-day series ends on a date, not at an instant: its `until` is stored like its days (UTC midnight of the last
// day) and shown as the last moment of that day here, so it ends on the same day wherever you are. Older versions
// saved an instant (the end of that day where it was made); those still read, as the day they fall on here.
const isDayKey = (t: number) => t % DAY === 0;
const endOfDay = (key: number) => {
  const { y, m, d } = fromEpochDay(Math.round(key / DAY));
  return new Date(y, m, d + 1).getTime() - 1;
};
const dayKeyOf = (t: number) => {
  const w = wallClock(t);
  return Date.UTC(w.y, w.m, w.d);
};
/** The last day an all-day series can fall on (epoch day). */
const lastDay = (until: number) => Math.round((isDayKey(until) ? until : dayKeyOf(until)) / DAY);
/** A rule's `until` as an instant here: the last possible start (for an all-day series, the end of its last day). */
export const untilInstant = (r: Recurrence) => (r.until === undefined ? undefined : isDayKey(r.until) ? endOfDay(r.until) : r.until);

const mapUntil = (e: CalEvent, f: (u: number) => number): CalEvent =>
  e.recurrence?.until === undefined ? e : { ...e, recurrence: { ...e.recurrence, until: f(e.recurrence.until) } };

/** All-day events as stored → as shown (local midnights). Timed events are unchanged. */
export const decodeEvent = (e: CalEvent): CalEvent =>
  e.allDay ? mapUntil({ ...e, start: decodeDay(e.start), end: decodeDay(e.end) }, (u) => (isDayKey(u) ? endOfDay(u) : u)) : e;
/** As shown → as stored. Only ever call on decoded (local) values. */
export const encodeEvent = (e: CalEvent): CalEvent =>
  e.allDay ? mapUntil({ ...e, start: encodeDay(e.start), end: encodeDay(e.end) }, (u) => (isDayKey(u) ? u : dayKeyOf(u))) : e;

/** An all-day event's start or end as a local midnight, whichever way it's held: stored (a date: UTC midnight) or
 *  already shown (a local midnight — the edits in mutate.ts work on those). Reading a local midnight as a stored date
 *  is a day off 13 or more hours ahead of UTC (Auckland in December), and the occurrence was then never found. */
const dayStart = (t: number) => {
  if (!isDayKey(t)) {
    const d = new Date(t);
    if (d.getHours() === 0 && d.getMinutes() === 0) return t;
  }
  return decodeDay(t);
};

const weekdayOf = (e: number) => (((e + 4) % 7) + 7) % 7; // epoch day 0 (1970-01-01) was a Thursday
const weekOf = (e: number) => Math.floor((e + 3) / 7); // Monday-based weeks

/** Everything needed to generate a series' occurrences. */
function basis(master: CalEvent) {
  if (master.allDay) {
    const s = dayStart(master.start);
    const w = wallClock(s);
    return { tz: undefined, m0: epochDay(w.y, w.m, w.d), minutes: 0, first: w, days: Math.max(1, Math.round((dayStart(master.end) - s) / DAY)), span: 0 };
  }
  const tz = master.timeZone;
  const w = wallClock(master.start, tz);
  return { tz, m0: epochDay(w.y, w.m, w.d), minutes: w.h * 60 + w.min, first: w, days: 0, span: master.end - master.start };
}

function occursOn(r: Recurrence, b: ReturnType<typeof basis>, e: number) {
  if (e < b.m0) return false;
  switch (r.freq) {
    case 'daily':
      return (e - b.m0) % r.interval === 0;
    case 'weekly': {
      const days = r.byDay?.length ? r.byDay : [weekdayOf(b.m0)];
      return days.includes(weekdayOf(e)) && (weekOf(e) - weekOf(b.m0)) % r.interval === 0;
    }
    case 'monthly': {
      const x = fromEpochDay(e);
      if (((x.y - b.first.y) * 12 + x.m - b.first.m) % r.interval !== 0) return false;
      const dim = new Date(Date.UTC(x.y, x.m + 1, 0)).getUTCDate();
      const nths = r.nths?.length ? r.nths : r.nth ? [r.nth] : null;
      if (nths && r.byDay?.length === 1) {
        // the nth (or last) such weekday of the month — one or several of them
        if (weekdayOf(e) !== r.byDay[0]) return false;
        return nths.some((n) => (n > 0 ? Math.ceil(x.d / 7) === n : x.d + 7 > dim));
      }
      if (r.byMonthDay?.length) return r.byMonthDay.some((d) => (d > 0 ? x.d === d : x.d === dim + d + 1)); // (-1: the last day)
      return x.d === b.first.d;
    }
    case 'yearly': {
      const x = fromEpochDay(e);
      return x.m === b.first.m && x.d === b.first.d && (x.y - b.first.y) % r.interval === 0;
    }
  }
}

function makeOccurrence(master: CalEvent, b: ReturnType<typeof basis>, e: number) {
  const { y, m, d } = fromEpochDay(e);
  const start = master.allDay ? new Date(y, m, d).getTime() : instantOf(y, m, d, b.minutes, b.tz);
  const end = master.allDay ? new Date(y, m, d + b.days).getTime() : start + b.span;
  const key = master.allDay ? Date.UTC(y, m, d) : start;
  const occ: CalEvent = { ...master, id: occurrenceId(master.id, key), start, end, seriesId: master.id, exdates: undefined };
  return { occ, key };
}

/** The occurrence keys a series skips, tolerant of keys saved by older versions. */
const skipSet = (master: CalEvent) => new Set((master.exdates ?? []).map((x) => (master.allDay ? encodeDay(decodeDay(x)) : x)));

// Unrolling a long series takes a while (a daily habit over ten years is 3,650 days to check), and every view asks
// again whenever any event changes. Records are never changed in place (an edit makes a new object), so a series'
// occurrences are kept per series object and range — and per time zone, since they're placed on this device's clock.
const unrolled = new WeakMap<CalEvent, { from: number; to: number; zone: string; out: CalEvent[] }[]>();
const KEEP_RANGES = 8;
let zoneNow = '';
const deviceZone = () => localZone();

/** Occurrences of one series that overlap [from, to). (The array is shared: don't change it.) */
export function occurrences(master: CalEvent, from: number, to: number, zone = deviceZone()): CalEvent[] {
  const kept = unrolled.get(master);
  const hit = kept?.find((k) => k.from === from && k.to === to && k.zone === zone);
  if (hit) return hit.out;
  const out = unroll(master, from, to);
  const list = kept ?? [];
  list.unshift({ from, to, zone, out });
  if (list.length > KEEP_RANGES) list.length = KEEP_RANGES;
  if (!kept) unrolled.set(master, list);
  return out;
}

function unroll(master: CalEvent, from: number, to: number): CalEvent[] {
  const r = master.recurrence;
  if (!r) return [];
  const b = basis(master);
  const day = (t: number) => {
    const w = wallClock(t, b.tz);
    return epochDay(w.y, w.m, w.d);
  };
  const a = Math.max(b.m0, day(from - Math.max(b.span, b.days * DAY)) - 1);
  const z = day(to) + 1;
  const skip = skipSet(master);
  const last = r.until !== undefined && master.allDay ? lastDay(r.until) : undefined; // all-day: compared as dates
  const out: CalEvent[] = [];
  for (let e = a; e <= z; e++) {
    if (last !== undefined && e > last) break;
    if (!occursOn(r, b, e)) continue;
    const { occ, key } = makeOccurrence(master, b, e);
    if (r.until !== undefined && !master.allDay && occ.start > r.until) break;
    // (a zero-length one — a deadline at exactly midnight — belongs to the range it starts in)
    if (skip.has(key) || occ.start >= to || (occ.end <= from && occ.start < from)) continue;
    out.push(occ);
  }
  return out;
}

/** The event list arranged for range lookups: one-off events decoded and sorted by start (so a range is found by
 *  binary search, not by reading years of history), and the series apart. Kept per list object and time zone. */
interface RangeIndex { zone: string; starts: Float64Array; ones: CalEvent[]; long: CalEvent[]; series: CalEvent[] }
const indexes = new WeakMap<CalEvent[], RangeIndex>();
const LONG = 62 * DAY; // one-offs longer than this are checked every time (rare), so the search window stays short

function rangeIndex(events: CalEvent[], zone: string): RangeIndex {
  const kept = indexes.get(events);
  if (kept && kept.zone === zone) return kept;
  const ones: CalEvent[] = [], long: CalEvent[] = [], series: CalEvent[] = [];
  for (const raw of events) {
    if (raw.recurrence) series.push(raw);
    else {
      const e = decodeEvent(raw);
      (e.end - e.start > LONG ? long : ones).push(e);
    }
  }
  ones.sort((a, b) => a.start - b.start);
  const idx = { zone, starts: Float64Array.from(ones, (e) => e.start), ones, long, series };
  indexes.set(events, idx);
  return idx;
}
/** The first position whose start is ≥ t. */
function lowerBound(a: Float64Array, t: number) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Everything to show in [from, to): one-off events plus generated occurrences, in local time. */
export function expand(events: CalEvent[], from: number, to: number): CalEvent[] {
  const out: CalEvent[] = [];
  zoneNow = deviceZone(); // (once per call, not per series)
  const { starts, ones, long, series } = rangeIndex(events, zoneNow);
  for (let i = lowerBound(starts, from - LONG), n = lowerBound(starts, to); i < n; i++) if (ones[i].end > from || ones[i].start >= from) out.push(ones[i]);
  for (const e of long) if (e.start < to && e.end > from) out.push(e);
  for (const raw of series) for (const o of occurrences(raw, from, to, zoneNow)) out.push(o);
  return out;
}

/** Look up any event id, including a generated occurrence (returned in local time). */
export function resolveEvent(events: CalEvent[], id: string | null): CalEvent | undefined {
  if (!id) return undefined;
  if (!isOccurrenceId(id)) {
    const e = events.find((x) => x.id === id);
    return e && decodeEvent(e);
  }
  const { masterId, start: key } = splitOccurrenceId(id);
  const master = events.find((e) => e.id === masterId);
  if (!master?.recurrence || skipSet(master).has(key)) return undefined;
  const b = basis(master);
  const w = master.allDay ? fromEpochDay(Math.round(key / DAY)) : wallClock(key, b.tz);
  const e = epochDay(w.y, w.m, w.d);
  const r = master.recurrence;
  if (!occursOn(r, b, e)) return undefined;
  const made = makeOccurrence(master, b, e);
  // Exactly that occurrence: an id from before the series was moved (same day, another time) names nothing now —
  // an edit through it would skip a date that isn't one and leave the real occurrence beside the changed copy.
  if (!master.allDay && made.key !== key) return undefined;
  if (r.until !== undefined && (master.allDay ? e > lastDay(r.until) : made.occ.start > r.until)) return undefined;
  return made.occ;
}

/** The day nearest (y, m, d) that a monthly rule's pattern — its nth weekday, its days of the month — falls on. */
export function nearestRuleDay(r: Recurrence, y: number, m: number, d: number) {
  const e0 = epochDay(y, m, d);
  for (let i = 0; i <= 31; i++)
    for (const e of i ? [e0 + i, e0 - i] : [e0]) {
      const first = fromEpochDay(e);
      if (occursOn({ ...r, interval: 1 }, { tz: undefined, m0: e, minutes: 0, first: { ...first, h: 0, min: 0, wd: 0 }, days: 0, span: 0 }, e)) return first;
    }
  return fromEpochDay(e0);
}

/** The weekday a series repeats on, in its own zone (for weekly rules). */
export const seriesWeekday = (master: CalEvent) => weekdayOf(basis(master).m0);

const NTH_WORD: Record<number, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', [-1]: 'last' };
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const listDays = (days: number[]) => {
  const sorted = [...days].sort((x, y) => ((x + 6) % 7) - ((y + 6) % 7)); // Monday first
  if (sorted.join() === '1,2,3,4,5') return 'weekdays';
  const names = sorted.map((d) => WEEKDAY[d]);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
};

/** "Weekly on Friday", "Every 2 weeks on Tuesday and Thursday", "Monthly on the 1st · until Dec 15" */
export function describeRecurrence(r: Recurrence, start: number) {
  const n = r.interval;
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[r.freq];
  const every = n === 1 ? { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', yearly: 'Yearly' }[r.freq] : `Every ${n} ${unit}s`;
  let s = every;
  if (r.freq === 'weekly') {
    const days = r.byDay?.length ? r.byDay : [new Date(start).getDay()];
    const list = listDays(days);
    s = list === 'weekdays' && n === 1 ? 'Every weekday' : `${every} on ${list}`;
  }
  const nths = r.nths?.length ? r.nths : r.nth ? [r.nth] : null;
  const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const ord = (d: number) => (d === -1 ? 'last day' : format(new Date(2000, 0, d), 'do'));
  if (r.freq === 'monthly')
    s += nths && r.byDay?.length === 1 ? ` on the ${and(nths.map((n) => NTH_WORD[n] ?? `${n}th`))} ${WEEKDAY[r.byDay[0]]}`
      : r.byMonthDay?.length ? ` on the ${and(r.byMonthDay.map(ord))}`
      : ` on the ${format(start, 'do')}`;
  if (r.freq === 'yearly') s += ` on ${format(start, 'MMM d')}`;
  if (r.until !== undefined) s += ` · until ${format(untilInstant(r)!, 'MMM d')}`;
  return s;
}
