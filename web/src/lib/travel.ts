// Travel that isn't a flight (lib/flights.ts has those): trains, buses and ferries (rides, read there too), and the two
// kinds of booking that are a pair of moments rather than a trip: a hotel (check in, check out) and a rental car (pick
// up, return). Each moment is its own short event, marked with what it is so it gets its icon.
import { zonesOfCity } from './airports';
import { dateIn, minutesOf, TIME } from './flights';
import { instantOf } from './zone';

export type TravelMode = 'train' | 'bus' | 'ferry' | 'car-pickup' | 'car-return' | 'check-in' | 'check-out';
export const TRAVEL_MODES: readonly TravelMode[] = ['train', 'bus', 'ferry', 'car-pickup', 'car-return', 'check-in', 'check-out'];
export interface StayPlan { title: string; start: number; end: number; mode: TravelMode; zone?: string; place?: string }

const HALF_HOUR = 30 * 60_000;
const lines = (text: string) => text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim());

/** The date and time a label ("Check-in", "Pick-up") points at: on its line or the few after it. */
function at(ls: string[], label: RegExp, now: Date, fallbackMin: number | null, zone: string | undefined, skip = -1) {
  for (let i = 0; i < ls.length; i++) {
    if (i === skip || ls[i].length > 140 || !label.test(ls[i])) continue;
    const win = ls.slice(i, i + 4);
    // the date: its own line first, then the next ones
    let ymd: [number, number, number] | null = null, timeMin: number | null = null;
    for (const l of win) {
      if (l !== win[0] && label.test(l) === false && /\b(?:check|pick|drop|return)/i.test(l) && ymd) break; // (the other label's)
      if (!ymd) ymd = dateIn(l.replace(label, ' '), now);
      if (timeMin === null) {
        const m = new RegExp(TIME.source, 'i').exec(l.replace(label, ' '));
        if (m) timeMin = minutesOf(m[0]);
      }
      if (ymd && timeMin !== null) break;
    }
    if (!ymd) continue;
    const min = timeMin ?? fallbackMin;
    if (min === null) continue;
    const [y, mo, d] = ymd;
    return { line: i, start: zone ? instantOf(y, mo, d, min, zone) : new Date(y, mo, d, 0, min).getTime() };
  }
  return null;
}

