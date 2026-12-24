// Pure edits on the event list that understand recurring series.
//   scope 'this' on an occurrence → an exception for that date only
//   scope 'following' on an occurrence → the series splits there: the old one ends before it, a new one (with the
//                     change) starts from it — "from January the meeting moves rooms", without rewriting the past
//   scope 'all'  on an occurrence → the whole series (the master) changes
import type { CalEvent } from '../data/types';
import type { Recurrence } from '../data/types';
import { decodeEvent, encodeEvent, isOccurrenceId, nearestRuleDay, occurrenceId, resolveEvent, splitOccurrenceId } from './recurrence';
import { decodeDay, encodeDay, epochDay, fromEpochDay, instantOf, localZone, wallClock } from './zone';

// Edits work on events as shown (all-day ones as local midnights) and store them back encoded.
const toLocal = (events: CalEvent[]) => events.map(decodeEvent);
const toStored = (events: CalEvent[]) => events.map(encodeEvent);

export type Scope = 'this' | 'following' | 'all';

/** Weekdays (0 = Sunday) moved by `days`: [1, 3] + 1 → [2, 4]. */
export const rotateDays = (byDay: number[], days: number) => byDay.map((d) => (((d + days) % 7) + 7) % 7);

/** Apply `patch` to event `id`. Returns the new list and the id the edited event now has. */
export function updateEvent(stored: CalEvent[], id: string, patch: Partial<CalEvent>, scope: Scope, newId: () => string) {
  const r = updateLocal(toLocal(stored), id, patch, scope, newId);
  return { events: toStored(r.events), id: r.id };
}

function updateLocal(events: CalEvent[], id: string, patch: Partial<CalEvent>, scope: Scope, newId: () => string) {
  if (!isOccurrenceId(id)) {
    // A series named by its own id ("push all gym sessions 1 hour later", typed) whose time changes: the whole series
    // moves, as from the event card's "All events" — its skipped dates and changed occurrences with it. (Patched as
    // any event, a skipped day came back at the new time and a changed one showed twice.)
    const master = events.find((e) => e.id === id);
    if (master?.recurrence && (patch.start !== undefined || patch.end !== undefined) && !(patch.allDay !== undefined && !!patch.allDay !== !!master.allDay))
      return { events: moveAll(events, master, master, patch), id };
    return { events: events.map((e) => (e.id === id ? { ...e, ...patch } : e)), id };
  }

  const occ = resolveEvent(events, id);
  if (!occ) return { events, id };
  const { masterId, start: original } = splitOccurrenceId(id);

  if (scope === 'following') {
    const split = splitSeries(events, masterId, occ, newId);
    if (!split) return updateLocal(events, id, patch, 'all', newId); // (the first occurrence: that's the whole series)
    return updateLocal(split.events, split.id, patch, 'all', newId);
  }

  if (scope === 'all') {
    const master = events.find((e) => e.id === masterId)!;
    if (patch.allDay !== undefined && !!patch.allDay !== !!master.allDay) return changeKind(events, master, occ, patch, original);
    const newStart = patch.start ?? occ.start;
    return { events: moveAll(events, master, occ, patch), id: occurrenceId(masterId, master.allDay ? encodeDay(newStart) : newStart) };
  }

  const exceptionId = newId();
  const exception: CalEvent = {
    ...occ,
    ...patch,
    id: exceptionId,
    seriesId: masterId,
    originalStart: original,
    recurrence: undefined,
    exdates: undefined,
  };
  delete exception.ext; // (the series' tie to the Calendar app, if it had one, isn't this occurrence's: lib/macCalendars.ts)
  const next = events.map((e) => (e.id === masterId ? { ...e, exdates: [...(e.exdates ?? []), original] } : e));
  return { events: [...next, exception], id: exceptionId };
}

/** The whole series changed by `patch`, where `patch`'s start and end are the new times of `occ` — one of its
 *  occurrences, or the series' own first day. */
