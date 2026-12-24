// Repeating events and reminders: the cases found by the v0.20.11 code review. (Run in every time zone — `TZ=… npx
// vitest run` — the all-day ones bite far east of UTC, the clock-change ones where clocks change.)
import { describe, expect, it } from 'vitest';
import type { CalEvent } from '../data/types';
import { missedAlerts, upcomingAlerts } from './alerts';
import { countdown } from './deadlines';
import { removeEvent, updateEvent } from './mutate';
import { encodeEvent, expand, resolveEvent } from './recurrence';

const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
let n = 0;
const newId = () => `new${++n}`;
const allDay = (id: string, y: number, m: number, d: number, days: number, extra: Partial<CalEvent> = {}): CalEvent =>
  encodeEvent({ id, calendarId: 'personal', title: id, start: at(y, m, d), end: at(y, m, d + days), allDay: true, ...extra });
const timed = (id: string, start: number, extra: Partial<CalEvent> = {}): CalEvent => ({ id, calendarId: 'personal', title: id, start, end: start + 3_600_000, allDay: false, ...extra });
const days = (events: CalEvent[], from: number, to: number, title?: string) =>
  expand(events, from, to).filter((e) => !title || e.title === title).sort((a, b) => a.start - b.start).map((e) => new Date(e.start).toDateString().slice(4, 10));

describe('an all-day series, far from UTC', () => {
  it('one occurrence of a weekly all-day series can be changed in December (Auckland: 13 hours ahead)', () => {
    const list = [allDay('s', 2026, 12, 1, 1, { recurrence: { freq: 'weekly', interval: 1 } })];
    const occ = expand(list, at(2026, 12, 14), at(2026, 12, 16))[0];
    expect(new Date(occ.start).toDateString()).toBe('Tue Dec 15 2026');
    const r = updateEvent(list, occ.id, { title: 'Changed' }, 'this', newId);
    expect(r.events).toHaveLength(2);
    expect(expand(r.events, at(2026, 12, 14), at(2026, 12, 16)).map((e) => e.title)).toEqual(['Changed']);
    // and deleted from one occurrence on
    expect(days(removeEvent(list, occ.id, 'following'), at(2026, 12, 1), at(2027, 1, 1))).toEqual(['Dec 01', 'Dec 08']);
  });
  it('“this and following” on a two-day all-day series keeps it two days long across the spring clock change', () => {
    const list = [allDay('s', 2027, 3, 13, 2, { recurrence: { freq: 'weekly', interval: 1 } })]; // (Mar 14 2027: clocks go forward in Toronto)
    const occ = expand(list, at(2027, 3, 20), at(2027, 3, 21))[0];
    const r = updateEvent(list, occ.id, { title: 'Later ones' }, 'following', newId);
    const later = expand(r.events, at(2027, 3, 27), at(2027, 3, 28)).find((e) => e.title === 'Later ones')!;
    expect([new Date(later.start).toDateString(), new Date(later.end).toDateString()]).toEqual(['Sat Mar 27 2027', 'Mon Mar 29 2027']);
  });
});

