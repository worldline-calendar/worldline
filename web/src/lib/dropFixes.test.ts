// Flights, Drop and commands: the cases found by the v0.20.11 code review.
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { citiesIn } from './airports';
import { parseCommand } from './commands';
import { documentDate, extract } from './extract';
import { parseFlight, parseItinerary } from './flights';
import { DEFAULT_CALENDARS } from '../data/mock';
import type { CalEvent } from '../data/types';

const NOW = new Date(2026, 10, 23, 10, 0); // Mon Nov 23 2026, 10:00
const inZone = (t: number, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false, month: 'short', day: 'numeric' }).format(t);

describe('a typed flight', () => {
  it('both times after the airports: the first is the departure', () => {
    const f = parseFlight('AC 856 YYZ → LHR 6:40pm 6:55am dec 12', NOW)!;
    expect(inZone(f.start, 'America/Toronto')).toMatch(/Dec 12.*18:40/);
    expect(inZone(f.end, 'Europe/London')).toMatch(/Dec 13.*06:55/);
  });
  it('a time after each airport is still that airport’s', () => {
    const f = parseFlight('AC 856 YYZ 6:40pm → LHR 6:55am dec 12', NOW)!;
    expect(inZone(f.start, 'America/Toronto')).toMatch(/18:40/);
  });
  it('everyday words that are also airport codes aren’t a flight', () => {
    expect(parseFlight('send her to dad at 3pm', NOW)).toBeNull();
    expect(parseFlight('yyz to lhr dec 12 6:40pm', NOW)).not.toBeNull();
    expect(parseFlight('flight sea to den dec 12 6:40pm', NOW)).not.toBeNull();
  });
});

describe('cities and flight numbers in ordinary text', () => {
  it('London is Heathrow; “Ontario” is a province; “nice” and “split” are words', () => {
    expect(citiesIn('Hotel in London, 2 nights')[0].airport).toMatchObject({ code: 'LHR', zone: 'Europe/London' });
    expect(citiesIn('Toronto, Ontario').map((c) => c.airport.code)).toEqual(['YYZ']);
    expect(citiesIn('a nice dinner, then split the bill')).toEqual([]);
    expect(citiesIn('Flying to Nice').map((c) => c.airport.code)).toEqual(['NCE']);
  });
  it('a room number, a fiscal year and two city names are not a flight', () => {
    expect(parseItinerary('Seminar in MP 2318 on Dec 3 at 2:00 PM. Speakers from London and Paris.', NOW)).toEqual([]);
    expect(parseItinerary('FY 2027 budget review: Toronto and Montreal offices, Dec 3 at 2:00 PM', NOW)).toEqual([]);
  });
});

describe('Drop', () => {
  const titles = (text: string, now = NOW) => extract(text, DEFAULT_CALENDARS, now).proposals.map((p) => `${p.parsed.title} | ${format(p.parsed.start, 'MMM d HH:mm')}`);
  it('a second thing later the same day is a second event (it used to move the first one’s time)', () => {
    expect(titles('Defence Dec 18 at 2pm. Reception 4pm')).toEqual(['Defence | Dec 18 14:00', 'Reception | Dec 18 16:00']);
  });
  it('a time alone still belongs to the thing before it', () => {
    expect(titles('Hey it’s Nora, still on for climbing tomorrow? 6pm at Basecamp')).toHaveLength(1);
  });
  it('a forwarded message is read (Gmail’s marker isn’t a quoted reply), from the date it was sent', () => {
    const fwd = ['From: Me <me@example.org>', 'Date: Fri, Nov 27, 2026 at 9:00 AM', 'Subject: Fwd: Group dinner', 'To: Me <me@example.org>', '', '---------- Forwarded message ---------',
      'From: Sam <sam@example.org>', 'Date: Mon, Nov 23, 2026 at 4:12 PM', 'Subject: Group dinner', 'To: Me <me@example.org>', '', 'Group dinner tomorrow at 7pm at Pai.'].join('\n');
    expect(format(documentDate(fwd, new Date(2026, 10, 27, 10)), 'MMM d')).toBe('Nov 23');
    expect(titles(fwd, new Date(2026, 10, 27, 10))).toEqual(['Group dinner | Nov 24 19:00']);
  });
  it('a date with no year that has just passed is offered unticked, not as next year’s plan', () => {
    const p = extract('The Nov 3 session went well. Next one is Dec 1 at 3pm.', DEFAULT_CALENDARS, NOW).proposals;
    const old = p.find((x) => new Date(x.parsed.start).getFullYear() === 2027);
    expect(old!.confidence).toBeLessThan(0.6);
    expect(p.some((x) => format(x.parsed.start, 'MMM d HH:mm') === 'Dec 1 15:00' && x.confidence >= 0.6)).toBe(true);
  });
  it('a very long line of spaces (a picture as data) doesn’t freeze it', () => {
    const t0 = Date.now();
    extract(`Lab meeting Dec 3 at 2pm\n<img src="data:image/png;base64,AAAA${' '.repeat(120_000)}BBBB">\nmore text — and a dash`, DEFAULT_CALENDARS, NOW);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe('commands', () => {
  let n = 0;
  const ev = (title: string, d: number, h: number): CalEvent => ({ id: `c${n++}`, calendarId: 'personal', title, start: new Date(2026, 10, d, h).getTime(), end: new Date(2026, 10, d, h + 1).getTime(), allDay: false });
  const events = [ev('Call with Sam', 24, 10), ev('Call Mom', 25, 18), ev('Town hall', 24, 12), ev('Ball game', 26, 19), ev('Dentist', 22, 9), ev('Dentist', 30, 9)];
  it('“cancel all calls” takes the calls — not the town hall and the ball game', () => {
    const c = parseCommand('cancel all calls', events, DEFAULT_CALENDARS, NOW)!;
    expect(c.matches.map((e) => e.title).sort()).toEqual(['Call Mom', 'Call with Sam']);
  });
  it('“move dentist to friday” moves the one still ahead, not yesterday’s', () => {
    const c = parseCommand('move dentist to friday', events, DEFAULT_CALENDARS, NOW)!;
    expect(format(c.matches[0].start, 'MMM d')).toBe('Nov 30');
  });
});
