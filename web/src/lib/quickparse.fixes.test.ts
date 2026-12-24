// Quick add: the cases found by the v0.20.11 code review. Typed on a Friday afternoon — every other parser test uses
// one reference time in the morning or evening, which is how "today's date lands next year" went unseen.
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { parseQuick } from './quickparse';
import { DEFAULT_CALENDARS } from '../data/mock';

const PM = new Date(2026, 11, 11, 14, 0); // Fri Dec 11 2026, 2:00 PM
const read = (s: string, now = PM) => {
  const p = parseQuick(s, DEFAULT_CALENDARS, now);
  return `${p.title} | ${format(p.start, p.allDay ? 'yyyy-MM-dd' : 'yyyy-MM-dd HH:mm')}`;
};

describe('today’s date, typed in the afternoon, is today', () => {
  it.each([
    ['report due dec 11', 'Report | 2026-12-11 17:00'],
    ['dentist dec 11', 'Dentist | 2026-12-11'],
    ['dec 11 dinner with sam 7pm', 'Dinner with sam | 2026-12-11 19:00'],
    ['call mom on the 11th', 'Call mom | 2026-12-11'],
    ['dentist dec 10', 'Dentist | 2027-12-10'], // (yesterday's date is still next year's)
    ['dentist dec 12', 'Dentist | 2026-12-12'],
  ])('%s', (text, want) => expect(read(text)).toBe(want));
  it('the last day of the month, on the last day of the month', () => {
    expect(read('pay rent end of month', new Date(2026, 11, 31, 14, 0))).toBe('Pay rent | 2026-12-31');
  });
});

describe('times', () => {
  it.each([
    ['dentist jan 5 11am', 'Dentist | 2027-01-05 11:00'], // (not the dictated "5 11 am" = 5:11)
    ['party dec 31 10pm', 'Party | 2026-12-31 22:00'],
    ['monday 6 30 pm dinner', 'Dinner | 2026-12-14 18:30'], // (dictated: still read)
    ['meeting tomorrow 07:30', 'Meeting | 2026-12-12 07:30'], // (24-hour clock: the morning)
    ['meeting tomorrow 7:30', 'Meeting | 2026-12-12 19:30'],
  ])('%s', (text, want) => expect(read(text)).toBe(want));
});

describe('names that look like days', () => {
  it.each([
    ['Call Sundar 3pm', 'Call Sundar | 2026-12-11 15:00'],
    ['lunch with Monda friday', 'Lunch with Monda | 2026-12-18 12:00'],
    ['dinner on Tursday 7pm', 'Dinner | 2026-12-17 19:00'], // (a misspelt day is still a day)
  ])('%s', (text, want) => expect(read(text)).toBe(want));
});

describe('a repeat “until <month>”', () => {
  it('ends when that month begins (it used to never end)', () => {
    const p = parseQuick('seminar every tuesday 3pm until april', DEFAULT_CALENDARS, PM);
    expect(format(p.recurrence!.until!, 'yyyy-MM-dd')).toBe('2027-03-31');
  });
  it('a full date still ends on that day', () => {
    const p = parseQuick('seminar every tuesday 3pm until april 20', DEFAULT_CALENDARS, PM);
    expect(format(p.recurrence!.until!, 'yyyy-MM-dd')).toBe('2027-04-20');
  });
});
