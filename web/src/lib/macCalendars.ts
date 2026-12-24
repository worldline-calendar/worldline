import { webUrl } from '../data/validate';
import { FLIGHT_ALERTS } from './flights';
import type { TravelMode } from './travel';
// Calendars on the Mac (iCloud, Google, Exchange… via the Calendar app), kept in step with Worldline both ways. Pure:
// given what the Mac has, what Worldline has, and what each event looked like the last time the two agreed (`known`),
// decide what to change where. data/macCalendars.ts fetches, applies and pushes.
//
// For each event (named by its Mac identifier + which occurrence):
//   · the same on both                       → nothing (and remembered as agreed)
//   · changed only in Worldline              → saved to the Mac
//   · changed on the Mac (or on both)        → the Mac's version (the Calendar app is the source of truth)
//   · only on the Mac, never seen before     → added to Worldline
//   · only on the Mac, but known             → deleted in Worldline → deleted on the Mac
//   · only in Worldline, known               → deleted on the Mac → removed from Worldline
//   · new in Worldline (no Mac identifier)   → created on the Mac (a repeating one as a real repeating event)
// The Mac is asked about a window of time: an event of Worldline's outside it is never taken as deleted there.
import type { FlightInfo } from './flights';
import { airport } from './airports';
import type { CalEvent, Recurrence } from '../data/types';
import { encodeEvent } from './recurrence';

/** An event as the Mac reports it (src-tauri/src/eventkit.rs). */
export interface MacEvent {
  ext: string;
  occ: number;
  calendar: string; // the Mac's calendar identifier
  title: string;
  start: number;
  end: number;
  all_day: boolean;
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  recurring: boolean;
}

/** What to send to the Mac to save (src-tauri/src/eventkit.rs → EkSave). */
export interface MacSave {
  ext?: string;
  occ?: number;
  calendar: string;
  title: string;
  start: number;
  end: number;
  all_day: boolean;
  location?: string;
  notes?: string;
  url?: string;
  tz?: string; // a repeating event's own time zone (its times follow that zone's clock)
  alarms?: number[]; // minutes before; unset: the event's alarms on the Mac stay as they are
  rule?: { freq: Recurrence['freq']; interval: number; by_day: number[]; until?: number; nth?: number; nths?: number[]; by_month_day?: number[] };
}

export type Push =
  | { op: 'save'; key: string; save: MacSave; fp: string; alert?: string } // an existing occurrence (alert: its reminder, as sent)
  | { op: 'create'; localId: string; save: MacSave; fp: string; repeating: boolean }
  | { op: 'delete'; key: string; ext: string; occ: number; calendar: string };

export interface Plan {
  events: CalEvent[]; // Worldline's events after taking in the Mac's changes
  pushes: Push[]; // changes to make on the Mac
  known: Record<string, string>; // what each event looked like when the two last agreed
}

/** Worldline's calendar id for a Mac calendar. */
export const calendarIdFor = (macId: string) => `mac:${macId}`;
export const isMacCalendarId = (id: string) => id.startsWith('mac:');
export const keyOf = (ext: { id: string; occ: number }) => `${ext.id}|${ext.occ}`;
const DAY = 86_400_000;