describe('a whole series changed at once', () => {
  it('all-day → timed: the skipped day stays skipped, the changed one isn’t doubled, each is an hour long', () => {
    let list = [allDay('s', 2026, 11, 2, 1, { recurrence: { freq: 'daily', interval: 1 } })];
    const occs = expand(list, at(2026, 11, 2), at(2026, 11, 7));
    list = removeEvent(list, occs[1].id, 'this'); // Nov 3 skipped
    list = updateEvent(list, occs[2].id, { title: 'Moved one' }, 'this', newId).events; // Nov 4 changed
    const r = updateEvent(list, occs[4].id, { allDay: false, start: at(2026, 11, 6, 9), end: at(2026, 11, 6, 10) }, 'all', newId);
    const shown = expand(r.events, at(2026, 11, 2), at(2026, 11, 7)).sort((a, b) => a.start - b.start);
    expect(shown.filter((e) => e.title === 's').map((e) => new Date(e.start).toString().slice(4, 21))).toEqual(['Nov 02 2026 09:00', 'Nov 05 2026 09:00', 'Nov 06 2026 09:00']);
    expect(shown.filter((e) => e.title === 's').every((e) => e.end - e.start === 3_600_000)).toBe(true);
    expect(shown.filter((e) => e.title === 'Moved one')).toHaveLength(1);
    expect(r.events.find((e) => e.id === 's')!.timeZone).toBeTruthy();
    expect(resolveEvent(r.events, r.id)?.start).toBe(at(2026, 11, 6, 9));
  });
  it('timed → all-day: likewise', () => {
    let list: CalEvent[] = [timed('s', at(2026, 11, 2, 15), { recurrence: { freq: 'daily', interval: 1 }, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })];
    const occs = expand(list, at(2026, 11, 2), at(2026, 11, 7)).sort((a, b) => a.start - b.start);
    list = removeEvent(list, occs[1].id, 'this');
    const r = updateEvent(list, occs[3].id, { allDay: true, start: at(2026, 11, 5), end: at(2026, 11, 6) }, 'all', newId);
    expect(days(r.events, at(2026, 11, 2), at(2026, 11, 7))).toEqual(['Nov 02', 'Nov 04', 'Nov 05', 'Nov 06']);
    expect(r.events[0].timeZone).toBeUndefined();
  });
  it('the 2nd Tuesday of each month, dragged a day later: every month moves to its 2nd Wednesday (none is lost)', () => {
    const list = [timed('s', at(2026, 10, 13, 10), { recurrence: { freq: 'monthly', interval: 1, byDay: [2], nth: 2 } })];
    const occ = expand(list, at(2026, 11, 1), at(2026, 12, 1))[0];
    expect(new Date(occ.start).toDateString()).toBe('Tue Nov 10 2026');
    const r = updateEvent(list, occ.id, { start: at(2026, 11, 11, 10), end: at(2026, 11, 11, 11) }, 'all', newId);
    expect(expand(r.events, at(2026, 10, 1), at(2027, 1, 1)).sort((a, b) => a.start - b.start).map((e) => new Date(e.start).toDateString())).toEqual(['Wed Oct 14 2026', 'Wed Nov 11 2026', 'Wed Dec 09 2026']);
    expect(resolveEvent(r.events, r.id)?.start).toBe(at(2026, 11, 11, 10));
  });
  it('the 15th of each month, dragged to the 17th', () => {
    const list = [timed('s', at(2026, 10, 15, 10), { recurrence: { freq: 'monthly', interval: 1, byMonthDay: [15] } })];
    const occ = expand(list, at(2026, 11, 1), at(2026, 12, 1))[0];
    const r = updateEvent(list, occ.id, { start: at(2026, 11, 17, 10), end: at(2026, 11, 17, 11) }, 'all', newId);
    expect(days(r.events, at(2026, 10, 1), at(2027, 1, 1))).toEqual(['Oct 17', 'Nov 17', 'Dec 17']);
  });
});

describe('looking an occurrence up by its id', () => {
  const list = [timed('s', at(2026, 11, 2, 15), { recurrence: { freq: 'daily', interval: 1, until: at(2026, 11, 10, 23) } })];
  it('an id from before the series was moved (same day, another time) names nothing', () => {
    expect(resolveEvent(list, `s@${at(2026, 11, 4, 15)}`)?.start).toBe(at(2026, 11, 4, 15));
    expect(resolveEvent(list, `s@${at(2026, 11, 4, 9)}`)).toBeUndefined();
  });
  it('nor does one after the series has ended', () => {
    expect(resolveEvent(list, `s@${at(2026, 11, 20, 15)}`)).toBeUndefined();
  });
  it('a deadline at exactly midnight is in the day it starts (it has no length)', () => {
    const d = [timed('d', at(2026, 11, 5), { end: at(2026, 11, 5), kind: 'deadline' })];
    expect(expand(d, at(2026, 11, 5), at(2026, 11, 6))).toHaveLength(1);
    expect(expand(d, at(2026, 11, 4), at(2026, 11, 5))).toHaveLength(0);
  });
});

