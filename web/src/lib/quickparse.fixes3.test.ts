// Quick add: the cases found by the third inspection (2026-12-19).
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { parseQuick } from './quickparse';
import { occurrences, encodeEvent } from './recurrence';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026, 10:00
const q = (s: string, now = NOW) => parseQuick(s, DEFAULT_CALENDARS, now);
const show = (s: string, now = NOW) => {
  const p = q(s, now);
  return `${p.title} | ${p.allDay ? format(p.start, 'yyyy-MM-dd') : `${format(p.start, 'yyyy-MM-dd HH:mm')}-${format(p.end, 'HH:mm')}`}`;
};
/** The first dates the event would have on the calendar. */
const first = (s: string, n = 3) => {
  const p = q(s);
  const master = encodeEvent({ id: 'm', calendarId: 'c', title: p.title, start: p.start, end: p.end, allDay: p.allDay, recurrence: p.recurrence });
  return occurrences(master, NOW.getTime(), NOW.getTime() + 120 * 86_400_000).slice(0, n).map((o) => format(o.start, 'MMM d HH:mm'));
};

describe('a repeat with "till / until / ends" an hour: the hours, not the series’ last day', () => {
  it.each([
    ['team sync every tuesday 2pm till 4pm', 'Team sync | 2026-12-15 14:00-16:00'],
    ['gym every monday 6pm until 7pm', 'Gym | 2026-12-14 18:00-19:00'],
    ['weekly seminar 3pm ends 4pm', 'Seminar | 2026-12-14 15:00-16:00'],
    ['office hours every monday 3 until 5', 'Office hours | 2026-12-14 15:00-17:00'],
    ['seminar every friday 10 until 11:30', 'Seminar | 2026-12-18 10:00-11:30'],
  ])('%s', (text, want) => {
    expect(show(text)).toBe(want);
    expect(q(text).recurrence?.until).toBeUndefined();
    expect(first(text)).toHaveLength(3); // (it goes on: there was none at all, or one)
  });
  it('a last day is still a last day, beside the hours too', () => {
    expect(q('gym every monday 6pm until dec 28').recurrence?.until).toBeDefined();
    expect(first('gym every monday 6pm until dec 28', 9)).toEqual(['Dec 14 18:00', 'Dec 21 18:00', 'Dec 28 18:00']);
    const both = q('team sync every tuesday 2pm till 4pm until jan 5');
    expect(format(both.end, 'HH:mm')).toBe('16:00');
    expect(format(both.recurrence!.until!, 'MMM d')).toBe('Jan 5');
    expect(q('standup every day until the 18th').recurrence?.until).toBeDefined();
  });
});

describe('initials are not timetable codes', () => {
  it.each([
    ['meeting with TR 3pm', 'Meeting with TR | 2026-12-14 15:00-16:00'],
    ['call MW at 3', 'Call MW | 2026-12-14 15:00-16:00'],
  ])('%s: one event', (text, want) => {
    expect(q(text).recurrence).toBeUndefined();
    expect(show(text)).toBe(want);
  });
  it('lunch with WF friday: on Friday, once', () => {
    const p = q('lunch with WF friday');
    expect(p.recurrence).toBeUndefined();
    expect(format(p.start, 'EEE')).toBe('Fri');
  });
  it.each([
    ['physics TR 2:30pm', [2, 4]],
    ['calc MWF 10am', [1, 3, 5]],
    ['MW 9am stats', [1, 3]],
    ['seminar TTh', [2, 4]],
    ['lab mtwrf 1pm', [1, 2, 3, 4, 5]],
  ])('%s is still a timetable', (text, days) => expect(q(text).recurrence?.byDay).toEqual(days));
});

describe('smaller ones', () => {
  it('"a month from today" on Jan 31 is the end of February, not Mar 3', () => {
    const jan31 = new Date(2027, 0, 31, 10, 0);
    expect(show('review a month from today', jan31)).toBe('Review | 2027-02-28');
    expect(show('review in 1 month', jan31)).toBe('Review | 2027-02-28');
    expect(show('review in 2 months', NOW)).toBe('Review | 2027-02-14');
  });
  it('"bills every 15th" repeats monthly on the 15th', () => {
    const p = q('bills every 15th');
    expect(p.title).toBe('Bills');
    expect(p.recurrence).toMatchObject({ freq: 'monthly', byMonthDay: [15] });
    expect(q('water plants every 2nd day').recurrence).toMatchObject({ freq: 'daily', interval: 2 });
  });
  it('"party tonight" typed at 11:10 pm is later tonight, not at 7 pm (already gone)', () => {
    expect(show('party tonight', new Date(2026, 11, 14, 23, 10))).toBe('Party | 2026-12-14 23:30-00:30');
    expect(show('party tonight', NOW)).toBe('Party | 2026-12-14 19:00-20:00');
  });
});