// ---- what `known` holds besides fingerprints
// "Worldline deleted this in the Calendar app" (and when): if the event turns up here again — the delete was undone —
// it's made again there, instead of being taken for deleted on the Mac. Forgotten after a week.
const GONE = '-'; // (a fingerprint starts with "[")
export const goneMark = (now: number) => `${GONE}${Math.round(now)}`;
const isGone = (v: string | undefined): v is string => typeof v === 'string' && v.startsWith(GONE);
// The reminder last written into an event on the Mac (the Mac doesn't report reminders back, so they can't be part
// of the fingerprint): under "a:" + the event's key.
const ALERT = 'a:';
const alertSig = (e: CalEvent) => (e.alert === null ? 'none' : typeof e.alert === 'number' ? String(e.alert) : '');
/** A fingerprint remembered by an older version (no flight / travel parts) reads as one of today's. */
const upgraded = (v: string) => {
  try {
    const a = JSON.parse(v) as unknown[];
    if (Array.isArray(a) && a.length === 8) return JSON.stringify([...a, '', '']);
  } catch {
    /* not a fingerprint: left as it is */
  }
  return v;
};
// An event long past keeps only a short form of its fingerprint — its calendar, when it started, and a hash of the rest
// (every past meeting's full text would pile up): enough to tell that Worldline changed or deleted it since.
const parts = (k: string): unknown[] | null => {
  try {
    const a = JSON.parse(k) as unknown;
    return Array.isArray(a) ? a : null;
  } catch {
    return null; // (not a fingerprint)
  }
};
// The short form says which shape of fingerprint its hash was made from (FORMAT: one more whenever fingerprint() gains
// or changes a part). A hash can't be converted the way a whole fingerprint can (`upgraded`), so one from another
// shape is not compared at all — see `stale`. Without the number, the next new part would have made every long-past
// event read as "changed here", and each would have been saved to the Calendar app again.
const FORMAT = 2;
const isShort = (a: unknown[] | null) => !!a && (a.length === 4 || a.length === 3); // (3: before it carried the number)
const short = (fp: string): string => {
  const a = parts(fp);
  return !a || isShort(a) ? fp : JSON.stringify([a[0], a[2], hash(fp), FORMAT]);
};
/** A short form made from another shape of fingerprint: whether the event changed since can't be told. */
const stale = (k: string) => {
  const a = parts(k);
  return isShort(a) && a![3] !== FORMAT;
};
/** Is `fp` what was last agreed (`k`)? */
const agrees = (k: string | undefined, fp: string) => k !== undefined && (k === fp || (isShort(parts(k)) && k === short(fp)));
/** Where the event was when the two sides last agreed: its calendar and start (all-day: a stored date). */
const lastAt = (k: string): { calendarId: string; start: number; allDay: boolean } | null => {
  const a = parts(k);
  if (!a || typeof a[0] !== 'string') return null;
  const at = isShort(a) ? { calendarId: a[0], start: Number(a[1]), allDay: false } : { calendarId: a[0], start: Number(a[2]), allDay: !!a[4] };
  return Number.isFinite(at.start) ? at : null;
};

/** `known` without the events of calendars that aren't shown any more. Without this, showing such a calendar again
 *  would read every one of its events as "known, and gone from Worldline" — deleted here — and delete it on the Mac. */
export function pruneKnown(known: Record<string, string>, calendarIds: Set<string>): Record<string, string> {
  let out = known;
  for (const [k, v] of Object.entries(known)) {
    if (k.startsWith(ALERT) || isGone(v)) continue;
    let cal: unknown;
    try {
      cal = (JSON.parse(v) as unknown[])[0];
    } catch {
      cal = undefined;
    }
    if (typeof cal === 'string' && calendarIds.has(cal)) continue;
    if (out === known) out = { ...known };
    delete out[k];
    delete out[ALERT + k];
  }
  return out;
}

/** The Mac's event as a Worldline event (all-day: whole local days, end exclusive — the Mac ends them at 23:59:59). */
export function fromMac(m: MacEvent): CalEvent {
  const occ = m.recurring ? m.occ : 0; // a one-off event: its identifier alone names it (its start may change)
  let end = m.end;
  if (m.all_day) {
    const last = new Date(m.end - 1);
    end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1).getTime();
  }
  const ev: CalEvent = {
    id: `mac-${hash(keyOf({ id: m.ext, occ }))}`,
    calendarId: calendarIdFor(m.calendar),
    title: m.title,
    start: m.start,
    end: Math.max(end, m.start),
    allDay: m.all_day,
    ext: { id: m.ext, occ, ...(m.recurring ? { recurring: true } : {}) },
  };
  if (m.location) ev.location = m.location;
  const r1 = readFlightLine(m.notes ?? '');
  const { notes, travel } = readTravelLine(r1.notes);
  if (notes) ev.notes = notes;
  if (r1.flight) ev.flight = r1.flight;
  if (travel) ev.travel = travel;
  // (a link Worldline can't open — message:, maps:, tel: — isn't taken in, and a save leaves it alone on the Mac)
  if (webUrl(m.url)) ev.url = webUrl(m.url);
  return m.all_day ? encodeEvent(ev) : ev;
}