/** The zone of the first city named near a line (a hotel's address, a rental desk's airport), if this app knows it. */
const zoneNear = (ls: string[], i: number) => {
  for (const l of ls.slice(Math.max(0, i), i + 6)) {
    const zones = zonesOfCity(l);
    if (!zones.length) continue;
    // (cities share names: the province or country on the same line says which — "London, Ontario" is not England's)
    const said = REGION.find(([re, z]) => re.test(l) && zones.some((x) => z.test(x)));
    return (said && zones.find((x) => said[1].test(x))) ?? zones[0];
  }
  return undefined;
};
const REGION: [RegExp, RegExp][] = [
  [/\b(?:Ontario|Canada)\b|,\s*ON\b/, /^America\/(?:Toronto|Winnipeg|Halifax|Edmonton|Vancouver|Regina|St_Johns|Whitehorse)$/],
  [/\b(?:Spain|España|Espana)\b/, /^Europe\/Madrid$/],
  [/\b(?:Argentina)\b/, /^America\/Argentina\//],
  [/\b(?:Jamaica)\b/, /^America\/Jamaica$/],
  [/\b(?:England|United Kingdom|UK)\b/, /^Europe\/London$/],
];

// ---------------------------------------------------------------- a hotel booking
const HOTEL_DOC = /\b(?:hotel|inn|resort|hostel|motel|suites?|lodge|airbnb|booking\.com|expedia|hotels\.com|marriott|hilton|hyatt|ihg|holiday inn|best western|accor|novotel|ibis|your stay|guest ?house|b&b)\b/i;
const CHECK_IN = /\bcheck[- ]?in\b|\barrival(?: date)?\b/i;
const CHECK_OUT = /\bcheck[- ]?out\b|\bdeparture(?: date)?\b/i;
const HOTEL_NAME = /\b(?:hotel|inn|resort|hostel|motel|suites|lodge)\b/i;

/** A hotel booking: a check-in and a check-out, each a half-hour mark at the hotel (on its own clock, when its city is
 *  known), named for the hotel. Times the booking doesn't print are the usual ones: in at 3 PM, out at 11 AM. */
export function parseHotel(text: string, now = new Date()): StayPlan[] {
  if (!HOTEL_DOC.test(text) || !/\bcheck[- ]?in\b/i.test(text) || !/\bcheck[- ]?out\b/i.test(text)) return [];
  const ls = lines(text);
  const nameAt = ls.findIndex((l) => l.length >= 4 && l.length < 70 && HOTEL_NAME.test(l) && !/check|confirm|thank|book|reserv|policy|cancel/i.test(l));
  const name = nameAt >= 0 ? ls[nameAt].replace(/^(?:your stay at|welcome to|stay at)\s+/i, '').replace(/[,·|].*$/, '').trim() : 'Hotel';
  const zone = zoneNear(ls, nameAt >= 0 ? nameAt : 0);
  // (arrival / departure only on a line saying check-in / check-out, or with no flight words: an airline's "departure" isn't the hotel's)
  const inL = /\bflight\b/i.test(text) ? /\bcheck[- ]?in\b/i : CHECK_IN;
  const outL = /\bflight\b/i.test(text) ? /\bcheck[- ]?out\b/i : CHECK_OUT;
  const a = at(ls, inL, now, 15 * 60, zone);
  const b = at(ls, outL, now, 11 * 60, zone, a?.line);
  if (!a || !b || b.start <= a.start || b.start - a.start > 60 * 86_400_000) return [];
  const place = nameAt >= 0 ? (ls.slice(nameAt + 1, nameAt + 4).find((l) => /\d/.test(l) && /\p{L}{3}/u.test(l) && !CHECK_IN.test(l) && !CHECK_OUT.test(l) && !/\bphone|tel\b|@/i.test(l) && l.length < 90) ?? name) : undefined;
  return [
    { title: `Check in · ${name}`, start: a.start, end: a.start + HALF_HOUR, mode: 'check-in', zone, place },
    { title: `Check out · ${name}`, start: b.start, end: b.start + HALF_HOUR, mode: 'check-out', zone, place },
  ];
}

// ---------------------------------------------------------------- a rental car
const CAR_DOC = /\b(?:car rental|rental car|rent a car|car hire|hertz|avis|enterprise|budget|sixt|alamo|national car|europcar|thrifty|dollar rent|turo|zipcar|discover cars|rentalcars)\b/i;
const PICK = /\bpick[- ]?up\b|\bcollection\b/i;
const DROP = /\bdrop[- ]?off\b|\breturn(?: date| time| location)?\b/i;
const COMPANY = /\b(hertz|avis|enterprise|budget|sixt|alamo|national|europcar|thrifty|dollar|turo|zipcar)\b/i;

/** A rental car: a mark when you pick it up and one when you return it, each at its own desk's clock. */
export function parseCar(text: string, now = new Date()): StayPlan[] {
  if (!CAR_DOC.test(text) || !PICK.test(text) || !DROP.test(text)) return [];
  const ls = lines(text);
  const co = COMPANY.exec(text)?.[1];
  const who = co ? co[0].toUpperCase() + co.slice(1).toLowerCase() : 'rental car';
  const pIdx = ls.findIndex((l) => PICK.test(l));
  const zone = zoneNear(ls, pIdx);
  const a = at(ls, PICK, now, null, zone);
  const b = at(ls, DROP, now, null, zone, a?.line);
  if (!a || !b || b.start <= a.start || b.start - a.start > 90 * 86_400_000) return [];
  return [
    { title: `Pick up car · ${who}`, start: a.start, end: a.start + HALF_HOUR, mode: 'car-pickup', zone },
    { title: `Return car · ${who}`, start: b.start, end: b.start + HALF_HOUR, mode: 'car-return', zone },
  ];
}

/** A reminder that suits it: a ride half an hour before, a car an hour before; a hotel keeps the usual one. */
export const travelAlert = (m: TravelMode): number | undefined => (m === 'train' || m === 'bus' || m === 'ferry' ? 30 : m === 'car-pickup' || m === 'car-return' ? 60 : undefined);