describe('reminders', () => {
  const cals = [{ id: 'personal', name: 'Personal', color: '#000', visible: true, account: 'Local' }];
  const d = { alertMin: 10, alertAllDayMin: null, alertDeadlineMin: null };
  it('a changed travel time is another reminder (another key), at its own time', () => {
    const a = upcomingAlerts([timed('e', at(2026, 11, 5, 15), { travelMin: 30 })], cals, d, at(2026, 11, 5), at(2026, 11, 6))[0];
    const b = upcomingAlerts([timed('e', at(2026, 11, 5, 15), { travelMin: 60 })], cals, d, at(2026, 11, 5), at(2026, 11, 6))[0];
    expect([a.at, b.at]).toEqual([at(2026, 11, 5, 14, 20), at(2026, 11, 5, 13, 50)]);
    expect(a.key).not.toBe(b.key);
  });
  it('an all-day event’s 9 AM reminder is at 9 AM by the clock', () => {
    const a = upcomingAlerts([allDay('e', 2026, 11, 5, 1, { alert: -540 })], cals, d, at(2026, 11, 5), at(2026, 11, 6))[0];
    expect(a.at).toBe(at(2026, 11, 5, 9));
  });
  it('missed while asleep: shown on waking if what it’s for hasn’t started', () => {
    const now = at(2026, 11, 5, 7);
    const list = [
      { key: 'a', at: at(2026, 11, 5, 3), start: at(2026, 11, 5, 9), title: 'Flight', body: '', eventId: 'a' }, // missed, still ahead
      { key: 'b', at: at(2026, 11, 5, 2), start: at(2026, 11, 5, 2, 30), title: 'Over', body: '', eventId: 'b' }, // missed, already over
      { key: 'c', at: at(2026, 11, 5, 6, 58), start: at(2026, 11, 5, 8), title: 'Just now', body: '', eventId: 'c' }, // (the Mac itself shows this one)
      { key: 'd', at: at(2026, 11, 4, 22), start: at(2026, 11, 5, 9), title: 'Before sleeping', body: '', eventId: 'd' },
    ];
    expect(missedAlerts(list, at(2026, 11, 4, 23), now, 5 * 60_000).map((a) => a.key)).toEqual(['a']);
  });
  it('“overdue” counts time passed: two minutes after a 23:59 deadline isn’t a day', () => {
    const e = timed('d', at(2026, 11, 5, 23, 59), { kind: 'deadline' });
    expect(countdown(e, at(2026, 11, 6, 0, 1))).toBe('Overdue · 2 min');
    expect(countdown(e, at(2026, 11, 6, 5))).toBe('Overdue · 5 h');
    expect(countdown(e, at(2026, 11, 8, 12))).toBe('Overdue · 3 days');
  });
});

describe('a whole series changed by a typed command (named by the series’ own id)', () => {
  // Weekly Gym, Mondays 18:00 from Dec 7; Dec 21 skipped; Dec 28 moved to 20:00.
  const gym = () => {
    let list: CalEvent[] = [timed('gym', at(2026, 12, 7, 18), { title: 'Gym', recurrence: { freq: 'weekly', interval: 1, byDay: [1] } })];
    const on = (d: number) => expand(list, at(2026, 12, d), at(2026, 12, d + 1)).find((e) => e.title === 'Gym')!;
    list = removeEvent(list, on(21).id, 'this');
    list = updateEvent(list, on(28).id, { start: at(2026, 12, 28, 20), end: at(2026, 12, 28, 21) }, 'this', newId).events;
    return list;
  };
  const shown = (list: CalEvent[]) =>
    expand(list, at(2026, 12, 7), at(2027, 1, 6)).filter((e) => e.title === 'Gym').sort((a, b) => a.start - b.start).map((e) => `${new Date(e.start).toDateString().slice(4, 10)} ${new Date(e.start).getHours()}`);
  it('"push all gym sessions 1 hour later": the skipped day stays skipped, the moved one isn’t doubled', () => {
    const list = gym();
    expect(shown(list)).toEqual(['Dec 07 18', 'Dec 14 18', 'Dec 28 20', 'Jan 04 18']);
    const r = updateEvent(list, 'gym', { start: at(2026, 12, 7, 19), end: at(2026, 12, 7, 20), allDay: false }, 'this', newId);
    expect(shown(r.events)).toEqual(['Dec 07 19', 'Dec 14 19', 'Dec 28 20', 'Jan 04 19']);
  });
  it('"move weekly gym to tuesdays at 7": the same, a day later', () => {
    const r = updateEvent(gym(), 'gym', { start: at(2026, 12, 8, 19), end: at(2026, 12, 8, 20), allDay: false, recurrence: { freq: 'weekly', interval: 1, byDay: [2] } }, 'this', newId);
    expect(shown(r.events)).toEqual(['Dec 08 19', 'Dec 15 19', 'Dec 28 20', 'Jan 05 19']);
  });
  it('a change that isn’t to its time (a new title) leaves its dates alone; a single event is patched as ever', () => {
    const r = updateEvent(gym(), 'gym', { title: 'Gym' , location: 'AC' }, 'this', newId);
    expect(shown(r.events)).toEqual(['Dec 07 18', 'Dec 14 18', 'Dec 28 20', 'Jan 04 18']);
    const one = updateEvent([timed('x', at(2026, 12, 9, 9))], 'x', { start: at(2026, 12, 9, 11), end: at(2026, 12, 9, 12) }, 'this', newId);
    expect(new Date(one.events[0].start).getHours()).toBe(11);
  });
  it('an all-day series pushed a day: its skipped day moves with it', () => {
    let list = [allDay('s', 2026, 12, 1, 1, { recurrence: { freq: 'weekly', interval: 1 } })];
    list = removeEvent(list, expand(list, at(2026, 12, 8), at(2026, 12, 9))[0].id, 'this');
    expect(days(list, at(2026, 12, 1), at(2026, 12, 24))).toEqual(['Dec 01', 'Dec 15', 'Dec 22']);
    const m = list.find((e) => e.id === 's')!;
    const local = resolveEvent(list, 's')!;
    const r = updateEvent(list, 's', { start: at(2026, 12, 2), end: at(2026, 12, 3), allDay: true }, 'this', newId);
    expect(m && local).toBeTruthy();
    expect(days(r.events, at(2026, 12, 1), at(2026, 12, 25))).toEqual(['Dec 02', 'Dec 16', 'Dec 23']);
  });
});

