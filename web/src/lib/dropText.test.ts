// Drop on everyday writing: full stops that don't end a sentence, short text-message lines, "by" that isn't a deadline
// (the cases found by the third inspection, 2026-12-19).
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { extract } from './extract';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026, 10:00
const read = (s: string) => extract(s, DEFAULT_CALENDARS, NOW);
const one = (s: string) => {
  const r = read(s).proposals;
  expect(r, s).toHaveLength(1);
  return { kind: r[0].kind, title: r[0].parsed.title, when: format(r[0].parsed.start, 'MMM d HH:mm'), allDay: r[0].parsed.allDay };
};

describe('a full stop inside a sentence', () => {
  it.each([
    ['The talk is Thursday at 3 p.m.', 'Dec 17 15:00'],
    ['Your appointment is on Tuesday, January 12 at 9:15 a.m. at 123 Bloor St. W.', 'Jan 12 09:15'],
    ['The defence is on Dec. 18 at 2 pm in room 1318.', 'Dec 18 14:00'],
    ['Meeting on Jan. 8 at 10am with the committee.', 'Jan 8 10:00'],
    ['The group meeting is moved to Thursday, Dec. 17 at 2:30 p.m. in MP 2318.', 'Dec 17 14:30'],
    ['Defence on Dec 18 at 2pm, contact sam@astro.example.ca for the link.', 'Dec 18 14:00'],
    ['Defence on Dec 18 at 2pm, see www.ctap.example.ca for the room.', 'Dec 18 14:00'],
    ['Seminar Thursday at 3.30pm', 'Dec 17 15:30'],
    ['Lunch with Dr. Lee tomorrow at noon.', 'Dec 15 12:00'],
    ['Visit St. Michael’s clinic on Friday at 9am.', 'Dec 18 09:00'],
    ['The proposal v2.1 review is Friday at 2pm.', 'Dec 18 14:00'],
  ])('%s', (text, when) => {
    const r = one(text);
    expect(r.when).toBe(when);
    expect(r.allDay).toBe(false);
  });
  it('the title keeps its words: not "Lee", "Michael’s clinic", "18" or "1 review"', () => {
    expect(one('Lunch with Dr. Lee tomorrow at noon.').title).toMatch(/Dr\. Lee/);
    expect(one('Visit St. Michael’s clinic on Friday at 9am.').title).toMatch(/St\. Michael/);
    expect(one('The proposal v2.1 review is Friday at 2pm.').title).toMatch(/v2\.1 review/);
    expect(one('The defence is on Dec. 18 at 2 pm in room 1318.').title).toMatch(/defence/i);
  });
  it('two sentences are still two', () => {
    expect(read('The seminar is Thursday at 3 p.m. The reception is Friday at 5 p.m.').proposals).toHaveLength(2);
    expect(read('Lab meeting Wednesday at 10am. Journal club Thursday at 4pm.').proposals).toHaveLength(2);
  });
});

describe('a short line that ends in a time (a text message)', () => {
  it.each([
    ['Dentist tomorrow 3:30 pm', 'Dec 15 15:30'],
    ['Dinner Friday 7:30pm', 'Dec 18 19:30'],
    ['Group meeting Friday 14:30', 'Dec 18 14:30'],
    ['Lunch with Sam 12:30', 'Dec 14 12:30'],
    ['Defence rehearsal Thursday 10:00', 'Dec 17 10:00'],
    ['Your appointment: 1/8/2027 09:30', 'Jan 8 09:30'],
    ['The defence is on 12/18/2026 14:00', 'Dec 18 14:00'],
  ])('%s', (text, when) => expect(one(text).when).toBe(when));
  it('"Journal club today" is read', () => {
    expect(read('Journal club today').proposals).toHaveLength(1);
  });
  it('a chat’s own stamps are still left out: who wrote the next line and when, a bracketed time, a receipt’s', () => {
    expect(read('Maya Chen  2:14 PM\nsee you all soon').proposals).toEqual([]);
    expect(read('[10:42] Sam\nok sounds good').proposals).toEqual([]);
    expect(read('Thanks for your order\n11/22/2026 14:31\nTotal $12.50').proposals).toEqual([]);
    expect(read('Transaction date: 11/22/2026 14:31:07').proposals).toEqual([]);
    const chat = read('Maya Chen  2:14 PM\ndinner thursday at 7?').proposals;
    expect(chat).toHaveLength(1);
    expect(format(chat[0].parsed.start, 'MMM d HH:mm')).toBe('Dec 17 19:00');
  });
});

