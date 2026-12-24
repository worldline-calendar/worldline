// Calendars on the Mac, kept in step both ways: every case of what changed where.
import { describe, expect, it } from 'vitest';
import { calendarIdFor, fingerprint, fromMac, keyOf, reconcile, toSave, type MacEvent } from './macCalendars';
import { decodeEvent } from './recurrence';
import type { CalEvent } from '../data/types';

const t = (d: number, h: number) => new Date(2026, 9, d, h).getTime();
const W = { from: t(1, 0), to: t(31, 0) };
const CAL = calendarIdFor('ICLOUD-1');
const cals = new Map([[CAL, 'ICLOUD-1']]);
const mac = (x: Partial<MacEvent> = {}): MacEvent => ({ ext: 'E1', occ: t(20, 14), calendar: 'ICLOUD-1', title: 'Group meeting', start: t(20, 14), end: t(20, 15), all_day: false, recurring: false, ...x });
const run = (events: CalEvent[], m: MacEvent[], known: Record<string, string> = {}) => reconcile(events, m, known, cals, W, decodeEvent);

/** The state after a first import of `m`. */
const imported = (m: MacEvent[]) => {
  const p = run([], m);
  return { events: p.events, known: p.known };
};

describe('from the Mac into Worldline', () => {
  it('first look: every event comes in, remembered as agreed; nothing is pushed', () => {
    const p = run([], [mac(), mac({ ext: 'E2', occ: t(21, 9), start: t(21, 9), end: t(21, 10), title: 'Dentist', location: 'Bloor St' })]);
    expect(p.events.map((e) => e.title).sort()).toEqual(['Dentist', 'Group meeting']);
    expect(p.events.find((e) => e.title === 'Dentist')).toMatchObject({ calendarId: CAL, location: 'Bloor St', ext: { id: 'E2' } });
    expect(p.pushes).toEqual([]);
    expect(Object.keys(p.known)).toHaveLength(2);
  });
  it('changed on the Mac: Worldline takes it, keeping its own id and extras (its alert)', () => {
    const s = imported([mac()]);
    s.events[0] = { ...s.events[0], alert: 5 };
    const p = run(s.events, [mac({ title: 'Group meeting (moved)', start: t(20, 16), end: t(20, 17) })], s.known);
    expect(p.events).toHaveLength(1);
    expect(p.events[0]).toMatchObject({ id: s.events[0].id, title: 'Group meeting (moved)', start: t(20, 16), alert: 5 });
    expect(p.pushes).toEqual([]);
  });
  it('deleted on the Mac: removed from Worldline', () => {
    const s = imported([mac()]);
    const p = run(s.events, [], s.known);
    expect(p.events).toEqual([]);
    expect(p.pushes).toEqual([]);
    expect(p.known).toEqual({});
  });
  it('all-day events: whole local days, end exclusive (the Mac ends them at 23:59:59)', () => {
    const e = fromMac(mac({ all_day: true, start: t(22, 0), end: new Date(2026, 9, 23, 23, 59, 59).getTime() }));
    const d = decodeEvent(e);
    expect([d.start, d.end]).toEqual([t(22, 0), t(24, 0)]); // two days: the 22nd and the 23rd
  });
});

