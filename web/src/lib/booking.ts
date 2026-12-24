// Scheduling links: let other people book time with you (one person) or find a time together
// (a group poll, like when2meet). Privacy rule: guests only ever get `publicView` — open times
// and what you chose to share. Never what you're doing, never event titles.
import type { CalEvent } from '../data/types';
import { MIN } from './dates';
import { epochDay, fromEpochDay, instantOf, wallClock } from './zone';

export type LinkMode = 'book' | 'poll';

export interface Booking {
  id: string;
  name: string;
  email?: string;
  start: number;
  end: number;
  createdAt: number;
  eventId?: string; // set once it's on your calendar
  guestKey?: string; // booked from another computer: the guest's key on the relays
}

export interface PollResponse {
  id: string;
  name: string;
  cells: number[]; // start instants of the 30-min cells they're free
  updatedAt: number;
}

export interface BookingLink {
  id: string; // also the URL slug
  mode: LinkMode;
  title: string; // the event's name
  hostName: string; // shown to guests ("Book time with Sam")
  durationMin: number;
  location?: string;
  note?: string; // shown to guests
  days?: number[]; // the exact days offered (epoch days, host's zone) — picked by dragging in the editor
  firstDay: number; // older links: a date range + weekdays instead of `days`
  lastDay: number;
  weekdays: number[]; // 0 = Sunday …
  windowStart: number; // minutes after midnight, host's zone
  windowEnd: number;
  timeZone: string; // the host's zone (the window is on this clock)
  blockingCalendars: string[]; // your calendars that count as busy
  allDayBusy?: boolean; // all-day events in those calendars (a conference, a trip) block their whole days
  calendarId: string; // where booked meetings go
  bufferMin: number; // free time kept around your other events
  noticeMin: number; // no bookings sooner than this from now
  createdAt: number;
  singleUse?: boolean; // booking link closes after one booking
  closed?: boolean;
  finalStart?: number; // poll: the time you picked
  bookings: Booking[];
  /** Its keys on the relays (lib/schedwire.ts): kept only in your database. `lastPub`: created_at of the last
   *  published availability (seconds), so the next one is always newer. */
  nostr?: { sk: string; secret: string; lastPub?: number };
  /** Your app's answer to each guest's request (keyed by the guest's key), published back so their page can say. */
  decisions?: Record<string, { id: string; status: 'ok' | 'taken' | 'busy' | 'closed' | 'invalid' | 'cancelled'; start: number; at?: number }>;
  responses: PollResponse[];
}

export const CELL_MIN = 30;

/** The instants a link's range covers (for fetching your busy time). */
export function linkSpan(link: BookingLink) {
  const days = linkDays(link);
  const a = fromEpochDay(days[0] ?? link.firstDay);
  const b = fromEpochDay((days[days.length - 1] ?? link.lastDay) + 1);
  return { from: instantOf(a.y, a.m, a.d, 0, link.timeZone), to: instantOf(b.y, b.m, b.d, 0, link.timeZone) };
}

/** An .ics file so a guest can add the meeting to their own calendar. */
export function icsFor(title: string, start: number, end: number, location?: string) {
  const z = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // text values: backslash, comma and semicolon escaped; a line break becomes "\n" (a raw one would start a new
  // line of the file — a way to slip in lines of your own); carriage returns dropped
  const esc = (s: string) => s.replace(/([,;\\])/g, '\\$1').replace(/\r/g, '').replace(/\n/g, '\\n');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calendar//Booking//EN', 'BEGIN:VEVENT',
    `UID:${start}-${Math.random().toString(36).slice(2)}@calendar`, `DTSTAMP:${z(Date.now())}`,
    `DTSTART:${z(start)}`, `DTEND:${z(end)}`, `SUMMARY:${esc(title)}`, ...(location ? [`LOCATION:${esc(location)}`] : []),
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
} // grid resolution for polls, and the step between offered start times

export interface Interval {
  start: number;
  end: number;
}

/** Your busy time inside the link's range — just intervals, nothing else leaves this function. Meetings booked
 *  through this link always count, whichever calendar they went into. */
export function busyFor(link: BookingLink, events: CalEvent[]): Interval[] {
  const blocking = new Set(link.blockingCalendars);
  // (an all-day event covers its dates on the link's own clock: midnight to midnight there, no buffer around it)
  const midnight = (t: number) => {
    const d = new Date(t);
    return instantOf(d.getFullYear(), d.getMonth(), d.getDate(), 0, link.timeZone);
  };
  return events
    .filter((e) => (blocking.has(e.calendarId) || e.bookedVia === link.id) && (!e.allDay || link.allDayBusy) && e.kind !== 'deadline' && e.kind !== 'task')
    .map((e) => (e.allDay ? { start: midnight(e.start), end: midnight(e.end) } : { start: e.start - link.bufferMin * MIN, end: e.end + link.bufferMin * MIN }));
}