describe('"by" before a name is not a deadline', () => {
  it.each(['Seminar by Theo on Dec 18 at 2pm', 'talk by Walt friday 3pm', 'lecture by Lindgren Dec 18 2pm'])('%s: an event', (text) => expect(one(text).kind).toBe('event'));
  it.each(['Send the abstract by Friday', 'Abstracts are due by 5pm on Dec 18', 'Register by Dec 18'])('%s: still a deadline or a task', (text) => expect(one(text).kind).not.toBe('event'));
});

describe('more everyday shapes', () => {
  it('"between 9:00 a.m. and 12:00 p.m." is one stretch of time, not two things', () => {
    const r = read('The landlord will enter your unit on Wednesday, December 16, 2026 between 9:00 a.m. and 12:00 p.m. to inspect the smoke detectors.').proposals;
    expect(r).toHaveLength(1);
    expect([format(r[0].parsed.start, 'MMM d HH:mm'), format(r[0].parsed.end, 'HH:mm')]).toEqual(['Dec 16 09:00', '12:00']);
  });
  it('a time followed by a comma: "…at 7:00 p.m., Party Room. Proxies are due by Friday, December 18 at 5:00 p.m."', () => {
    const r = read('Annual General Meeting: Tuesday, December 22, 2026 at 7:00 p.m., Party Room. Proxies must be submitted to management by Friday, December 18 at 5:00 p.m.').proposals;
    expect(r.map((p) => format(p.parsed.start, 'MMM d HH:mm')).sort()).toEqual(['Dec 18 17:00', 'Dec 22 19:00']);
  });
  it('"Label: day and time (1.5 h)" keeps the label as its title; a chat’s "Name: message" still drops the name', () => {
    expect(one('Pre-proposal webinar: Wednesday, December 16, 2026, 1:00 pm EST (1.5 h).').title).toBe('Pre-proposal webinar');
    expect(one('Priya: dinner thursday at 7?').title).not.toMatch(/Priya/);
  });
  it('an address ends its sentence: "1080 Bathurst St. Please bring her vaccine record on Saturday."', () => {
    const r = read('Vaccines are booked for Saturday, December 19 at 10:40am with Dr. Wong, 1080 Bathurst St. Please bring her vaccine record.').proposals;
    expect(r.filter((p) => p.kind === 'event')).toHaveLength(1);
    expect(format(r[0].parsed.start, 'MMM d HH:mm')).toBe('Dec 19 10:40');
  });
  it('a shop receipt’s stamp is not a plan', () => {
    expect(read('LOBLAWS #1023  — 12/13/2026 14:31\nBANANAS        1.29\nTOTAL          6.93').proposals).toEqual([]);
  });
});