function moveAll(events: CalEvent[], master: CalEvent, occ: { start: number; end: number }, patch: Partial<CalEvent>): CalEvent[] {
  const masterId = master.id;
  const mp: Partial<CalEvent> = { ...patch };
  if (patch.start !== undefined || patch.end !== undefined) {
    // The whole series moves as this occurrence moved, counted on the series' own clock: so many calendar days and
    // so many minutes of wall-clock time (not milliseconds: across a daylight-saving change a day isn't 24 hours).
    const tz = master.allDay ? undefined : master.timeZone;
    const newStart = patch.start ?? occ.start, newEnd = patch.end ?? occ.end;
    const a = wallClock(occ.start, tz), b = wallClock(newStart, tz), m = wallClock(master.start, tz);
    const days = epochDay(b.y, b.m, b.d) - epochDay(a.y, a.m, a.d);
    const minutes = b.h * 60 + b.min - (a.h * 60 + a.min);
    // A weekly series on set weekdays moves its weekdays too (Mon + Wed, a day later → Tue + Thu).
    const r = master.recurrence;
    if (patch.recurrence === undefined && r?.freq === 'weekly' && r.byDay?.length && days % 7) mp.recurrence = { ...r, byDay: rotateDays(r.byDay, days) };
    // Where a day of the series lands. A monthly series on a set pattern (the 2nd Tuesday, the 15th) takes the
    // pattern of where this occurrence was put, and every other month's follows that — moving its first day alone
    // would move nothing (the pattern still names the old days) and lose the first month.
    let land = (y: number, mo: number, d: number) => ({ y, m: mo, d: d + days });
    if (patch.recurrence === undefined && r?.freq === 'monthly' && days && (r.nth || r.nths?.length || r.byMonthDay?.length)) {
      const nr = monthlyMoved(r, wallClock(newStart, tz), days);
      mp.recurrence = nr;
      land = (y, mo, d) => nearestRuleDay(nr, y, mo, d + days);
    }
    const first = land(m.y, m.m, m.d);
    mp.start = days || minutes ? instantOf(first.y, first.m, first.d, m.h * 60 + m.min + minutes, tz) : master.start;
    if (master.allDay) {
      // all-day: as many days long as the occurrence now is
      const e = wallClock(newEnd), s = wallClock(newStart);
      mp.end = new Date(first.y, first.m, first.d + Math.max(1, epochDay(e.y, e.m, e.d) - epochDay(s.y, s.m, s.d))).getTime();
    } else mp.end = mp.start + (newEnd - newStart);
    // Skipped dates and changed occurrences are named by their original start: they move with the series, or a
    // deleted one would come back at the new time and a changed one would show twice.
    // A series on several weekdays, one of them changed ("move weekly gym on mondays to tuesdays"): only the dates on
    // the weekday that moved go with it. (Every date was shifted alike, so the other weekday's skipped days came back.)
    let perDay: Map<number, number> | undefined;
    const nr = patch.recurrence;
    if (nr && r?.freq === 'weekly' && nr.freq === 'weekly' && (r.byDay?.length ?? 0) > 1 && nr.byDay?.length) {
      const gone = r.byDay!.filter((d) => !nr.byDay!.includes(d)).sort(), come = nr.byDay.filter((d) => !r.byDay!.includes(d)).sort();
      if (gone.length && gone.length === come.length) perDay = new Map(gone.map((d, i) => [d, come[i] - d]));
    }
    if (days || minutes || perDay) {
      const put = (y: number, mo: number, d: number, wd: number) => (perDay ? { y, m: mo, d: d + (perDay.get(wd) ?? 0) } : land(y, mo, d));
      const shift = (t: number) => {
        if (master.allDay) {
          const d = fromEpochDay(Math.round(t / 86_400_000)); // (day keys: UTC midnights)
          const n = put(d.y, d.m, d.d, new Date(t).getUTCDay());
          return Date.UTC(n.y, n.m, n.d);
        }
        const w = wallClock(t, tz);
        const n = put(w.y, w.m, w.d, w.wd);
        return instantOf(n.y, n.m, n.d, w.h * 60 + w.min + minutes, tz);
      };
      if (master.exdates?.length) mp.exdates = master.exdates.map(shift);
      const moved = events.map((e) => (e.seriesId === masterId && e.originalStart !== undefined ? { ...e, originalStart: shift(e.originalStart) } : e));
      return moved.map((e) => (e.id === masterId ? { ...e, ...mp } : e));
    }
  }
  return events.map((e) => (e.id === masterId ? { ...e, ...mp } : e));
}