// (fourth inspection, 2026-12-19)
import { parseCommand } from './commands';
import { DEFAULT_CALENDARS } from '../data/mock';
describe('a series on two weekdays, one of them moved by a typed command', () => {
  // Gym, Mondays and Wednesdays 18:00 from Mon Dec 7; Wed Dec 23 and Mon Dec 28 skipped.
  const gym = (first = 7) => {
    let list: CalEvent[] = [timed('gym', at(2026, 12, first, 18), { title: 'Gym', recurrence: { freq: 'weekly', interval: 1, byDay: [1, 3] } })];
    const on = (d: number) => expand(list, at(2026, 12, d), at(2026, 12, d + 1)).find((e) => e.title === 'Gym')!;
    list = removeEvent(list, on(23).id, 'this');
    list = removeEvent(list, on(28).id, 'this');
    return list;
  };
  const shown = (list: CalEvent[]) => days(list, at(2026, 12, 14), at(2027, 1, 7), 'Gym');
  const run = (list: CalEvent[], text: string) => {
    const now = new Date(2026, 11, 14, 10, 0);
    const masters = list.filter((e) => e.recurrence);
    const cmd = parseCommand(text, expand(list, now.getTime(), now.getTime() + 60 * 86_400_000), DEFAULT_CALENDARS, now, masters)!;
    expect(cmd?.series, text).toBe(true);
    let out = list;
    for (const m of cmd.matches) out = updateEvent(out, m.id, cmd.plan(m)! as Partial<CalEvent>, 'this', newId).events;
    return out;
  };
  it('"move weekly gym on mondays to tuesdays": Wednesday’s skipped day stays skipped, Monday’s moves to Tuesday', () => {
    expect(shown(gym())).toEqual(['Dec 14', 'Dec 16', 'Dec 21', 'Dec 30', 'Jan 04', 'Jan 06']);
    expect(shown(run(gym(), 'move weekly gym on mondays to tuesdays'))).toEqual(['Dec 15', 'Dec 16', 'Dec 22', 'Dec 30', 'Jan 05', 'Jan 06']);
  });
  it('…the same when the series’ first day is on the weekday that stays', () => {
    const list = gym(9); // (starts Wed Dec 9)
    const out = run(list, 'move weekly gym on mondays to tuesdays');
    expect(new Date(out.find((e) => e.id === 'gym')!.start).toDateString()).toBe('Wed Dec 09 2026');
    expect(shown(out)).toEqual(['Dec 15', 'Dec 16', 'Dec 22', 'Dec 30', 'Jan 05', 'Jan 06']);
  });
  it('…and its twin: pushing the whole series a day moves every skipped day with it', () => {
    expect(shown(run(gym(), 'push all gym sessions 1 day later'))).toEqual(['Dec 15', 'Dec 17', 'Dec 22', 'Dec 31', 'Jan 05']);
  });
  it('"extend all gym sessions by 30 minutes" changes the series, not a copy of each day', () => {
    const list = gym();
    const out = run(list, 'extend all gym sessions by 30 minutes');
    expect(out).toHaveLength(list.length);
    const m = out.find((e) => e.id === 'gym')!;
    expect((m.end - m.start) / 60_000).toBe(90);
    expect(shown(out)).toEqual(shown(list));
  });
  it('…and its twin: "extend gym by 30 minutes" is the next one only', () => {
    const now = new Date(2026, 11, 14, 10, 0);
    const list = gym();
    const cmd = parseCommand('extend gym by 30 minutes', expand(list, now.getTime(), now.getTime() + 60 * 86_400_000), DEFAULT_CALENDARS, now, list.filter((e) => e.recurrence))!;
    expect([cmd.kind, !!cmd.series, !!cmd.all]).toEqual(['resize', false, false]);
  });
});