/** The parts both sides keep, to tell whether an event changed. (Times as Worldline stores them.) */
export function fingerprint(e: CalEvent): string {
  // (a flight's airports and a ride's kind travel in the notes' last lines — flightLine, travelLine — so both sides have them)
  // The flight as it reads back from that line, not as it is here: the two sides must be able to agree. Compared as
  // typed, a number the line couldn't carry ("ACA856" once) never matched the Mac's copy, and every other round
  // wrote the event again with one more "✈ …" line in its notes.
  const back = e.flight && readFlightLine(flightLine(e.flight)).flight;
  const flight = back ? [back.no ?? '', back.from, back.to].join(' ') : '';
  return JSON.stringify([e.calendarId, e.title ?? '', e.start, e.end, !!e.allDay, e.location ?? '', e.notes ?? '', e.url ?? '', flight, e.travel ?? '']);
}

/** Worldline's event as the Mac saves it. Stored all-day times are encoded (lib/recurrence.ts): decode first. */
export function toSave(e: CalEvent, macCalendar: string, decode: (e: CalEvent) => CalEvent): MacSave {
  const d = e.allDay ? decode(e) : e;
  const s: MacSave = { calendar: macCalendar, title: d.title || 'New Event', start: d.start, end: d.end, all_day: !!d.allDay };
  if (e.ext) Object.assign(s, { ext: e.ext.id, occ: e.ext.occ });
  if (d.location) s.location = d.location;
  // (notes that already end in such a line — one that couldn't be read back, and came in as text — don't get a second)
  const own = d.flight ? (d.notes ?? '').replace(ANY_FLIGHT_LINE, '').trimEnd() : d.notes;
  if (own || d.flight || d.travel) s.notes = [own, d.travel && travelLine(d.travel), d.flight && flightLine(d.flight)].filter(Boolean).join('\n\n');
  if (d.url) s.url = d.url;
  // its reminders, so the Calendar app (and an iPhone, through iCloud) reminds you: a flight's three, a set one,
  // none when turned off; the usual default is left to the Calendar app
  if (e.alert === null) s.alarms = [];
  else if (typeof e.alert === 'number') s.alarms = [e.alert];
  else if (e.flight) s.alarms = [...FLIGHT_ALERTS];
  if (d.recurrence && !d.allDay && d.timeZone) s.tz = d.timeZone;
  if (d.recurrence) s.rule = { freq: d.recurrence.freq, interval: d.recurrence.interval, by_day: d.recurrence.byDay ?? [], ...(d.recurrence.until ? { until: d.recurrence.until } : {}), ...(d.recurrence.nth ? { nth: d.recurrence.nth } : {}), ...(d.recurrence.nths?.length ? { nths: d.recurrence.nths } : {}), ...(d.recurrence.byMonthDay?.length ? { by_month_day: d.recurrence.byMonthDay } : {}) };
  return s;
}

/**
 * Compare and decide. `macCals`: Worldline calendar id → the Mac's calendar id, for the Mac calendars this Mac keeps in
 * step. `window`: the span the Mac was asked about (stored times). `decode`: lib/recurrence.ts → decodeEvent.
 */