describe('from Worldline to the Mac', () => {
  it('changed only in Worldline: saved to that occurrence on the Mac', () => {
    const s = imported([mac()]);
    const edited = { ...s.events[0], title: 'Group meeting (room 1203)' };
    const p = run([edited], [mac()], s.known);
    expect(p.pushes).toEqual([{ op: 'save', key: keyOf(edited.ext!), fp: fingerprint(edited), alert: '', save: expect.objectContaining({ ext: 'E1', occ: 0, calendar: 'ICLOUD-1', title: 'Group meeting (room 1203)' }) }]);
    expect(p.events[0].title).toBe('Group meeting (room 1203)'); // (kept until the Mac has it)
  });
  it('changed on both: the Mac wins', () => {
    const s = imported([mac()]);
    const p = run([{ ...s.events[0], title: 'Mine' }], [mac({ title: 'Theirs' })], s.known);
    expect(p.events[0].title).toBe('Theirs');
    expect(p.pushes).toEqual([]);
  });
  it('deleted in Worldline: deleted on the Mac', () => {
    const s = imported([mac()]);
    const p = run([], [mac()], s.known);
    expect(p.pushes).toEqual([{ op: 'delete', key: keyOf({ id: 'E1', occ: 0 }), ext: 'E1', occ: 0, calendar: 'ICLOUD-1' }]); // (a one-off event: named by its identifier alone)
    expect(p.events).toEqual([]);
  });
  it('new in a Mac calendar: created there (a repeating one as a repeating event)', () => {
    const one: CalEvent = { id: 'w1', calendarId: CAL, title: 'Lunch with Sam', start: t(22, 12), end: t(22, 13), allDay: false };
    const weekly: CalEvent = { id: 'w2', calendarId: CAL, title: 'Reading group', start: t(23, 10), end: t(23, 11), allDay: false, recurrence: { freq: 'weekly', interval: 1, byDay: [5] } };
    const p = run([one, weekly], []);
    expect(p.pushes).toEqual([
      expect.objectContaining({ op: 'create', localId: 'w1', repeating: false, save: expect.objectContaining({ calendar: 'ICLOUD-1', title: 'Lunch with Sam', start: t(22, 12) }) }),
      expect.objectContaining({ op: 'create', localId: 'w2', repeating: true, save: expect.objectContaining({ rule: { freq: 'weekly', interval: 1, by_day: [5] } }) }),
    ]);
  });
  it('moved from a Mac calendar to one of Worldline’s own: deleted on the Mac, kept here as Worldline’s', () => {
    const s = imported([mac()]);
    const moved = { ...s.events[0], calendarId: 'personal' };
    const p = run([moved], [mac()], s.known);
    expect(p.pushes.map((x) => x.op)).toEqual(['delete']);
    expect(p.events).toEqual([expect.objectContaining({ id: moved.id, calendarId: 'personal', ext: undefined })]);
  });
  it('moved between two Mac calendars: saved with the new calendar', () => {
    const two = new Map([[CAL, 'ICLOUD-1'], [calendarIdFor('GOOGLE-2'), 'GOOGLE-2']]);
    const first = reconcile([], [mac()], {}, two, W, decodeEvent);
    const moved = { ...first.events[0], calendarId: calendarIdFor('GOOGLE-2') };
    const p = reconcile([moved], [mac()], first.known, two, W, decodeEvent);
    expect(p.pushes).toEqual([expect.objectContaining({ op: 'save', save: expect.objectContaining({ calendar: 'GOOGLE-2', ext: 'E1' }) })]);
  });
});