/** A monthly pattern after one of its occurrences was moved `days` days, to the date `to`. */
function monthlyMoved(r: Recurrence, to: { y: number; m: number; d: number; wd: number }, days: number): Recurrence {
  const dim = new Date(Date.UTC(to.y, to.m + 1, 0)).getUTCDate();
  const nthOf = (was: number) => ((was === -1 && to.d + 7 > dim) || to.d > 28 ? -1 : Math.ceil(to.d / 7));
  if (r.byDay?.length === 1 && (r.nths?.length ?? 0) > 1) return { ...r, byDay: rotateDays(r.byDay, days) };
  if (r.byDay?.length === 1 && r.nths?.length === 1) return { ...r, byDay: [to.wd], nths: [nthOf(r.nths[0])] };
  if (r.byDay?.length === 1 && r.nth) return { ...r, byDay: [to.wd], nth: nthOf(r.nth) };
  if (r.byMonthDay?.length === 1) return { ...r, byMonthDay: [r.byMonthDay[0] === -1 && to.d === dim ? -1 : to.d] };
  if (r.byMonthDay?.length) {
    const moved = r.byMonthDay.map((d) => (d === -1 ? -1 : d + days));
    if (moved.every((d) => d === -1 || (d >= 1 && d <= 31))) return { ...r, byMonthDay: moved };
  }
  return r;
}

/** A whole series made all-day, or given a time. Its skipped dates and changed occurrences are named by their
 *  original start — a date for an all-day series, an instant for a timed one — so those names change with it (left
 *  as they were, every skipped day came back and every changed one showed twice). */
function changeKind(events: CalEvent[], master: CalEvent, occ: CalEvent, patch: Partial<CalEvent>, original: number) {
  const newStart = patch.start ?? occ.start, newEnd = patch.end ?? occ.end;
  const mp: Partial<CalEvent> = { ...patch };
  let key: (t: number) => number; // an occurrence's old name → its new one
  if (patch.allDay) {
    const m = wallClock(master.start, master.timeZone);
    const s = wallClock(newStart), e = wallClock(newEnd);
    const days = patch.start !== undefined && patch.end !== undefined ? Math.max(1, epochDay(e.y, e.m, e.d) - epochDay(s.y, s.m, s.d)) : 1;
    mp.start = new Date(m.y, m.m, m.d).getTime();
    mp.end = new Date(m.y, m.m, m.d + days).getTime();
    key = (t) => {
      const w = wallClock(t, master.timeZone);
      return Date.UTC(w.y, w.m, w.d);
    };
  } else {
    const tz = localZone(); // (the series repeats on the clock of where it was given its time)
    const m = wallClock(master.start);
    const s = wallClock(newStart);
    const minutes = patch.start !== undefined ? s.h * 60 + s.min : 9 * 60;
    mp.start = instantOf(m.y, m.m, m.d, minutes, tz);
    mp.end = mp.start + (patch.start !== undefined && newEnd > newStart ? newEnd - newStart : 3_600_000);
    mp.timeZone = tz;
    key = (t) => {
      const d = fromEpochDay(Math.round(encodeDay(decodeDay(t)) / 86_400_000));
      return instantOf(d.y, d.m, d.d, minutes, tz);
    };
  }
  if (master.exdates?.length) mp.exdates = master.exdates.map(key);
  const next = events.map((e) => {
    if (e.id === master.id) {
      const out = { ...e, ...mp };
      if (patch.allDay) delete out.timeZone;
      return out;
    }
    return e.seriesId === master.id && e.originalStart !== undefined ? { ...e, originalStart: key(e.originalStart) } : e;
  });
  return { events: next, id: occurrenceId(master.id, key(original)) };
}

