// Flights, rides and stays: the cases found by the fourth inspection (2026-12-19).
import { describe, expect, it } from 'vitest';
import type { CalEvent } from '../data/types';
import { dateIn, parseFlight, parseItinerary, parseRides, tripsOf } from './flights';
import { airport, citiesIn } from './airports';
import { extract } from './extract';
import { parseHotel } from './travel';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026
const clock = (t: number, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(t).replace(',', '');

describe('the date on a ticket line', () => {
  it.each([
    ['Departs Terminal 1 Dec 19, 2026 18:40', [2026, 11, 19]],
    ['Gate 5 Jan 3', [2027, 0, 3]],
    ['Flight AC 25 Dec 19, 2026', [2026, 11, 19]],
    ['Seat 12 Dec 20 2026', [2026, 11, 20]],
    // …and their twins: the day before the month is still read
    ['Sat 12 Dec 2026', [2026, 11, 12]],
    ['SAT 19 DEC 18:40', [2026, 11, 19]],
    ['ON 19 DEC', [2026, 11, 19]],
    ['Tue 13 Jan 2027', [2027, 0, 13]],
    ['December 12, 2026', [2026, 11, 12]],
  ])('%s', (text, want) => expect(dateIn(text, NOW)).toEqual(want));
});

describe('a ticket printed in capitals', () => {
  const ticket = ['E-TICKET RECEIPT', 'FLIGHT AC 791', 'SAT 19 DEC', 'TORONTO YYZ 18:40', 'LOS ANGELES LAX 21:05'].join('\n');
  it('is the flight it says: no San Antonio (SAT), no Lagos (LOS)', () => {
    const [f, ...more] = parseItinerary(ticket, NOW);
    expect(more).toEqual([]);
    expect([f.flight.no, f.flight.from, f.flight.to]).toEqual(['AC 791', 'YYZ', 'LAX']);
    expect(clock(f.start, 'America/Toronto')).toBe('2026-12-19 18:40');
  });
  it('"SAN FRANCISCO SFO" is not San Diego, and "ON 19 DEC" not a flight number', () => {
    const fs = parseItinerary(['BOARDING PASS', 'FLIGHT UA 500 ON 19 DEC', 'SAN FRANCISCO SFO 08:00', 'TORONTO YYZ 16:10'].join('\n'), NOW);
    expect(fs.map((f) => [f.flight.no, f.flight.from, f.flight.to])).toEqual([['UA 500', 'SFO', 'YYZ']]);
  });
  it('…and its twin: a code in brackets is a code, whatever it spells', () => {
    const fs = parseItinerary('Flight AA 100 San Antonio (SAT) to Dallas (DFW) Sat 19 Dec 2026 9:00 AM 10:10 AM', NOW);
    expect(fs.map((f) => [f.flight.from, f.flight.to])).toEqual([['SAT', 'DFW']]);
  });
});

describe('typed flights', () => {
  it.each(['flight YYZ to LHR 6:40pm friday', 'AC 856 YYZ → LHR 6:40pm dec 18'])('one time after the destination is the departure: %s', (text) => {
    const f = parseFlight(text, NOW)!;
    expect(f).not.toBeNull();
    expect([f.flight.from, f.flight.to, f.hasArrival, clock(f.start, 'America/Toronto')]).toEqual(['YYZ', 'LHR', false, '2026-12-18 18:40']);
  });
  it('"to LHR from YYZ": the words say which is which', () => {
    const f = parseFlight('AC 856 to LHR from YYZ 6:40pm dec 18', NOW)!;
    expect([f.flight.from, f.flight.to]).toEqual(['YYZ', 'LHR']);
  });
  it('…and their twins: two times, each after its airport, as before', () => {
    const f = parseFlight('AC 856 YYZ 6:40pm → LHR 6:55am dec 18', NOW)!;
    expect([f.flight.from, f.flight.to, f.hasArrival, clock(f.start, 'America/Toronto'), clock(f.end, 'Europe/London')]).toEqual(['YYZ', 'LHR', true, '2026-12-18 18:40', '2026-12-19 06:55']);
  });
});

describe('two airports that were an hour off', () => {
  it('Abbotsford keeps Pacific time, Puerto Vallarta Central', () => {
    expect(airport('YXX')?.zone).toBe('America/Vancouver');
    expect(airport('PVR')?.zone).toBe('America/Mexico_City');
  });
});

describe('stays', () => {
  const at = (s: string) => new Date(s).getTime();
  const fl = (id: string, from: string, to: string, fz: string, tz: string, s: string, e: string): CalEvent =>
    ({ id, calendarId: 'c', title: id, start: at(s), end: at(e), allDay: false, flight: { from, to, fromZone: fz, toZone: tz } });
  const evs = [
    fl('out', 'YYZ', 'LHR', 'America/Toronto', 'Europe/London', '2026-12-12T23:40:00Z', '2026-12-13T06:55:00Z'),
    fl('home', 'CDG', 'YYZ', 'Europe/Paris', 'America/Toronto', '2026-12-20T10:00:00Z', '2026-12-20T18:30:00Z'),
    fl('out2', 'YYZ', 'LHR', 'America/Toronto', 'Europe/London', '2027-03-01T23:40:00Z', '2027-03-02T06:55:00Z'),
    fl('home2', 'LHR', 'YYZ', 'Europe/London', 'America/Toronto', '2027-03-08T12:00:00Z', '2027-03-08T20:00:00Z'),
  ];
  it('a stay ends at the very next flight, not at the next one out of that city months later', () => {
    expect(tripsOf(evs, 'America/Toronto').map((t) => [t.id, t.city, t.end, t.open])).toEqual([
      ['out', 'London', at('2026-12-20T10:00:00Z'), false],
      ['out2', 'London', at('2027-03-08T12:00:00Z'), false],
    ]);
  });
  it('…and when the next flight leaves from home, how long you stayed is not known (an open stay, a day long)', () => {
    const t = tripsOf([evs[0], evs[2], evs[3]], 'America/Toronto');
    expect(t[0]).toMatchObject({ id: 'out', open: true, end: evs[0].end + 86_400_000 });
  });
});

describe('rides', () => {
  const ride = (from: string, to: string, extra = '') => ['Your train ticket', extra, 'Tue 14 Jul 2026', `08:32 ${from}`, `11:05 ${to}`].join('\n');
  it.each([
    ['Kingston', 'Toronto Union Station', 'America/Toronto'],
    ['London', 'Toronto Union Station', 'America/Toronto'],
    ['Córdoba', 'Madrid Atocha', 'Europe/Madrid'],
    ['Montre\u0301al Gare Centrale', 'Toronto Union Station', 'America/Toronto'],
    // …and their twins: the usual meaning where nothing says otherwise
    ['London St Pancras', 'Paris Gare du Nord', 'Europe/London'],
    ['Prague hlavní nádraží', 'Brno hlavní nádraží', 'Europe/Prague'],
  ])('%s → %s is on %s time', (from, to, zone) => {
    const [r] = parseRides(ride(from, to), new Date(2026, 5, 1));
    expect(r?.zone).toBe(zone);
    expect(clock(r.start, zone)).toBe('2026-07-14 08:32');
  });
  it('an accent typed as its own character is still the city, at the right place in the text', () => {
    const s = 'Gare de Montre\u0301al';
    const [c] = citiesIn(s);
    expect([c.airport.code, s.slice(c.at, c.end)]).toEqual(['YUL', 'Montre\u0301al']);
  });

  const programme = ['Workshop programme', 'A shuttle bus leaves the hotel at 8:15.', 'Thursday, December 17, 2026', '9:00 Welcome', '12:30 Lunch', '17:00 Close'].join('\n');
  it('a programme that mentions the shuttle bus is not a set of bus rides', () => {
    expect(parseRides(programme, NOW)).toEqual([]);
    const { proposals } = extract(programme, DEFAULT_CALENDARS, NOW);
    expect(proposals.some((p) => p.travel || /^bus to/i.test(p.parsed.title))).toBe(false);
    expect(proposals.length).toBeGreaterThan(0);
  });
  it('…and its twin: a real bus ticket between two towns the app does not know is still read', () => {
    const [r] = parseRides(['FlixBus booking confirmation', 'Passenger: B. S.', 'Thu 17 Dec 2026', '09:00 Kutná Hora', '10:10 Kolín'].join('\n'), NOW);
    expect([r?.title, r?.known]).toEqual(['Bus to Kolín', false]);
  });
});

describe('a hotel in a namesake city', () => {
  const booking = (address: string) => ['Your stay at Delta Hotel', address, 'Check-in: Fri 18 Dec 2026 3:00 PM', 'Check-out: Sun 20 Dec 2026 11:00 AM'].join('\n');
  it('London, Ontario is on Toronto time', () => {
    const [a] = parseHotel(booking('325 Dundas St, London, Ontario N6B 1T9'), NOW);
    expect([a.zone, clock(a.start, 'America/Toronto')]).toEqual(['America/Toronto', '2026-12-18 15:00']);
  });
  it('…and its twin: London with nothing else said is England', () => {
    expect(parseHotel(booking('10 Great Russell St, London WC1B 3NN'), NOW)[0].zone).toBe('Europe/London');
  });
});