export function reconcile(
  events: CalEvent[],
  mac: MacEvent[],
  known: Record<string, string>,
  macCals: Map<string, string>,
  window: { from: number; to: number },
  decode: (e: CalEvent) => CalEvent,
  now = Date.now(),
): Plan {
  const out = new Map(events.map((e) => [e.id, e]));
  const nextKnown: Record<string, string> = {};
  for (const [k, v] of Object.entries(known)) nextKnown[k] = k.startsWith(ALERT) || isGone(v) ? v : upgraded(v);
  known = { ...nextKnown };
  const pushes: Push[] = [];
  // compared only when it starts well inside the window — the Mac surely returned it then (one missing at the edges
  // would otherwise look deleted)
  const inWindow = (e: CalEvent) => {
    const d = e.allDay ? decode(e) : e;
    return d.start >= window.from && d.start < window.to - DAY;
  };
  /** Was the Mac asked about the place it last had this event (so its absence means it's gone there)? */
  const askedAbout = (k: string, w?: CalEvent) => {
    const at = lastAt(k);
    if (!at) return !!w && inWindow(w); // (nothing readable remembered: judged by where it is here)
    return inWindow({ id: '', calendarId: at.calendarId, title: '', start: at.start, end: at.start, allDay: at.allDay });
  };
  const saveOf = (w: CalEvent, fm?: string) => {
    const save = toSave(w, macCals.get(w.calendarId)!, decode);
    // (no link here: clear the Mac's only if Worldline had one and it was taken out; else leave whatever it has)
    if (fm && !save.url && (JSON.parse(fm) as unknown[])[7]) save.url = '';
    return save;
  };

  // what the Mac has (one per occurrence), and Worldline's events in the Mac calendars
  const fromM = new Map<string, CalEvent>();
  for (const m of mac) {
    if (!macCals.has(calendarIdFor(m.calendar))) continue;
    const e = fromMac(m);
    if (inWindow(e)) fromM.set(keyOf(e.ext!), e); // (the same rule both sides)
  }
  const fromW = new Map<string, CalEvent>();
  for (const e of events) {
    if (!macCals.has(e.calendarId)) {
      // Moved into one of Worldline's own calendars: it's Worldline's now. (A Mac calendar merely left out of this round
      // — another Mac's, or one sitting a round out — keeps its events' ties: losing them made duplicates.)
      if (e.ext && !isMacCalendarId(e.calendarId)) out.set(e.id, { ...e, ext: undefined });
      continue;
    }
    if (e.ext && e.recurrence) {
      // A repeat set in Worldline on an event of the Mac's: the Mac has one event, Worldline a series. It becomes a
      // new repeating event there (below, next round); the single one is deleted there as "gone from Worldline".
      out.set(e.id, { ...e, ext: undefined });
      continue;
    }
    if (!e.ext) {
      // new in Worldline: create it on the Mac (a repeating one becomes a repeating event there; its occurrences
      // come back by themselves, so the one here goes once it's saved)
      if (e.seriesId) continue; // (an edited occurrence of a local series: belongs with its series)
      pushes.push({ op: 'create', localId: e.id, save: toSave(e, macCals.get(e.calendarId)!, decode), fp: fingerprint(e), repeating: !!e.recurrence });
      continue;
    }
    fromW.set(keyOf(e.ext), e); // (wherever it is now: moved far ahead is a change, not a deletion)
  }

  // The Mac names an all-day occurrence by the midnight it starts at — the Mac's own midnight, which is another instant
  // once the Mac is in another time zone. After a flight, every all-day occurrence would come back under a new name:
  // taken for new, and Worldline's own (with its reminder) for deleted there. Same series, same day, all-day, and
  // unmatched on both sides: it's the same occurrence, and Worldline's takes the new name.
  const renamed = new Map<string, string>(); // series + day → the Mac's key
  for (const [key, m] of fromM) if (m.allDay && m.ext!.occ > 0 && !fromW.has(key)) renamed.set(`${m.ext!.id}|${m.start}`, key);
  if (renamed.size)
    for (const [key, w] of [...fromW]) {
      if (!w.allDay || !(w.ext!.occ > 0) || fromM.has(key)) continue;
      const to = renamed.get(`${w.ext!.id}|${w.start}`);
      const occ = to === undefined ? undefined : fromM.get(to)!.ext!.occ;
      if (to === undefined || occ === undefined || Math.abs(occ - w.ext!.occ) > 26 * 3_600_000) continue;
      renamed.delete(`${w.ext!.id}|${w.start}`);
      const same = { ...w, ext: { ...w.ext!, occ } };
      out.set(w.id, same);
      fromW.delete(key);
      fromW.set(to, same);
      for (const [a, b] of [[key, to], [ALERT + key, ALERT + to]]) {
        if (known[a] !== undefined && known[b] === undefined) known[b] = nextKnown[b] = known[a];
        delete known[a];
        delete nextKnown[a];
      }
    }
  const remembered = Object.keys(known).filter((k) => !k.startsWith(ALERT));
  for (const key of new Set([...fromM.keys(), ...fromW.keys(), ...remembered])) {
    const m = fromM.get(key), w = fromW.get(key);
    const gone = isGone(known[key]), k = gone ? undefined : known[key];
    if (m && w) {
      const fm = fingerprint(m), fw = fingerprint(w);
      if (fm === fw) {
        nextKnown[key] = fm;
        // only its reminder changed here: written into the Mac's event (which never reports reminders back)
        const a = alertSig(w);
        if (a && a !== (known[ALERT + key] ?? '')) pushes.push({ op: 'save', key, save: toSave(w, macCals.get(w.calendarId)!, decode), fp: fw, alert: a });
      } else if (agrees(k, fm)) {
        // changed only in Worldline
        pushes.push({ op: 'save', key, save: saveOf(w, fm), fp: fw, alert: alertSig(w) });
      } else {
        // changed on the Mac (or both): the Mac's version, keeping Worldline's id and its own extras (alert…)
        out.set(w.id, { ...w, ...m, id: w.id, location: m.location, notes: m.notes, url: m.url });
        nextKnown[key] = fm;
      }
    } else if (m) {
      if (k !== undefined) {
        // deleted in Worldline
        pushes.push({ op: 'delete', key, ext: m.ext!.id, occ: m.ext!.occ, calendar: macCals.get(m.calendarId)! });
        delete nextKnown[key];
      } else {
        out.set(m.id, m);
        nextKnown[key] = fingerprint(m);
      }
    } else if (w) {
      // Worldline has it and the Mac didn't return it. What that means depends on where the Mac last had it:
      const fw = fingerprint(w);
      if (gone) {
        // Worldline deleted it on the Mac, and here it is again (the delete was undone): made again there
        const fresh = { ...w, ext: undefined };
        out.set(w.id, fresh);
        pushes.push({ op: 'create', localId: w.id, save: toSave(fresh, macCals.get(w.calendarId)!, decode), fp: fingerprint(fresh), repeating: false });
        delete nextKnown[key];
        delete nextKnown[ALERT + key];
      } else if (k === undefined ? inWindow(w) : askedAbout(k, w)) {
        // …inside the window: the Mac was asked and it's gone there (deleted, or moved out of the calendars kept in step)
        out.delete(w.id);
        delete nextKnown[key];
        delete nextKnown[ALERT + key];
      } else if (k === undefined) {
        // …outside it, and nothing remembered: taken as agreed, so a later change here is seen as one
        nextKnown[key] = fw;
      } else if (stale(k)) {
        // …outside it, remembered in a shape this version can't compare: taken as agreed (as it is now)
        nextKnown[key] = fw;
      } else if (!agrees(k, fw)) {
        // …outside it (long past, or more than a year ahead), where the Mac isn't asked — and changed here since: saved
        // there now. (It used to wait until the window reached it — never, for a past event — and an old event moved
        // to this week was taken for deleted on the Mac and removed here.)
        pushes.push({ op: 'save', key, save: saveOf(w), fp: fw, alert: alertSig(w) });
      }
    } else if (k !== undefined && lastAt(k) && !askedAbout(k) && macCals.has(lastAt(k)!.calendarId)) {
      // Deleted in Worldline, outside the window (the Mac wasn't asked about it): deleted there too. (It used to be
      // forgotten, and came back when the window reached it.)
      const bar = key.lastIndexOf('|');
      pushes.push({ op: 'delete', key, ext: key.slice(0, bar), occ: Number(key.slice(bar + 1)), calendar: macCals.get(lastAt(k)!.calendarId)! });
      delete nextKnown[key];
      delete nextKnown[ALERT + key];
    }
  }
  // Occurrences long before the window are never compared again (the Mac isn't asked about them): what they looked
  // like is forgotten, or it would pile up for every meeting ever had.
  for (const key of Object.keys(nextKnown)) {
    if (key.startsWith(ALERT)) continue;
    if (isGone(nextKnown[key])) {
      if (now - Number(nextKnown[key].slice(GONE.length)) > 7 * DAY) delete nextKnown[key];
      continue;
    }
    // Long before the window: forgotten when it's gone from both sides, else kept in the short form (an event that
    // is still here can be changed, moved to this week or deleted, and the Mac has to hear of it).
    // (An event of a calendar that isn't part of this round — sitting it out while iCloud refreshes, or another Mac's
    // — is in neither list, and that says nothing about it: what's remembered stays. Forgotten, an edit or a delete
    // made here meanwhile read next round as the Mac's change, and was undone.)
    const cal = lastAt(nextKnown[key])?.calendarId;
    if (cal !== undefined && !macCals.has(cal)) continue;
    const occ = Number(key.slice(key.lastIndexOf('|') + 1));
    const w = fromW.get(key);
    if (occ > 0) {
      if (occ < window.from - 30 * DAY) {
        if (w) nextKnown[key] = short(nextKnown[key]);
        else delete nextKnown[key];
      }
    } else if (!fromM.has(key)) {
      if (!w) delete nextKnown[key];
      else if ((w.allDay ? decode(w) : w).end < window.from - 30 * DAY) nextKnown[key] = short(nextKnown[key]);
    }
  }
  for (const key of Object.keys(nextKnown)) if (key.startsWith(ALERT) && !(key.slice(ALERT.length) in nextKnown)) delete nextKnown[key];
  return { events: [...out.values()], pushes, known: nextKnown };
}