describe('what is never touched', () => {
  it('events outside the window, and calendars not kept in step', () => {
    const s = imported([mac()]);
    const old: CalEvent = { ...s.events[0], id: 'old', ext: { id: 'E9', occ: t(1, 0) - 90 * 86_400_000 }, start: t(1, 0) - 90 * 86_400_000, end: t(1, 1) - 90 * 86_400_000 };
    const other: CalEvent = { id: 'p1', calendarId: 'personal', title: 'Mine', start: t(20, 9), end: t(20, 10), allDay: false };
    const p = run([...s.events, old, other], [mac()], s.known);
    expect(p.events.map((e) => e.id).sort()).toEqual([s.events[0].id, 'old', 'p1'].sort());
    expect(p.pushes).toEqual([]);
  });
  it('a second look with nothing changed: nothing to do', () => {
    const s = imported([mac(), mac({ ext: 'E2', occ: t(21, 9), start: t(21, 9), end: t(21, 10) })]);
    const p = run(s.events, [mac(), mac({ ext: 'E2', occ: t(21, 9), start: t(21, 9), end: t(21, 10) })], s.known);
    expect(p.pushes).toEqual([]);
    expect(p.events).toEqual(s.events);
  });
  it('a repeating event on the Mac: each occurrence separately; editing one saves just that one', () => {
    const occ = (d: number) => mac({ occ: t(d, 14), start: t(d, 14), end: t(d, 15), recurring: true });
    const s = imported([occ(6), occ(13), occ(20)]);
    expect(s.events).toHaveLength(3);
    expect(s.events.every((e) => e.ext?.recurring)).toBe(true);
    const edited = s.events.map((e) => (e.ext!.occ === t(13, 14) ? { ...e, start: t(13, 16), end: t(13, 17) } : e));
    const p = run(edited, [occ(6), occ(13), occ(20)], s.known);
    expect(p.pushes).toEqual([expect.objectContaining({ op: 'save', save: expect.objectContaining({ ext: 'E1', occ: t(13, 14), start: t(13, 16) }) })]);
  });
  it('moved far ahead in Worldline (past the window): saved there, never taken as deleted', () => {
    const s = imported([mac()]);
    const later = { ...s.events[0], start: t(20, 14) + 500 * 86_400_000, end: t(20, 15) + 500 * 86_400_000 };
    const p = run([later], [mac()], s.known);
    expect(p.pushes).toEqual([expect.objectContaining({ op: 'save', save: expect.objectContaining({ start: later.start }) })]);
    expect(p.events).toEqual([later]);
  });
  it('a one-off event moved on the Mac stays the same event (its id and extras), however its start changes', () => {
    const s = imported([mac()]);
    const p = run(s.events, [mac({ occ: t(22, 9), start: t(22, 9), end: t(22, 10) })], s.known); // (the Mac reports the new start)
    expect(p.events).toEqual([expect.objectContaining({ id: s.events[0].id, start: t(22, 9) })]);
    expect(p.pushes).toEqual([]);
  });
  it('a Mac calendar left out of a round (another Mac’s, or one sitting it out) keeps its events tied: no duplicates', () => {
    const s = imported([mac()]);
    const p = reconcile(s.events, [], s.known, new Map(), W, decodeEvent); // (no calendars in step this round)
    expect(p.events).toEqual(s.events);
    expect(p.pushes).toEqual([]);
  });
});

describe('what Worldline remembers about the Mac’s events', () => {
  it('long before the window: forgotten when gone from both sides; an event still here keeps a short note of itself', () => {
    const old = Date.UTC(2020, 0, 1);
    const win = { from: Date.UTC(2026, 6, 1), to: Date.UTC(2027, 9, 1) };
    const ev = { id: 'w1', calendarId: 'mac:ICLOUD-1', title: 'Old', start: old, end: old + 3_600_000, allDay: false, ext: { id: 'O1', occ: 0 } };
    const known = { 'S1|1577836800000': 'fp', 'O1|0': fingerprint(ev), 'O2|0': 'fp' };
    const cals = new Map([['mac:ICLOUD-1', 'ICLOUD-1']]);
    const plan = reconcile([ev], [], known, cals, win, (e) => e);
    expect(Object.keys(plan.known)).toEqual(['O1|0']);
    expect(plan.known['O1|0'].length).toBeLessThan(60); // (its calendar, its start, a hash: not its whole text)
    expect(plan.events).toHaveLength(1); // the event itself stays (your history)
    expect(plan.pushes).toEqual([]);
    // …and round after round nothing more happens
    const again = reconcile(plan.events, [], plan.known, cals, win, (e) => e);
    expect(again.pushes).toEqual([]);
    expect(again.known).toEqual(plan.known);
  });
});

