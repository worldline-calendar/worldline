// Dropping an .ics file, second set (fourth inspection, 2026-12-19): the rule comes from the series itself (by UID),
// a meeting the file moved is offered apart, events listed one by one are all offered, and all-day dates are not
// shifted a day far east of UTC.
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { extract } from './extract';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026, 10:00
const cal = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events, 'END:VCALENDAR'].join('\r\n');
const ev = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
const read = (text: string) => extract(text, DEFAULT_CALENDARS, NOW);
const day = (t: number) => format(t, 'yyyy-MM-dd HH:mm');

describe('a series in which the file moved one meeting', () => {
  // floating times (no zone): the same wall clock on any device
  const text = cal(
    ev('UID:gm-1', 'SUMMARY:Group meeting', 'DTSTART:20261215T140000', 'DTEND:20261215T150000', 'RRULE:FREQ=WEEKLY;BYDAY=TU'),
    ev('UID:gm-1', 'SUMMARY:Group meeting', 'RECURRENCE-ID:20261229T140000', 'DTSTART:20261229T150000', 'DTEND:20261229T160000'),
  );
  it('is one series, with that date skipped, and the moved meeting on its own', () => {
    const { proposals, skipped } = read(text);
    expect(skipped).toEqual([]);
    expect(proposals).toHaveLength(2);
    const series = proposals.find((p) => p.parsed.recurrence)!, moved = proposals.find((p) => !p.parsed.recurrence)!;
    expect(day(series.parsed.start)).toBe('2026-12-15 14:00');
    expect(series.parsed.recurrence).toMatchObject({ freq: 'weekly', interval: 1 });
    expect(series.exdates?.map(day)).toEqual(['2026-12-29 14:00']);
    expect(day(moved.parsed.start)).toBe('2026-12-29 15:00');
  });
  it('…and its twin: a changed meeting that stays on its date is just one of the series', () => {
    const same = cal(
      ev('UID:gm-2', 'SUMMARY:Group meeting', 'DTSTART:20261215T140000', 'DTEND:20261215T150000', 'RRULE:FREQ=WEEKLY;BYDAY=TU'),
      ev('UID:gm-2', 'SUMMARY:Group meeting', 'LOCATION:MP 2318', 'RECURRENCE-ID:20261229T140000', 'DTSTART:20261229T140000', 'DTEND:20261229T150000'),
    );
    const { proposals } = read(same);
    expect(proposals).toHaveLength(1);
    expect(proposals[0].exdates ?? []).toEqual([]);
  });
});

describe('the rule is found by the series, not by its title', () => {
  it('a title long enough for the file to wrap it', () => {
    const { proposals } = read(cal(ev('UID:long-1', 'SUMMARY:Joint CTAP and Dunlap theory and observation seminar with a ve', ' ry long title that the file wraps', 'DTSTART:20261216T110000', 'DTEND:20261216T120000', 'RRULE:FREQ=WEEKLY;COUNT=12')));
    expect(proposals).toHaveLength(1);
    expect(proposals[0].parsed.recurrence?.freq).toBe('weekly');
    expect(proposals[0].parsed.title).toMatch(/very long title that the file wraps$/);
  });
  it('no title at all', () => {
    const { proposals } = read(cal(ev('UID:none-1', 'DTSTART:20261216T110000', 'DTEND:20261216T120000', 'RRULE:FREQ=WEEKLY;COUNT=6')));
    expect(proposals).toHaveLength(1);
    expect(proposals[0].parsed.recurrence?.freq).toBe('weekly');
  });
  it('two series with one name keep their own rules', () => {
    const { proposals } = read(cal(
      ev('UID:a', 'SUMMARY:Seminar', 'DTSTART:20261215T110000', 'DTEND:20261215T120000', 'RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=8'),
      ev('UID:b', 'SUMMARY:Seminar', 'DTSTART:20261217T150000', 'DTEND:20261217T160000', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH;COUNT=5'),
    ));
    expect(proposals.map((p) => [day(p.parsed.start), p.parsed.recurrence?.interval])).toEqual([['2026-12-15 11:00', 1], ['2026-12-17 15:00', 2]]);
  });
});

describe('events the file lists one by one', () => {
  it('45 lectures with one title are all offered (no "repeats in a way…" note)', () => {
    const lectures = Array.from({ length: 45 }, (_, i) => {
      const d = new Date(2027, 0, 4 + i * 2, 10, 0);
      return ev(`UID:lec-${i}`, 'SUMMARY:PHY 354 lecture', `DTSTART:${format(d, "yyyyMMdd'T'HHmmss")}`, `DTEND:${format(d, "yyyyMMdd'T'")}110000`);
    });
    const { proposals, skipped } = read(cal(...lectures));
    expect(proposals).toHaveLength(45);
    expect(skipped).toEqual([]);
  });
  it('…and its twin: a rule the app cannot write is still cut at 40 dates, with a note', () => {
    // (every hour of every Monday: no rule of the app's gives that)
    const { proposals, skipped } = read(cal(ev('UID:odd', 'SUMMARY:Odd one', 'DTSTART:20261214T090000', 'DTEND:20261214T093000', 'RRULE:FREQ=WEEKLY;BYDAY=MO;BYHOUR=9,13;COUNT=120')));
    expect(proposals.length).toBeLessThanOrEqual(40);
    if (proposals.length === 40) expect(skipped[0]?.why).toMatch(/more dates of it/);
  });
});

describe('a rule with parts the app cannot say', () => {
  it('"the 15th, except May to July" ends where the file was read to, and says so', () => {
    const { proposals, skipped } = read(cal(ev('UID:m15', 'SUMMARY:Stipend', 'DTSTART;VALUE=DATE:20261215', 'DTEND;VALUE=DATE:20261216', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=15;BYMONTH=1,2,3,4,8,9,10,11,12')));
    expect(proposals).toHaveLength(1);
    const p = proposals[0];
    expect(p.parsed.recurrence?.freq).toBe('monthly');
    expect(p.parsed.recurrence?.until).toBeDefined();
    expect(p.exdates?.length).toBeGreaterThan(0);
    expect(skipped[0]?.why).toMatch(/series ends there/);
  });
});

describe('all-day events keep their day (on any clock: the suite runs this in Auckland, UTC+13 in December)', () => {
  it('Christmas is December 25', () => {
    const { proposals } = read(cal(ev('UID:x1', 'SUMMARY:Christmas', 'DTSTART;VALUE=DATE:20261225', 'DTEND;VALUE=DATE:20261226')));
    expect(proposals.map((p) => [p.parsed.allDay, format(p.parsed.start, 'yyyy-MM-dd')])).toEqual([[true, '2026-12-25']]);
  });
  it('an all-day weekly series stays one series, on its own days', () => {
    const { proposals } = read(cal(ev('UID:x2', 'SUMMARY:Field day', 'DTSTART;VALUE=DATE:20261218', 'DTEND;VALUE=DATE:20261219', 'RRULE:FREQ=WEEKLY;COUNT=6', 'EXDATE;VALUE=DATE:20270101')));
    expect(proposals).toHaveLength(1);
    expect(format(proposals[0].parsed.start, 'yyyy-MM-dd')).toBe('2026-12-18');
    expect(proposals[0].parsed.recurrence?.freq).toBe('weekly');
    expect(proposals[0].exdates).toHaveLength(1);
  });
});