describe('a dropped calendar file (.ics): its repeat rules', () => {
  const NOW2 = new Date(2026, 11, 14, 10, 0);
  const ics = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const drop = (text: string) => extract(text, DEFAULT_CALENDARS, NOW2);
  /** The dates the proposal would put on the calendar (as the store would make it), up to `n`. */
  const dates = async (p: ReturnType<typeof drop>['proposals'][number], n = 8) => {
    const { occurrences, encodeEvent } = await import('./recurrence');
    const master = encodeEvent({ id: 'm', calendarId: 'c', title: p.parsed.title, start: p.parsed.start, end: p.parsed.end, allDay: p.parsed.allDay, recurrence: p.parsed.recurrence, exdates: p.exdates, timeZone: p.parsed.timeZone });
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', month: 'short', day: 'numeric' }); // (the files' own clock, wherever this runs)
    return occurrences(master, NOW2.getTime() - 86_400_000, NOW2.getTime() + 500 * 86_400_000).slice(0, n).map((o) => day.format(o.start));
  };
  it('"4 times" is four dates, not for ever', async () => {
    const r = drop(ics('UID:a', 'SUMMARY:Reading group', 'DTSTART:20261215T190000Z', 'DTEND:20261215T200000Z', 'RRULE:FREQ=WEEKLY;COUNT=4')).proposals;
    expect(r).toHaveLength(1);
    expect(await dates(r[0])).toEqual(['Dec 15', 'Dec 22', 'Dec 29', 'Jan 5']);
  });
  it('"the first Tuesday of the month" stays the first Tuesday (it became "the 5th")', async () => {
    const r = drop(ics('UID:b', 'SUMMARY:Faculty meeting', 'DTSTART;TZID=America/Toronto:20270105T140000', 'DTEND;TZID=America/Toronto:20270105T150000', 'RRULE:FREQ=MONTHLY;BYDAY=1TU')).proposals;
    expect(r).toHaveLength(1);
    expect(r[0].parsed.recurrence).toMatchObject({ freq: 'monthly', nth: 1, byDay: [2] });
    expect(await dates(r[0], 4)).toEqual(['Jan 5', 'Feb 2', 'Mar 2', 'Apr 6']);
  });
  it('every weekday, ten times: no weekends, and it ends', async () => {
    const r = drop(ics('UID:c', 'SUMMARY:Observing shift', 'DTSTART:20261214T190000Z', 'DTEND:20261214T200000Z', 'RRULE:FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR;COUNT=10')).proposals;
    expect(r).toHaveLength(1);
    expect(await dates(r[0], 20)).toEqual(['Dec 14', 'Dec 15', 'Dec 16', 'Dec 17', 'Dec 18', 'Dec 21', 'Dec 22', 'Dec 23', 'Dec 24', 'Dec 25']);
  });
  it('a cancelled date (EXDATE) stays cancelled', async () => {
    const r = drop(ics('UID:d', 'SUMMARY:Group meeting', 'DTSTART;TZID=America/Toronto:20261215T140000', 'DTEND;TZID=America/Toronto:20261215T150000', 'RRULE:FREQ=WEEKLY', 'EXDATE;TZID=America/Toronto:20261229T140000')).proposals;
    expect(r).toHaveLength(1);
    expect(r[0].exdates).toHaveLength(1);
    expect(await dates(r[0], 4)).toEqual(['Dec 15', 'Dec 22', 'Jan 5', 'Jan 12']);
  });
  it('two series with the same name keep each its own rule', () => {
    const two = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:e1', 'SUMMARY:Class', 'DTSTART:20261215T150000Z', 'DTEND:20261215T160000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:e2', 'SUMMARY:Class', 'DTSTART:20261217T150000Z', 'DTEND:20261217T160000Z', 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=3', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const r = drop(two).proposals;
    expect(r.map((p) => p.parsed.recurrence?.interval)).toEqual([1, 2]);
  });
  it('a rule the app can’t write as one (every 3rd weekday of the year) is offered date by date — never as a wrong series', () => {
    const r = drop(ics('UID:f', 'SUMMARY:Odd one', 'DTSTART:20261215T190000Z', 'DTEND:20261215T200000Z', 'RRULE:FREQ=MONTHLY;BYDAY=TU,TH;BYSETPOS=2;COUNT=3')).proposals;
    expect(r).toHaveLength(3);
    expect(r.every((p) => !p.parsed.recurrence)).toBe(true);
  });
  it('a plain weekly series and a one-off are as before', () => {
    const r = drop(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:g1', 'SUMMARY:Seminar', 'DTSTART;TZID=America/Toronto:20261216T140000', 'DTEND;TZID=America/Toronto:20261216T150000', 'RRULE:FREQ=WEEKLY', 'END:VEVENT', 'BEGIN:VEVENT', 'UID:g2', 'SUMMARY:Party', 'DTSTART:20261218T230000Z', 'DTEND:20261219T020000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')).proposals;
    expect(r.map((p) => [p.parsed.title, !!p.parsed.recurrence, p.exdates])).toEqual([['Seminar', true, undefined], ['Party', false, undefined]]);
  });
  it('a weekly series given in UTC keeps to UTC across the clock change (one series, not a list of dates)', async () => {
    const r = drop(ics('UID:h', 'SUMMARY:Telecon', 'DTSTART:20261215T190000Z', 'DTEND:20261215T200000Z', 'RRULE:FREQ=WEEKLY')).proposals;
    expect(r).toHaveLength(1);
    expect(r[0].parsed.recurrence).toMatchObject({ freq: 'weekly' });
    const { occurrences, encodeEvent } = await import('./recurrence');
    const master = encodeEvent({ id: 'm', calendarId: 'c', title: 'Telecon', start: r[0].parsed.start, end: r[0].parsed.end, allDay: false, recurrence: r[0].parsed.recurrence, timeZone: r[0].parsed.timeZone });
    const all = occurrences(master, NOW2.getTime(), NOW2.getTime() + 200 * 86_400_000);
    expect(new Set(all.map((o) => new Date(o.start).getUTCHours()))).toEqual(new Set([19]));
  });
});