describe('outside the stretch of time the Mac is asked about (two months back to about a year ahead)', () => {
  const win = { from: Date.UTC(2026, 6, 1), to: Date.UTC(2027, 9, 1) };
  const cals = new Map([['mac:ICLOUD-1', 'ICLOUD-1']]);
  const at = (t: number, more: Partial<CalEvent> = {}): CalEvent => ({ id: 'w1', calendarId: 'mac:ICLOUD-1', title: 'Viva', start: t, end: t + 3_600_000, allDay: false, ext: { id: 'O1', occ: 0 }, ...more });
  const far = Date.UTC(2029, 0, 10), past = Date.UTC(2025, 0, 10), soon = Date.UTC(2026, 7, 3);
  it('an edit to an event more than a year ahead is saved to the Mac now (it used to wait for the window)', () => {
    const before = at(far);
    const p = reconcile([{ ...before, title: 'Viva (room 1210)' }], [], { 'O1|0': fingerprint(before) }, cals, win, (e) => e);
    expect(p.pushes).toMatchObject([{ op: 'save', key: 'O1|0', save: { ext: 'O1', title: 'Viva (room 1210)' } }]);
    expect(p.events).toHaveLength(1);
  });
  it('untouched, such an event is left alone', () => {
    const p = reconcile([at(far)], [], { 'O1|0': fingerprint(at(far)) }, cals, win, (e) => e);
    expect(p.pushes).toEqual([]);
    expect(p.events).toHaveLength(1);
  });
  it('deleted here, it’s deleted on the Mac (it used to come back when the window reached it)', () => {
    const p = reconcile([], [], { 'O1|0': fingerprint(at(far)) }, cals, win, (e) => e);
    expect(p.pushes).toEqual([{ op: 'delete', key: 'O1|0', ext: 'O1', occ: 0, calendar: 'ICLOUD-1' }]);
    expect(p.known).toEqual({});
  });
  it('an old event moved to this week is saved there — not taken for deleted on the Mac and removed here', () => {
    // (as it's remembered once long past: in the short form)
    const first = reconcile([at(past)], [], { 'O1|0': fingerprint(at(past)) }, cals, win, (e) => e);
    const p = reconcile([at(soon)], [], first.known, cals, win, (e) => e);
    expect(p.events).toHaveLength(1);
    expect(p.pushes).toMatchObject([{ op: 'save', key: 'O1|0', save: { ext: 'O1', start: soon } }]);
  });
  it('an old event remembered in a shape this version can’t compare (the fingerprint gained a part since) is not saved again; later changes are seen', () => {
    for (const old of [JSON.stringify([CAL, past, 'made-from-another-shape', 1]), JSON.stringify([CAL, past, 'before-the-number'])]) {
      const first = reconcile([at(past)], [], { 'O1|0': old }, cals, win, (e) => e);
      expect(first.pushes).toEqual([]);
      expect(first.known['O1|0']).not.toBe(old);
      expect(reconcile(first.events, [], first.known, cals, win, (e) => e).pushes).toEqual([]);
      const p = reconcile([at(soon)], [], first.known, cals, win, (e) => e);
      expect(p.pushes).toMatchObject([{ op: 'save', save: { start: soon } }]);
    }
  });
  it('an old event with nothing remembered (forgotten by an older version) is taken as agreed, then its changes are seen', () => {
    const first = reconcile([at(past)], [], {}, cals, win, (e) => e);
    expect(first.pushes).toEqual([]);
    expect(first.events).toHaveLength(1);
    const p = reconcile([at(soon)], [], first.known, cals, win, (e) => e);
    expect(p.events).toHaveLength(1);
    expect(p.pushes).toMatchObject([{ op: 'save', save: { start: soon } }]);
  });
  it('inside the window nothing changed: an event the Mac no longer has is removed here', () => {
    const p = reconcile([at(soon)], [], { 'O1|0': fingerprint(at(soon)) }, cals, win, (e) => e);
    expect(p.events).toEqual([]);
    expect(p.pushes).toEqual([]);
  });
  it('an event of a calendar not kept in step this round is never deleted on the Mac', () => {
    const p = reconcile([], [], { 'O1|0': fingerprint(at(far, { calendarId: 'mac:OTHER' })) }, cals, win, (e) => e);
    expect(p.pushes).toEqual([]);
  });
});

describe('a calendar that sits a round out (it came back empty while iCloud refreshed it)', () => {
  const CAL2 = calendarIdFor('ICLOUD-2');
  const both = new Map([[CAL, 'ICLOUD-1'], [CAL2, 'ICLOUD-2']]);
  const theirs = mac({ ext: 'B1', calendar: 'ICLOUD-2', title: 'Seminar' });
  const start = () => reconcile([], [theirs], {}, both, W, decodeEvent);
  it('what is remembered of its events stays: a rename made here meanwhile is sent, not undone', () => {
    const s = start();
    expect(Object.keys(s.known)).toEqual(['B1|0']);
    const renamed = s.events.map((e) => ({ ...e, title: 'Seminar (room 5)' }));
    const out = reconcile(renamed, [], s.known, cals, W, decodeEvent); // (the round without it)
    expect(out.known).toEqual(s.known);
    expect(out.pushes).toEqual([]);
    const p = reconcile(out.events, [theirs], out.known, both, W, decodeEvent);
    expect(p.events.map((e) => e.title)).toEqual(['Seminar (room 5)']);
    expect(p.pushes).toMatchObject([{ op: 'save', key: 'B1|0', save: { title: 'Seminar (room 5)' } }]);
  });
  it('…and a delete made here meanwhile is carried out there (the event doesn’t come back)', () => {
    const s = start();
    const out = reconcile([], [], s.known, cals, W, decodeEvent);
    const p = reconcile(out.events, [theirs], out.known, both, W, decodeEvent);
    expect(p.events).toEqual([]);
    expect(p.pushes).toMatchObject([{ op: 'delete', key: 'B1|0' }]);
  });
});