/** The days a link offers, as epoch days in the host's zone. */
export function linkDays(link: BookingLink) {
  if (link.days) return [...link.days].sort((a, b) => a - b);
  const out: number[] = [];
  for (let d = link.firstDay; d <= link.lastDay; d++) {
    const { y, m, d: dd } = fromEpochDay(d);
    if (link.weekdays.includes(new Date(Date.UTC(y, m, dd)).getUTCDay())) out.push(d);
  }
  return out;
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

/** Cells (or start times) on one day: every CELL_MIN from the window start. A wall time the clocks skip (2:30 AM on
 *  the day they spring forward) isn't a time at all: it's left out, rather than landing on 3:30 a second time. */
function cellsOn(link: BookingLink, day: number, length: number) {
  const { y, m, d } = fromEpochDay(day);
  const out: Interval[] = [];
  for (let t = link.windowStart; t + length <= link.windowEnd; t += CELL_MIN) {
    const start = instantOf(y, m, d, t, link.timeZone);
    const w = wallClock(start, link.timeZone);
    if (w.d !== d || w.h * 60 + w.min !== t % 1440) continue; // skipped by the clocks
    out.push({ start, end: start + length * MIN });
  }
  return out;
}

export interface PublicDay {
  day: number; // epoch day (host zone)
  slots: number[]; // book: open start times · poll: open cell starts
  cells?: number[]; // poll: every cell in the window (busy ones are shown greyed out)
}

/** Everything a guest is allowed to see. */
export interface PublicView {
  id: string;
  mode: LinkMode;
  title: string;
  hostName: string;
  durationMin: number;
  location?: string;
  note?: string;
  cellMin: number;
  days: PublicDay[];
  closed: boolean;
  finalStart?: number;
  responses: { name: string; cells: number[] }[]; // poll only: the group's answers
}

/** Done with: the booked / scheduled meeting is over, or every offered day has passed. */
export function isFinished(link: BookingLink, now = Date.now()) {
  if (link.closed) return !(link.finalStart && link.finalStart + link.durationMin * MIN > now); // keep it in view until the meeting
  const days = linkDays(link);
  if (!days.length) return false;
  const { to } = linkSpan(link);
  return to <= now;
}

/** `hostName`: your name from Settings (used when the link doesn't set its own). */
export function publicView(link: BookingLink, events: CalEvent[], now = Date.now(), hostName = ''): PublicView {
  const busy = busyFor(link, events);
  const earliest = now + link.noticeMin * MIN;
  const length = link.mode === 'book' ? link.durationMin : CELL_MIN;
  const days = linkDays(link).map((day) => {
    const all = cellsOn(link, day, length);
    return {
      day,
      slots: all.filter((c) => c.start >= earliest && !busy.some((b) => overlaps(b, c))).map((c) => c.start),
      ...(link.mode === 'poll' ? { cells: all.map((c) => c.start) } : {}),
    };
  });
  return {
    id: link.id,
    mode: link.mode,
    title: link.title,
    hostName: link.hostName || hostName,
    durationMin: link.durationMin,
    location: link.location,
    note: link.note,
    cellMin: CELL_MIN,
    days: days.filter((d) => link.mode === 'poll' || d.slots.length > 0),
    closed: !!link.closed,
    finalStart: link.finalStart,
    responses: link.mode === 'poll' ? link.responses.map((r) => ({ name: r.name, cells: r.cells })) : [],
  };
}

/** A guest's days: the offered times regrouped by the date on the guest's own clock (a host's Thursday afternoon can
 *  be a guest's Friday morning). `day` is then an epoch day in the guest's zone (`zone`: this device's, if missing). */
export function guestDays(days: PublicDay[], zone?: string): PublicDay[] {
  const by = new Map<number, number[]>();
  for (const s of days.flatMap((d) => d.slots)) {
    const w = wallClock(s, zone);
    const k = epochDay(w.y, w.m, w.d);
    by.set(k, [...(by.get(k) ?? []), s]);
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([day, slots]) => ({ day, slots: [...new Set(slots)].sort((a, b) => a - b) }));
}

/** Is this start time still open? (Checked again right before a booking is saved.) */
export function stillOpen(link: BookingLink, events: CalEvent[], start: number, now = Date.now()) {
  return publicView(link, events, now).days.some((d) => d.slots.includes(start));
}

/** `stillOpen` for many start times (your app deciding a batch of requests): the link's times and your busy times are
 *  worked out once, then each start is a lookup. `withBusy` false: offered at all, with enough notice. */
export function openChecker(link: BookingLink, events: CalEvent[]) {
  const length = link.mode === 'book' ? link.durationMin : CELL_MIN;
  const cells = new Map<number, Interval>();
  for (const day of linkDays(link)) for (const c of cellsOn(link, day, length)) cells.set(c.start, c);
  const busy = busyFor(link, events);
  return (start: number, now: number, withBusy = true) => {
    const c = cells.get(start);
    if (!c || start < now + link.noticeMin * MIN) return false;
    return !withBusy || !busy.some((b) => overlaps(b, c));
  };
}

/** Poll: the name each answer goes by, in order. Two answers under one name are two people ("Sam", "Sam (2)"). Every
 *  list of who can and can't make a time uses these — compared with the bare names, both Sams were listed as free
 *  when one was. */
export function pollNames(responses: { name: string }[]) {
  const seen = new Map<string, number>();
  return responses.map((r) => {
    const n = (seen.get(r.name) ?? 0) + 1;
    seen.set(r.name, n);
    return n === 1 ? r.name : `${r.name} (${n})`;
  });
}

/** Poll: who's free in each cell. */
export function heat(responses: PollResponse[] | { name: string; cells: number[] }[]) {
  const m = new Map<number, string[]>();
  // (counted as one, a second "Sam" free at other times made the first look free for a meeting neither can make all of)
  const labels = pollNames(responses);
  for (const [i, r] of responses.entries()) {
    const label = labels[i];
    for (const c of r.cells) {
      const names = m.get(c);
      if (names) names.push(label);
      else m.set(c, [label]);
    }
  }
  return m;
}

/** Poll: a meeting starting at `start` — does it fit (you free for all of it, same day) and who can make all of it. */
export function meetingAt(view: PublicView, h: Map<number, string[]>, start: number, durationMin: number) {
  const need = Math.ceil(durationMin / CELL_MIN);
  const cells = Array.from({ length: need }, (_, k) => start + k * CELL_MIN * MIN);
  const day = view.days.find((d) => d.slots.includes(start));
  const fits = !!day && cells.every((c) => day.slots.includes(c));
  const names = cells.map((c) => new Set(h.get(c) ?? [])).reduce((a, b) => new Set([...a].filter((x) => b.has(x))));
  return { start, cells, fits, names: [...names] };
}

/** Poll: the best meeting times — most people free for the whole meeting, then earliest; never overlapping. */
export function bestTimes(link: BookingLink, view: PublicView, limit = 3) {
  const h = heat(link.responses);
  const out: { start: number; names: string[] }[] = [];
  for (const d of view.days)
    for (const s of d.slots) {
      const m = meetingAt(view, h, s, link.durationMin);
      if (m.fits && m.names.length) out.push({ start: s, names: m.names }); // you must be free for all of it
    }
  // Distinct options: skip times that overlap one already picked (not three slices of one afternoon).
  const len = link.durationMin * MIN;
  const picks: typeof out = [];
  for (const o of out.sort((a, b) => b.names.length - a.names.length || a.start - b.start)) {
    if (picks.length >= limit) break;
    if (!picks.some((p) => Math.abs(p.start - o.start) < len)) picks.push(o);
  }
  return picks;
}

/** Sensible defaults for a new link: no days yet (you pick them), 9–5, an hour, your visible calendars block. */
export function newLink(opts: { id: string; mode: LinkMode; hostName: string; calendars: { id: string; visible: boolean }[]; calendarId: string; timeZone: string; now?: number }): BookingLink {
  const now = opts.now ?? Date.now();
  const w = wallClock(now, opts.timeZone);
  const today = epochDay(w.y, w.m, w.d);
  const days: number[] = [];
  return {
    id: opts.id,
    mode: opts.mode,
    title: opts.mode === 'book' ? 'Meeting' : 'Group meeting',
    hostName: opts.hostName,
    durationMin: 60,
    days,
    firstDay: today,
    lastDay: today,
    weekdays: [1, 2, 3, 4, 5],
    windowStart: 9 * 60,
    windowEnd: 17 * 60,
    timeZone: opts.timeZone,
    blockingCalendars: opts.calendars.filter((c) => c.visible).map((c) => c.id),
    calendarId: opts.calendarId,
    bufferMin: 0,
    noticeMin: 0,
    singleUse: opts.mode === 'book',
    createdAt: now,
    bookings: [],
    responses: [],
  };
}
