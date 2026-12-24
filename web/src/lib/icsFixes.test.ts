// Calendar files (.ics), read and written: the cases found by the v0.20.11 code review.
import { describe, expect, it } from 'vitest';
import { parseIcs } from './ics';
import { toIcs } from './icsExport';
import type { CalEvent } from '../data/types';

const from = new Date(2026, 0, 1).getTime(), to = new Date(2027, 0, 1).getTime();
const file = (...vevents: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...vevents.flatMap((v) => ['BEGIN:VEVENT', ...v, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
const read = (...vevents: string[][]) => parseIcs(file(...vevents), 'c', from, to).events;

describe('reading a calendar file', () => {
  it('a date listed on its own (RDATE) that the repeat rule gives anyway is one occurrence, not two', () => {
    const weekly = ['UID:w', 'SUMMARY:Group meeting', 'DTSTART:20260302T190000Z', 'DTEND:20260302T200000Z', 'RRULE:FREQ=WEEKLY;COUNT=6'];
    const plain = read(weekly);
    expect(plain).toHaveLength(6);
    const twice = read([...weekly, 'RDATE:20260316T190000Z']); // (the third Monday: already one of the six)
    expect(twice.map((e) => e.start)).toEqual(plain.map((e) => e.start));
    expect(new Set(twice.map((e) => e.id)).size).toBe(6);
    const extra = read([...weekly, 'RDATE:20260318T190000Z,20260316T190000Z']); // (a Wednesday besides)
    expect(extra).toHaveLength(7);
  });
  it('a repeat rule that never matches costs nothing (it took seconds each; a hundred froze the app)', () => {
    const never = (i: number) => [`UID:n${i}`, 'SUMMARY:Never', 'DTSTART:20200101T090000Z', 'DTEND:20200101T100000Z', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'];
    const t0 = performance.now();
    const events = read(...Array.from({ length: 100 }, (_, i) => never(i)), ['UID:ok', 'SUMMARY:Weekly', 'DTSTART:20200106T090000Z', 'DTEND:20200106T100000Z', 'RRULE:FREQ=WEEKLY']);
    expect(performance.now() - t0).toBeLessThan(3000); // (was ~5 minutes)
    expect(events.every((e) => e.title === 'Weekly')).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(52);
  });
  it('rules with long gaps and old starts still give their dates', () => {
    const leap = read(['UID:l', 'SUMMARY:Leap day', 'DTSTART;VALUE=DATE:19960229', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29']);
    expect(leap).toEqual([]); // (2026 has none)
    const y28 = parseIcs(file(['UID:l', 'SUMMARY:Leap day', 'DTSTART;VALUE=DATE:19960229', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29']), 'c', new Date(2028, 0, 1).getTime(), new Date(2029, 0, 1).getTime()).events;
    expect(y28.map((e) => new Date(e.start).getDate())).toEqual([29]);
    const daily = read(['UID:d', 'SUMMARY:Daily', 'DTSTART:19700101T120000Z', 'DTEND:19700101T123000Z', 'RRULE:FREQ=DAILY']);
    expect(daily.length).toBeGreaterThanOrEqual(365);
    const yearly = read(['UID:y', 'SUMMARY:Birthday', 'DTSTART;VALUE=DATE:19000704', 'RRULE:FREQ=YEARLY']);
    expect(yearly).toHaveLength(1);
    const monthly = read(['UID:m', 'SUMMARY:Last Friday', 'DTSTART:20100129T170000Z', 'DTEND:20100129T180000Z', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR']);
    expect(monthly).toHaveLength(12);
  });
  it('“\\\\n” in a title is a backslash and an n, not a line break', () => {
    expect(read(['UID:a', 'SUMMARY:C:\\\\new\\, old\\; done\\nnext', 'DTSTART:20260310T150000Z', 'DTEND:20260310T160000Z'])[0].title).toBe('C:\\new, old; done\nnext');
  });
  it('a day skipped as a date in a timed series is skipped', () => {
    const e = read(['UID:s', 'SUMMARY:Standup', 'DTSTART:20260302T140000Z', 'DTEND:20260302T143000Z', 'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;VALUE=DATE:20260304']);
    expect(e.map((x) => new Date(x.start).getUTCDate())).toEqual([2, 3, 5, 6]);
  });
  it('a series given only as a list of dates has all of them', () => {
    const e = read(['UID:r', 'SUMMARY:Colloquium', 'DTSTART:20260302T190000Z', 'DTEND:20260302T200000Z', 'RDATE:20260316T190000Z,20260406T190000Z', 'EXDATE:20260406T190000Z']);
    expect(e.map((x) => new Date(x.start).toISOString().slice(0, 10))).toEqual(['2026-03-02', '2026-03-16']);
    expect(e.every((x) => x.end - x.start === 3_600_000)).toBe(true);
  });
  it('two events with one UID, title and start get ids of their own', () => {
    const v = ['UID:dup', 'SUMMARY:Twice', 'DTSTART:20260310T150000Z', 'DTEND:20260310T160000Z'];
    const e = read(v, v);
    expect(e).toHaveLength(2);
    expect(new Set(e.map((x) => x.id)).size).toBe(2);
  });
  it('an event said to end in the year 9999 is cut to a few years', () => {
    const e = read(['UID:long', 'SUMMARY:Forever', 'DTSTART:20260310T150000Z', 'DTEND:99990101T000000Z'])[0];
    expect(e.end - e.start).toBeLessThanOrEqual(5 * 366 * 86_400_000);
  });
});

describe('writing a calendar file', () => {
  const ev = (more: Partial<CalEvent>): CalEvent => ({ id: 'e1', calendarId: 'c', title: 'Talk', start: Date.UTC(2026, 2, 10, 15), end: Date.UTC(2026, 2, 10, 16), allDay: false, ...more });
  it('a long line is never cut inside a character, and no line is over 75 bytes', () => {
    const title = 'Dinner 🎉🎉🎉 '.repeat(12) + 'é'.repeat(40);
    const ics = toIcs('Cal', [ev({ title })]);
    for (const line of ics.split('\r\n')) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
      expect(line).not.toMatch(/[\uD800-\uDBFF]$|^ ?[\uDC00-\uDFFF]/); // (half an emoji at a cut)
    }
    expect(parseIcs(ics, 'c', from, to).events[0].title).toBe(title.trim());
  });
  it('a set reminder is written (VALARM); none when turned off or left at the default', () => {
    expect(toIcs('Cal', [ev({ alert: 30 })])).toContain('BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Talk\r\nTRIGGER:-PT30M\r\nEND:VALARM');
    expect(toIcs('Cal', [ev({ alert: null })])).not.toContain('VALARM');
    expect(toIcs('Cal', [ev({})])).not.toContain('VALARM');
    // …and the file still reads back as one event
    expect(parseIcs(toIcs('Cal', [ev({ alert: 30 })]), 'c', from, to).events).toHaveLength(1);
  });
});