describe('links and reminders through the Calendar app', () => {
  it('a link Worldline can’t open (message:, maps:) is left alone: nothing is pushed, round after round', () => {
    const m = [mac({ url: 'message:%3C1234@mail.example%3E' })];
    const s = imported(m);
    expect(s.events[0].url).toBeUndefined();
    const p = run(s.events, m, s.known);
    expect(p.pushes).toEqual([]);
  });
  it('an edit in Worldline to such an event saves without touching its link', () => {
    const m = [mac({ url: 'maps:?q=Bloor' })];
    const s = imported(m);
    const p = run([{ ...s.events[0], title: 'Group meeting (moved)' }], m, s.known);
    expect(p.pushes).toHaveLength(1);
    expect((p.pushes[0] as { save: { url?: string } }).save.url).toBeUndefined();
  });
  it('a web link taken out in Worldline is cleared on the Mac', () => {
    const m = [mac({ url: 'https://example.com/agenda' })];
    const s = imported(m);
    const { url: _u, ...noLink } = s.events[0];
    const p = run([noLink as CalEvent], m, s.known);
    expect((p.pushes[0] as { save: { url?: string } }).save.url).toBe('');
  });
  it('a new flight carries its three reminders to the Calendar app; a set reminder carries one; "none" clears', () => {
    const base = { id: 'w1', calendarId: CAL, title: 'AC 743 to San Francisco', start: t(22, 8), end: t(22, 13), allDay: false };
    const flight = { ...base, flight: { no: 'AC 743', from: 'YYZ', to: 'SFO', fromZone: 'America/Toronto', toZone: 'America/Los_Angeles' } };
    const save = (e: CalEvent) => (run([e], []).pushes[0] as { save: { alarms?: number[] } }).save.alarms;
    expect(save(flight as CalEvent)).toEqual([4320, 1440, 180]);
    expect(save({ ...base, alert: 30 } as CalEvent)).toEqual([30]);
    expect(save({ ...base, alert: null } as CalEvent)).toEqual([]);
    expect(save(base as CalEvent)).toBeUndefined();
  });
});

describe('the Mac in another time zone (after a flight)', () => {
  const cals = new Map([['mac:ICLOUD-1', 'ICLOUD-1']]);
  const day = new Date(2026, 7, 10).getTime(); // midnight where the Mac is now
  const win = { from: day - 40 * 86_400_000, to: day + 400 * 86_400_000 };
  // an all-day occurrence of a yearly series, as the Mac names it: by its own midnight that day
  const bday = (occ: number): MacEvent => ({ ext: 'B1', occ, calendar: 'ICLOUD-1', title: 'Sam’s birthday', start: day, end: day + 86_400_000 - 1000, all_day: true, recurring: true });
  it('an all-day occurrence keeps its reminder and isn’t swapped for a copy', () => {
    // as Worldline has it from before the flight: the same day, named by midnight five hours further west
    const before = day + 5 * 3_600_000;
    const mine: CalEvent = { ...fromMac(bday(day)), id: 'w1', alert: 1440, ext: { id: 'B1', occ: before } };
    const known = { [`B1|${before}`]: fingerprint(mine), [`a:B1|${before}`]: '1440' };
    const plan = reconcile([mine], [bday(day)], known, cals, win, decodeEvent);
    expect(plan.events).toHaveLength(1);
    expect(plan.events[0]).toMatchObject({ id: 'w1', alert: 1440, ext: { id: 'B1', occ: day } });
    expect(plan.pushes).toEqual([]);
    expect(Object.keys(plan.known).sort()).toEqual([`B1|${day}`, `a:B1|${day}`].sort());
  });
  it('another day of the same series is another occurrence', () => {
    const mine: CalEvent = { ...fromMac({ ...bday(day - 86_400_000), start: day - 86_400_000, end: day - 1000 }), id: 'w0' };
    const plan = reconcile([mine], [bday(day)], { [keyOf(mine.ext!)]: fingerprint(mine) }, cals, win, decodeEvent);
    expect(plan.events.map((e) => e.ext!.occ)).toEqual([day]); // (yesterday's is gone from the Mac; today's is new)
    expect(plan.events[0].id).not.toBe('w0');
  });
});

