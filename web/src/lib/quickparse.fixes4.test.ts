// Quick add: the cases found by the fourth inspection (2026-12-19).
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { parseQuick } from './quickparse';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026, 10:00
const q = (s: string) => parseQuick(s, DEFAULT_CALENDARS, NOW);
const show = (s: string) => {
  const p = q(s);
  return `${p.title} | ${p.allDay ? format(p.start, 'yyyy-MM-dd') : `${format(p.start, 'yyyy-MM-dd HH:mm')}-${format(p.end, 'HH:mm')}`}`;
};
const until = (s: string) => { const u = q(s).recurrence?.until; return u === undefined ? undefined : format(u, 'yyyy-MM-dd'); };

describe('two letters are a person unless the sentence reads like a timetable', () => {
  it.each(['ping TR', 'remind MW', 'thank MW', 'invite WF', 'lunch TR', 'coffee TR 3pm', 'sync w TR 3pm', '1:1 TR 3pm', 'dinner mw 7pm', 'TR meeting 3pm', 'MW thesis draft friday', 'meeting with TR 3pm', 'call TR at 3', 'reply to TR'])('%s: no series', (text) => {
    const p = q(text);
    expect(p.recurrence).toBeUndefined();
    expect(p.title.toLowerCase()).toMatch(/\b(?:tr|mw|wf)\b/);
  });
  it.each([
    ['physics TR 2:30pm', [2, 4]],
    ['seminar TR 3:30pm', [2, 4]],
    ['PHY 354 TR 10am', [2, 4]],
    ['MW 9am stats', [1, 3]],
    ['gym MW 7am', [1, 3]],
    ['lab WF', [3, 5]],
    ['calc MWF 10am', [1, 3, 5]],
    ['coffee MWF 3pm', [1, 3, 5]],
  ])('…and their twins, still timetables: %s', (text, days) => expect(q(text).recurrence?.byDay).toEqual(days));
});

describe('"until" a number that is not an hour', () => {
  it('"gym every monday 6 until 15" ends on the 15th; the hours are an hour', () => {
    const p = q('gym every monday 6 until 15');
    expect((p.end - p.start) / 3_600_000).toBeLessThanOrEqual(1);
    expect(until('gym every monday 6 until 15')).toBe('2026-12-15');
  });
  it('"gym every monday 6pm until 3 weeks from now" is 6 to 7', () => {
    expect(show('gym every monday 6pm until 3 weeks from now')).toBe('Gym | 2026-12-14 18:00-19:00');
  });
  it('"weekly seminar 3pm ends at 4" is 3 to 4, with no last day', () => {
    expect(show('weekly seminar 3pm ends at 4')).toBe('Seminar | 2026-12-14 15:00-16:00');
    expect(until('weekly seminar 3pm ends at 4')).toBeUndefined();
  });
  it('"until 10 january" and "until 20 december": the day before a month is a date', () => {
    expect(until('gym every monday 6pm until 10 january')).toBe('2027-01-10');
    expect(show('gym every monday 6pm until 10 january')).toBe('Gym | 2026-12-14 18:00-19:00');
    expect(until('pills every day 8am until 20 december')).toBe('2026-12-20');
  });
  it('"until 2027" ends with 2026', () => {
    expect(until('yoga every tue 6pm until 2027')).toBe('2026-12-31');
  });
  it.each([
    ['office hours every monday 3 until 5', 'Office hours | 2026-12-14 15:00-17:00'],
    ['team sync every tuesday 2pm till 4pm', 'Team sync | 2026-12-15 14:00-16:00'],
    ['tutoring every wed 4 till 6 until april 8', 'Tutoring | 2026-12-16 16:00-18:00'],
  ])('…and their twins, still hours: %s', (text, want) => expect(show(text)).toBe(want));
});

describe('"every Nth …"', () => {
  it('"backup every 2nd weekend" is not the 2nd of each month', () => {
    const p = q('backup every 2nd weekend');
    expect(p.recurrence?.byMonthDay).toBeUndefined();
    expect(p.title).not.toMatch(/^Backup weekend$/);
  });
  it('"anniversary every 4th of july" is yearly on July 4', () => {
    const p = q('anniversary every 4th of july');
    expect([p.title, p.recurrence?.freq, format(p.start, 'MM-dd')]).toEqual(['Anniversary', 'yearly', '07-04']);
  });
  it('"haircut every 6th week" is every six weeks', () => {
    const p = q('haircut every 6th week');
    expect([p.title, p.recurrence?.freq, p.recurrence?.interval]).toEqual(['Haircut', 'weekly', 6]);
  });
  it('"pay every 15th and 30th" keeps "every" out of the title', () => {
    const p = q('pay every 15th and 30th');
    expect([p.title, p.recurrence?.byMonthDay]).toEqual(['Pay', [15, 30]]);
  });
  it.each([
    ['bills every 15th', { freq: 'monthly', byMonthDay: [15] }],
    ['standup every 2nd day', { freq: 'daily', interval: 2 }],
    ['review every 3rd month', { freq: 'monthly', interval: 3 }],
    ['sync every 2nd friday', { freq: 'monthly', nth: 2, byDay: [5] }],
    ['sync every second friday', { freq: 'weekly', interval: 2 }],
  ])('…and their twins: %s', (text, want) => expect(q(text).recurrence).toMatchObject(want));
});

describe('"now" and "noon" beside a real time', () => {
  it('"seminar now in room 1210 on Thursday at 3pm" is Thursday at 3', () => {
    expect(show('seminar now in room 1210 on Thursday at 3pm')).toBe('Seminar | 2026-12-17 15:00-16:00');
  });
  it('…and its twin: "call mom now" is now', () => {
    expect(show('call mom now')).toBe('Call mom | 2026-12-14 10:00-11:00');
  });
  it('"office hours friday between noon and 2pm" is noon to 2', () => {
    expect(show('office hours friday between noon and 2pm')).toBe('Office hours | 2026-12-18 12:00-14:00');
    expect(show('lunch friday noon to 1')).toBe('Lunch | 2026-12-18 12:00-13:00');
  });
  it('…and its twin: "lunch friday at noon" is an hour at noon', () => {
    expect(show('lunch friday at noon')).toBe('Lunch | 2026-12-18 12:00-13:00');
  });
});