/** A short stable id from a string (FNV-1a, base 36). */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  let h2 = 0x1505;
  for (let i = 0; i < s.length; i++) h2 = (Math.imul(h2, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36) + h2.toString(36);
}

// ---- flights keep their airports through the Calendar app: a last line in the notes, readable there too
//      ("✈ AC 856 · YYZ → LHR"), read back (and taken out of the notes) when the event returns.
//      The line is read from any event in the Calendar app, one of someone else's too (a shared calendar, an
//      invitation): theirs then shows as a flight here. Nothing is written back and no reminder is added for it.
// The number is whatever the event card accepts (ten characters), less what the line itself is made of.
const FLIGHT_LINE = /(?:^|\n\n?)✈ (?:([^·\n]{1,10}) · )?([A-Z]{3}) → ([A-Z]{3})\s*$/;
const ANY_FLIGHT_LINE = /(?:^|\n\n?)✈ [^\n]*→[^\n]*\s*$/;
const lineNo = (no?: string) => (no ?? '').replace(/[·\s]+/g, ' ').trim();
export const flightLine = (f: FlightInfo) => `✈ ${lineNo(f.no) ? lineNo(f.no) + ' · ' : ''}${f.from} → ${f.to}`;
export function readFlightLine(notes: string): { notes: string; flight?: FlightInfo } {
  const m = FLIGHT_LINE.exec(notes);
  const from = airport(m?.[2]), to = airport(m?.[3]);
  if (!m || !from || !to) return { notes };
  return {
    notes: notes.slice(0, m.index).trimEnd(),
    flight: { ...(m[1] ? { no: m[1] } : {}), from: from.code, to: to.code, fromZone: from.zone, toZone: to.zone },
  };
}

// ---- other travel the same way: "Worldline: train" as the notes' last line (read back, and taken out, on return)
const TRAVEL_LINE = /(?:^|\n\n?)Worldline: (train|bus|ferry|car-pickup|car-return|check-in|check-out)\s*$/;
export const travelLine = (m: TravelMode) => `Worldline: ${m}`;
export function readTravelLine(notes: string): { notes: string; travel?: TravelMode } {
  const m = TRAVEL_LINE.exec(notes);
  return m ? { notes: notes.slice(0, m.index).trimEnd(), travel: m[1] as TravelMode } : { notes };
}