/** Remove event `id`: one occurrence (skip that date) or, with scope 'all', the whole series. */
export function removeEvent(stored: CalEvent[], id: string, scope: Scope): CalEvent[] {
  return toStored(removeLocal(toLocal(stored), id, scope));
}

function removeLocal(events: CalEvent[], id: string, scope: Scope): CalEvent[] {
  if (isOccurrenceId(id)) {
    const { masterId, start } = splitOccurrenceId(id);
    if (scope === 'all') return removeSeries(events, masterId);
    if (scope === 'following') {
      const occ = resolveEvent(events, id);
      return occ ? endLocal(events, masterId, occ.start) : events;
    }
    return events.map((e) => (e.id === masterId ? { ...e, exdates: [...(e.exdates ?? []), start] } : e));
  }
  const ev = events.find((e) => e.id === id);
  if (ev?.recurrence) return removeSeries(events, id);
  if (ev?.seriesId && scope === 'all') return removeSeries(events, ev.seriesId);
  return events.filter((e) => e.id !== id);
}

function removeSeries(events: CalEvent[], masterId: string) {
  return events.filter((e) => e.id !== masterId && e.seriesId !== masterId);
}

/** Stop a series from `at` onward; past occurrences stay. A series that hasn't started is removed. */
export function endSeries(stored: CalEvent[], masterId: string, at: number): CalEvent[] {
  const events = toLocal(stored);
  const master = events.find((e) => e.id === masterId);
  if (!master?.recurrence) return stored;
  return toStored(endLocal(events, masterId, at));
}
function endLocal(events: CalEvent[], masterId: string, at: number): CalEvent[] {
  const master = events.find((e) => e.id === masterId);
  if (!master?.recurrence) return events;
  if (master.start >= at) return removeSeries(events, masterId);
  // (an all-day series stores this as its last day: see recurrence.ts)
  return events
    .filter((e) => !(e.seriesId === masterId && e.start >= at)) // drop future exceptions too
    .map((e) => (e.id === masterId ? { ...e, recurrence: { ...e.recurrence!, until: at - 1 } } : e));
}

/** Split a series at occurrence `occ`: the old series ends just before it, a copy starts there (its later exceptions
 *  and skipped dates go with it). Returns the copy's occurrence id for `occ`, or null when `occ` is the first one. */
function splitSeries(events: CalEvent[], masterId: string, occ: CalEvent, newId: () => string) {
  const master = events.find((e) => e.id === masterId);
  if (!master?.recurrence || occ.start <= master.start) return null;
  const at = occ.start;
  const id = newId();
  const fresh: CalEvent = {
    ...master,
    id,
    start: occ.start,
    end: occ.end, // (as long as an occurrence is — in days for an all-day one: a day isn't always 24 hours)
    exdates: master.exdates?.filter((x) => x >= (master.allDay ? encodeDay(at) : at)),
    ext: undefined, // (a new series: not yet in the Calendar app)
  };
  if (!fresh.exdates?.length) delete fresh.exdates;
  delete fresh.ext;
  const moved = events.map((e) => {
    if (e.id === masterId) return { ...e, recurrence: { ...e.recurrence!, until: at - 1 } };
    if (e.seriesId === masterId && (e.originalStart ?? e.start) >= (e.allDay ? encodeDay(at) : at)) return { ...e, seriesId: id };
    return e;
  });
  return { events: [...moved, fresh], id: occurrenceId(id, master.allDay ? encodeDay(at) : at) };
}