describe('a flight through the Calendar app, whatever its number looks like', () => {
  // rounds against a Calendar app that keeps what it is sent (as data/macCalendars.ts runs them)
  const rounds = (no: string | undefined, n = 8) => {
    const flight = { ...(no === undefined ? {} : { no }), from: 'YYZ', to: 'LHR', fromZone: 'America/Toronto', toZone: 'Europe/London' };
    const key = keyOf({ id: 'E1', occ: 0 }); // (a single event)
    const plain: CalEvent = { id: 'w1', calendarId: CAL, title: 'To London', start: t(20, 14), end: t(20, 22), allDay: false, notes: 'Seat 32A', ext: { id: 'E1', occ: 0 } };
    let events: CalEvent[] = [{ ...plain, flight }]; // (the flight was just set on it here)
    let m: MacEvent[] = [mac({ title: 'To London', end: t(20, 22), notes: 'Seat 32A' })];
    let known: Record<string, string> = { [key]: fingerprint(plain) };
    const saves: number[] = [];
    for (let i = 0; i < n; i++) {
      const plan = run(events, m, known);
      events = plan.events;
      known = plan.known;
      saves.push(plan.pushes.length);
      for (const p of plan.pushes) {
        if (p.op !== 'save') throw new Error(`unexpected ${p.op}`);
        m = m.map((e) => (e.ext === p.save.ext ? { ...e, title: p.save.title, start: p.save.start, end: p.save.end, notes: p.save.notes } : e));
        known[p.key] = p.fp;
      }
    }
    return { saves, macNotes: m[0].notes ?? '', here: events[0] };
  };
  it.each(['AC 856', 'ACA856', 'AC 856A', 'WS 12345', 'A·B 1', ' ac 856 ', undefined])('%s: written once, then nothing more — one line in the notes there, the notes here untouched', (no) => {
    const r = rounds(no);
    expect(r.saves).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.macNotes.match(/✈/g)).toHaveLength(1);
    expect(r.macNotes.startsWith('Seat 32A\n\n✈ ')).toBe(true);
    expect(r.here.notes).toBe('Seat 32A');
    expect(r.here.flight).toMatchObject({ from: 'YYZ', to: 'LHR' });
  });
  it('notes that already end in a flight line taken in as text: no second line is added', () => {
    const e: CalEvent = { id: 'w1', calendarId: CAL, title: 'To London', start: t(20, 14), end: t(20, 22), allDay: false, notes: 'Seat 32A\n\n✈ somebody’s own line → here', flight: { from: 'YYZ', to: 'LHR', fromZone: 'America/Toronto', toZone: 'Europe/London' } };
    const save = run([e], [], {}).pushes[0] as { save: { notes?: string } };
    expect(save.save.notes).toBe('Seat 32A\n\n✈ YYZ → LHR');
  });
});

describe('a series that repeats on another place’s clock', () => {
  const e = { id: 'x', calendarId: CAL, title: 'London call', start: t(20, 9), end: t(20, 10), timeZone: 'Europe/London' } as CalEvent;
  const rec = { freq: 'weekly', interval: 1 } as CalEvent['recurrence'];
  it('is saved with its zone; a single event or an all-day one is not', () => {
    expect(toSave({ ...e, recurrence: rec }, 'ICLOUD-1', decodeEvent).tz).toBe('Europe/London');
    expect(toSave(e, 'ICLOUD-1', decodeEvent).tz).toBeUndefined();
    expect(toSave({ ...e, recurrence: rec, allDay: true }, 'ICLOUD-1', decodeEvent).tz).toBeUndefined();
  });
});
