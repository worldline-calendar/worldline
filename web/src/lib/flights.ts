// Flights: typed as printed on the ticket — each time on its own airport's clock — and kept as the real moments, so
// the block sits right whatever zone you view it from. A flight is an ordinary timed event with a `flight` field:
//   "AC 856 YYZ 6:40pm → LHR 6:55am dec 12"   "YYZ-LHR dec 12 18:40-06:55"   "flight LHR to YYZ fri 11:15am 2:05pm"
// Before it: a countdown in the deadline band (FLIGHT_LEAD days) and three reminders (FLIGHT_ALERTS).
// After it: the days until the next flight out of that city are a trip ("In London"), shown across the all-day row.
import type { CalEvent, CalendarSource } from '../data/types';
import { airport, citiesIn, zonesOfCity, type Airport } from './airports';
import { instantOf, wallClock, zoneAbbr, zoneOffset } from './zone';
import { parseQuick } from './quickparse';
import { prefs } from './prefs';

export interface FlightInfo {
  no?: string; // "AC 856"
  from: string; // IATA codes
  to: string;
  fromZone: string;
  toZone: string;
}

export const FLIGHT_LEAD = 1; // days of countdown in the deadline band
/** Reminders, minutes before departure: 3 days (pack, documents), a day (check-in opens), 3 hours (leave for the airport). */
export const FLIGHT_ALERTS = [3 * 1440, 1440, 180];
export const FLIGHT_COLOR = '#3aa0ff';
const MAX_TRIP_DAYS = 120; // a stay longer than this isn't a trip (you moved)
const DAY = 86_400_000;

// ---------------------------------------------------------------- reading what's typed
export const TIME = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)(?![a-z])|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi;
const SEP = /^\s*(?:→|->|–|—|-|>|to|›|»)\s*$/i;
const FLIGHT_NO = /\b([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{1,4})\b/gi;
// (two-letter words before a number aren't airlines: "on 12 dec", "in 3 days", "at 6", "by 5")
const NOT_AIRLINE = new Set(['on', 'at', 'in', 'to', 'by', 'of', 'am', 'pm', 'is', 'it', 'an', 'or', 'up', 'me', 'my', 'we', 'us', 'no', 'so', 'do', 'go', 'be', 'he', 'if', 'as', 'th', 'st', 'nd', 'rd']);
const flightNoIn = (s: string) => {
  // (in capitals it's a code: AS is Alaska, AM Aeroméxico)
  for (const m of s.matchAll(FLIGHT_NO)) if (m[1] === m[1].toUpperCase() || !NOT_AIRLINE.has(m[1].toLowerCase())) return m;
  return null;
};
/** The landing: the arrival clock time on whichever day (the day before, the same, or up to 3 after) makes the
 *  shortest flight — eastbound over the date line lands "yesterday" (Tokyo 00:05 → Los Angeles 17:00 the day before). */
const landing = (y: number, m: number, d: number, min: number, zone: string, start: number) => {
  let best = NaN;
  for (let k = -1; k <= 3; k++) { const t = instantOf(y, m, d + k, min, zone); if (t > start && !(t >= best)) best = t; }
  return best;
};

interface Tok { text: string; start: number; end: number }
const tokens = (s: string, re: RegExp): Tok[] => [...s.matchAll(re)].map((m) => ({ text: m[0], start: m.index!, end: m.index! + m[0].length }));
export const minutesOf = (t: string) => {
  const m = new RegExp(TIME.source, 'i').exec(t)!;
  if (m[4] !== undefined) return Number(m[4]) * 60 + Number(m[5]);
  let h = Number(m[1]) % 12;
  if (m[3].toLowerCase().startsWith('p')) h += 12;
  return h * 60 + Number(m[2] ?? 0);
};

export interface FlightPlan {
  title: string;
  start: number;
  end: number;
  flight: FlightInfo;
  from: Airport;
  to: Airport;
  hasArrival: boolean;
}

const FLIGHT_WORDS = /\b(?:flights?|fly|flying|flies|flew|plane|airport|airline|boarding|depart\w*|arriv\w*|layover|✈)\b|✈/i;
/** Three-letter words that are also airports' codes. */
const EVERYDAY = new Set('her,dad,mom,him,his,she,the,and,but,for,not,you,all,any,can,had,has,was,one,our,out,day,get,man,new,now,old,see,two,way,who,boy,did,its,let,put,say,too,use,sun,mon,tue,wed,thu,fri,sat,jan,feb,mar,apr,may,jun,jul,aug,sep,oct,nov,dec,den,mad,sea,sit,bed,bus,car,cat,dog,eat,end,far,fun,gym,job,lab,law,lot,low,map,mix,pay,pet,pit,red,run,set,sin,sky,tax,tea,top,van,war,win,yes,yet,bag,big,bit,box,buy,cut,dry,due,eye,fit,fix,fly,gas,got,gut,hat,hit,hot,ice,ill,key,kid,leg,lie,lip,log,mat,mud,net,nor,nut,odd,off,oil,own,pan,pen,pie,pin,pop,pot,raw,rid,rip,rob,rod,row,rub,rug,sad,saw,sew,shy,sip,six,ski,son,sum,tan,tap,ten,tie,tin,tip,toe,ton,toy,try,tub,via,wet,why,wig,won,zip,zoo,ask,add,age,ago,aid,aim,air,arm,art,bad,bar,bat,bay,bee,bet,bid,bin,bow,bug,cab,cap,cow,cry,cup,dig,dip,dot,ear,egg,era,fan,fat,fee,few,fig,fin,fog,fox,fur,gap,gem,gin,gum,gun,guy,hay,hen,hip,hop,hub,hug,hut,ink,inn,jam,jar,jaw,jet,joy,jug,kit,lad,lap,lay,led,lid,mob,mug,nap,nod,oak,oar,oat,opt,orb,ore,owe,owl,pad,pal,paw,pea,peg,per,pig,ply,pub,rag,ram,rat,ray,rib,rim,rot,rum,sap,sob,sod,sow,spa,spy,sub,tab,tag,tar,tee,tug,urn,vet,vow,wax,web,wit,woe,wok,yam,yap,yen,yew,yum,zap,zen'.split(','));

/** A flight in what was typed, or null when it isn't one. Two airport codes are needed: written in capitals, or joined
 *  by an arrow / dash / "to" ("yyz to lhr"), so ordinary words ("the", "mad", "den") never read as airports. */
export function parseFlight(text: string, now = new Date()): FlightPlan | null {
  // (one flight is a line, not a page: a long paste goes to parseItinerary — and this stays fast on any input)
  if (text.length > 300) return null;
  const codes = tokens(text, /\b[A-Za-z]{3}\b/g).filter((t) => airport(t.text));
  let pair: [Tok, Tok] | null = null;
  for (let i = 0; i < codes.length && !pair; i++)
    for (let j = i + 1; j < Math.min(codes.length, i + 4) && !pair; j++) {
      const [a, b] = [codes[i], codes[j]];
      if (a.text.toUpperCase() === b.text.toUpperCase()) continue;
      const between = text.slice(a.end, b.start);
      const joined = SEP.test(between) || SEP.test(between.replace(TIME, ' ').replace(/\s+/g, ' '));
      const caps = a.text === a.text.toUpperCase() && b.text === b.text.toUpperCase();
      // ("send her to dad at 3pm": HER and DAD are airports too. Words in lower case are a flight only with a word
      // or a mark that says so, or when neither is an everyday word.)
      if (!caps && !FLIGHT_WORDS.test(text) && !/[-–>→]/.test(between) && (EVERYDAY.has(a.text.toLowerCase()) || EVERYDAY.has(b.text.toLowerCase()))) continue;
      const bracketed = text[a.start - 1] === '(' && text[a.end] === ')' && text[b.start - 1] === '(' && text[b.end] === ')'; // "Toronto (YYZ) … Phoenix (PHX)"
      if (joined || (caps && bracketed) || (caps && /flight|✈|→|->/i.test(text)) || (caps && !!flightNoIn(text.replace(a.text, '').replace(b.text, '')))) pair = [a, b];
    }
  if (!pair) return null;
  // "AC 856 to LHR from YYZ": the words say which is which, whatever the order
  const led = (t: Tok, w: string) => new RegExp(`\\b${w}\\s*\\(?$`, 'i').test(text.slice(0, t.start));
  const swap = (led(pair[1], 'from') && !led(pair[0], 'from')) || (led(pair[0], 'to') && !led(pair[1], 'to') && !led(pair[0], 'from'));
  const [fromTok, toTok] = swap ? [pair[1], pair[0]] : pair;
  const from = airport(fromTok.text)!, to = airport(toTok.text)!;

  // the times: one right after an airport is that airport's; otherwise the first is departure, the second arrival
  const times = tokens(text, TIME);
  if (!times.length) return null;
  const near = (code: Tok) => times.find((t) => t.start >= code.end && /^\s*$/.test(text.slice(code.end, t.start)));
  let dep = near(fromTok), arr = near(toTok);
  // one time only is when it leaves, wherever it stands ("flight YYZ to LHR 6:40pm friday": after the destination, it
  // was taken for the landing, and with no departure there was no flight) — unless the words say it is the landing
  if (times.length === 1 && !/\b(?:arriv\w*|lands?|landing)\s*(?:at\s*)?$/i.test(text.slice(0, times[0].start))) [dep, arr] = [times[0], undefined];
  // "YYZ → LHR 6:40pm 6:55am": both times after both airports are departure, then arrival — the first isn't the
  // second airport's just because it follows it
  if (!dep && arr && !times.some((t) => t.start < pair![1].start)) {
    const next = times.find((t) => t.start > arr!.start);
    if (next) [dep, arr] = [arr, next];
  }
  const rest = times.filter((t) => t !== dep && t !== arr);
  dep ??= rest.shift();
  arr ??= rest.shift();
  if (!dep) return null;

  const noMatch = flightNoIn(text.slice(0, pair[0].start) + ' ' + text.slice(pair[1].end).replace(TIME, ' '));
  const no = noMatch && !/^\d+$/.test(noMatch[1]) && !airport(noMatch[0].replace(/\s/g, '').slice(0, 3)) ? `${noMatch[1].toUpperCase()} ${noMatch[2]}` : undefined;

  // the date: whatever's left, read like any quick-add text ("dec 12", "next friday")
  let left = text;
  for (const t of [pair[0], pair[1], dep, arr].filter(Boolean).sort((x, y) => y!.start - x!.start)) left = left.slice(0, t!.start) + ' ' + left.slice(t!.end);
  if (noMatch) left = left.replace(noMatch[0], ' ');
  const plusDays = Number(/\+\s?(\d)\b/.exec(left)?.[1] ?? 0);
  left = left.replace(/\+\s?\d\b/, ' ').replace(/\b(?:flight|fly|flying)\b|✈|→|->|–|—|›|»|\bto\b|-/gi, ' ');
  // (a written date first — "Tue 13 Jan 2027", "December 3, 2026" — then words like "next friday")
  const written = dateIn(left, now);
  const p = written ? null : parseQuick(left, [], now);
  const day = written ? new Date(written[0], written[1], written[2]) : p!.hasDay ? new Date(p!.start) : now;
  const y = day.getFullYear(), m = day.getMonth(), d = day.getDate();

  const start = instantOf(y, m, d, minutesOf(dep.text), from.zone);
  let end = start + 2 * 3_600_000; // no arrival time given: 2 hours, until it's filled in
  if (arr) {
    // the arrival's date at the destination: the same calendar day (+N if written), moved on until it's after departure
    end = plusDays ? instantOf(y, m, d + plusDays, minutesOf(arr.text), to.zone) : landing(y, m, d, minutesOf(arr.text), to.zone, start);
  }
  if (!(end > start)) return null;
  const flight: FlightInfo = { ...(no ? { no } : {}), from: from.code, to: to.code, fromZone: from.zone, toZone: to.zone };
  return { title: flightTitle(flight), start, end, flight, from, to, hasArrival: !!arr };
}

export const flightTitle = (f: FlightInfo) => `${f.no ? f.no + ' ' : 'Flight '}to ${airport(f.to)?.city ?? f.to}`;

// ---------------------------------------------------------------- showing it
const pad = (n: number) => String(n).padStart(2, '0');
/** A time on another zone's clock: "6:40 PM" · 24-hour "18:40". */
export function fmtIn(t: number, zone: string) {
  const w = wallClock(t, zone);
  if (prefs.hour24) return `${pad(w.h)}:${pad(w.min)}`;
  return `${w.h % 12 || 12}${w.min ? ':' + pad(w.min) : ''} ${w.h < 12 ? 'AM' : 'PM'}`;
}
/** Days the arrival's date is past the departure's, each on its own clock (+1 for an overnight flight). */
export function dayShift(ev: Pick<CalEvent, 'start' | 'end'>, f: FlightInfo) {
  const a = wallClock(ev.start, f.fromZone), b = wallClock(ev.end, f.toZone);
  return Math.round((Date.UTC(b.y, b.m, b.d) - Date.UTC(a.y, a.m, a.d)) / DAY);
}
/** "6:40 PM YYZ → 6:55 AM LHR +1", each time on its airport's clock. */
export function flightTimes(ev: Pick<CalEvent, 'start' | 'end'>, f: FlightInfo) {
  const n = dayShift(ev, f);
  return `${fmtIn(ev.start, f.fromZone)} ${f.from} → ${fmtIn(ev.end, f.toZone)} ${f.to}${n ? ` ${n > 0 ? '+' : ''}${n}` : ''}`;
}
/** "7h 15m" in the air. */
export function flightLength(ev: Pick<CalEvent, 'start' | 'end'>) {
  const min = Math.round((ev.end - ev.start) / 60_000);
  return `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`;
}
export const zoneNote = (t: number, zone: string) => zoneAbbr(zone, t);
/** The airline's own page isn't knowable offline; a flight tracker finds it by number. */
export const trackerUrl = (f: FlightInfo) => (f.no ? `https://www.flightaware.com/live/flight/${f.no.replace(/\s/g, '')}` : undefined);

// ---------------------------------------------------------------- trips
export interface Trip {
  id: string; // the arriving flight's id
  city: string;
  zone: string;
  start: number; // landing
  end: number; // the next flight out of there (or the landing + a day, if none is booked yet)
  open: boolean; // no flight out yet
}

/** Where you are between flights: after landing somewhere other than home, until the next flight. */
export function tripsOf(events: CalEvent[], homeZone: string | undefined, calendars?: CalendarSource[]): Trip[] {
  const hidden = new Set(calendars?.filter((c) => !c.visible).map((c) => c.id));
  const flights = events.filter((e) => e.flight && !hidden.has(e.calendarId)).sort((a, b) => a.start - b.start);
  const out: Trip[] = [];
  for (let i = 0; i < flights.length; i++) {
    const f = flights[i], info = f.flight!;
    if (homeZone && info.toZone === homeZone) continue;
    // The stay ends at the very next flight, wherever it leaves from: London, the train to Paris, and home from
    // there. (It used to end at the next flight out of the same city, however far off — March's London trip closed
    // December's stay, and the second clock ran for three months.)
    const sameCity = (g: CalEvent) => g.flight!.from === info.to || airport(g.flight!.from)?.city === airport(info.to)?.city;
    let next: CalEvent | undefined = flights.slice(i + 1).find((g) => g.start >= f.end);
    // …unless that one leaves from home: you came back some other way, and when isn't known
    if (next && !sameCity(next) && homeZone && next.flight!.fromZone === homeZone) next = undefined;
    const connection = next && next.start - f.end < 24 * 3_600_000;
    if (connection) continue; // changing planes: not a stay
    const city = airport(info.to)?.city ?? info.to;
    if (next && next.start - f.end <= MAX_TRIP_DAYS * DAY) out.push({ id: f.id, city, zone: info.toZone, start: f.end, end: next.start, open: false });
    else if (!next) out.push({ id: f.id, city, zone: info.toZone, start: f.end, end: f.end + DAY, open: true });
  }
  return out;
}

/** The trip you're on at `t`, if any. */
export const tripAt = (trips: Trip[], t: number) => trips.find((x) => !x.open && x.start <= t && t < x.end);

// ---------------------------------------------------------------- a pasted confirmation email
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const DATE_RES: [RegExp, (m: RegExpExecArray) => [number | undefined, number, number]][] = [
  [/\b(\d{4})-(\d{2})-(\d{2})\b/, (m) => [+m[1], +m[2] - 1, +m[3]]],
  [/\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/, (m) => [+m[3], +m[2] - 1, +m[1]]], // (30.05.2026: day first)
  [new RegExp(`\\b(\\d{1,2})\\s*${MON}\\s*,?\\s*(\\d{4})?\\b`, 'i'), (m) => [m[3] ? +m[3] : undefined, MONTHS.indexOf(m[2].toLowerCase()), +m[1]]],
  [new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*,?\\s*(\\d{4})?\\b`, 'i'), (m) => [m[3] ? +m[3] : undefined, MONTHS.indexOf(m[1].toLowerCase()), +m[2]]],
];
// What a number before a month may belong to instead of the date: "Terminal 1 Dec 19", "Gate 5 Jan 3", "AC 25 Dec 19".
const LABEL_BEFORE = /\b(?:terminal|gate|seat|row|flight|platform|coach|car|carriage|track|door|bay|zone|group|pier|stand|no\.?)\s*#?\s*$/i;
const AIRLINE_BEFORE = /(?:\b(?!(?:ON|AT|TO|BY|OF|IN|AM|PM|OR)\b)[A-Z]{2}|\b[A-Z]\d|\b\d[A-Z])\s?$/;
type Ymd = [number, number, number];
function yearOf([y, mo, d]: [number | undefined, number, number], now: Date): Ymd | null {
  if (mo < 0 || d < 1 || d > 31) return null;
  const real = (yy: number) => new Date(yy, mo, d).getDate() === d; // (no "31 Feb" rolled into March)
  if (y !== undefined) return real(y) ? [y, mo, d] : null;
  if (!real(2028)) return null; // (Feb 29 is real in a leap year)
  const thisYear = new Date(now.getFullYear(), mo, d);
  return [thisYear.getTime() < now.getTime() - 30 * DAY ? now.getFullYear() + 1 : now.getFullYear(), mo, d];
}
/** Every date written in `s`, in order ("Sat 12 Dec 2026", "December 12, 2026", "2026-12-12"); a missing year is the
 *  next time that date comes round. A number that belongs to a label before the month, or one before a month whose
 *  own day follows, is not the day: "Terminal 1 Dec 19, 2026" was December 1. */
export function datesIn(s: string, now: Date): { at: number; end: number; text: string; ymd: Ymd }[] {
  const out: { at: number; end: number; text: string; ymd: Ymd }[] = [];
  DATE_RES.forEach(([re, read], k) => {
    for (const m of s.matchAll(new RegExp(re.source, 'gi'))) {
      const at = m.index!, end = at + m[0].length;
      if (k === 2) {
        const before = s.slice(Math.max(0, at - 14), at);
        if (LABEL_BEFORE.test(before) || AIRLINE_BEFORE.test(before)) continue;
        if (!m[3] && /^\s*\d{1,2}(?:st|nd|rd|th)?\s*(?:,|\s+(?:19|20)\d\d\b)/.test(s.slice(end))) continue;
      }
      const ymd = yearOf(read(m as RegExpExecArray), now);
      if (ymd && !out.some((d) => d.at < end && at < d.end)) out.push({ at, end, text: m[0], ymd });
    }
  });
  return out.sort((a, b) => a.at - b.at);
}
/** The first date written in `s`. */
export const dateIn = (s: string, now: Date): Ymd | null => datesIn(s, now)[0]?.ymd ?? null;

/** Every flight in a pasted itinerary, confirmation email or e-ticket. Airlines lay these out every way: the flight
 *  number first, then airports, date and times ("AC 856 · Toronto (YYZ) → London (LHR) · Sat 12 Dec · 6:40 PM 6:55
 *  AM"); or the date, airports and times first and the number after them (Air Canada); or a table, the airports before
 *  the number and the times after it (Aeroméxico). So: each flight number is an anchor, and for each kind of detail —
 *  the date, the two airports, the times — the document is asked once whether it sits before its number or after it
 *  (whichever finds it for more flights, nearer); each flight then takes the nearest ones on that side, up to the
 *  neighbouring flight's number. A leg with no date of its own ("AC 25", the second leg of "FLIGHT 1 • Sat 05 Dec")
 *  flies on the date before it. Airports are codes ("YYZ", "(YYZ)") or, where a ticket prints none, city names. */
export function parseItinerary(text: string, now = new Date()): FlightPlan[] {
  const flat = text.replace(/\s+/g, ' ');
  // (not "PM 11" in "3:55 PM 11:50 AM", nor a time: a flight number isn't followed by ":"; nor an aircraft, "A321-200")
  // (two to four digits: "CA4" is a tax code; "AM 693" is Aeroméxico, but the "AM" after a time isn't)
  const anchors = [...flat.matchAll(/\b([A-Z]{2}|[A-Z]\d|\d[A-Z])\s?(\d{2,4})\b(?![:.]\d|-\d)/g)]
    // (nor a year with its label — "FY 2027", "Q4 2026", "AY 2026")
    .filter((m) => !(/^(?:FY|CY|AY|Q[1-4]|H[12])$/.test(m[1]) && /^(?:19|20)\d\d$/.test(m[2])))
    // (nor a date in a ticket printed in capitals: "ON 19 DEC")
    .filter((m) => !(/^(?:ON|AT|TO|BY|OF|IN|OR)$/.test(m[1]) && m[2].length <= 2 && new RegExp(`^\\s*${MON}`, 'i').test(flat.slice(m.index! + m[0].length))))
    .filter((m) => !(/^(?:AM|PM)$/.test(m[1]) && /\d\s*$/.test(flat.slice(0, m.index!))) && !airport(m[0].slice(0, 3)) && !/(?:airbus|boeing|aircraft|type:?|seats?:?|row)\s*$/i.test(flat.slice(Math.max(0, m.index! - 12), m.index!)))
    .map((m) => ({ at: m.index!, end: m.index! + m[0].length, no: `${m[1]} ${m[2].replace(/^0+(?=\d)/, '')}` as string | undefined }));
  // a heading where no number follows ("RETURN FLIGHT", a regional partner's leg; a screenshot too small to read it) is
  // that flight's anchor
  for (const m of flat.matchAll(/\b(?:departing|departure|outbound|return(?:ing)?|inbound)\s+flight\b|\bflight\s+\d\b/gi))
    if (!anchors.some((a) => a.at > m.index! - 40 && a.at < m.index! + m[0].length + 250)) anchors.push({ at: m.index!, end: m.index! + m[0].length, no: undefined });
  anchors.sort((a, b) => a.at - b.at);
  if (!anchors.length) return [];

  // the details, in order; one said several times in a row ("12:05 12:05 12:05", a PDF's bold) is one
  interface Tk { at: number; end: number; text: string }
  const dedup = (xs: Tk[]) => xs.filter((x, i) => !(i && xs[i - 1].text === x.text && x.at - xs[i - 1].end < 4));
  const times = dedup([...flat.matchAll(TIME)].map((m) => ({ at: m.index!, end: m.index! + m[0].length, text: m[0] })));
  const dates: (Tk & { ymd: [number, number, number] })[] = datesIn(flat, now);
  // Three capitals that are an airport's code — but not a day or a month beside a number in a ticket printed in
  // capitals ("SAT 19 DEC": San Antonio, Decatur), nor the first word of a city's name ("LOS ANGELES LAX": Lagos;
  // "SAN FRANCISCO SFO": San Diego). In brackets it is a code whatever it spells.
  const named = citiesIn(flat);
  const DAY_OR_MONTH = /^(?:MON|TUE|WED|THU|FRI|SAT|SUN|JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$/;
  const isCode = (m: RegExpMatchArray) => {
    const code = m[1] ?? m[2];
    if (!airport(code)) return false;
    if (m[1]) return true;
    const at = m.index!, end = at + 3;
    const before = flat.slice(Math.max(0, at - 8), at), after = flat.slice(end, end + 8);
    if (DAY_OR_MONTH.test(code) && (/(?:\d|\b(?:MON|TUE|WED|THU|FRI|SAT|SUN)),?\s*$/.test(before) || /^,?\s*(?:\d{1,2}\b(?!:)|(?:19|20)\d\d\b|(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b)/.test(after))) return false;
    return !named.some((c) => c.at <= at && end <= c.end && c.end - c.at > 3);
  };
  const codes = dedup([...flat.matchAll(/\(([A-Z]{3})\)|\b([A-Z]{3})\b/g)].filter(isCode).map((m) => ({ at: m.index!, end: m.index! + m[0].length, text: (m[1] ?? m[2]) })));
  // (city names stand in for codes only in something that talks about flying: "MP 2318 … London … Paris" in a
  // seminar notice is a room and two cities, not a flight)
  const cities = FLIGHT_WORDS.test(flat) || /\b(?:e-?ticket|itinerary|booking ref\w*|confirmation (?:number|code)|terminal|gate)\b/i.test(flat) ? dedup(citiesIn(flat).map((c) => ({ at: c.at, end: c.end, text: c.airport.code }))) : [];

  // each flight's room: from the number before it to the number after it
  const room = anchors.map((a, i) => ({ before: [i ? anchors[i - 1].end : 0, a.at] as const, after: [a.end, anchors[i + 1]?.at ?? flat.length] as const }));
  type Side = 'before' | 'after';
  const near = (xs: Tk[], i: number, side: Side, n: number) => {
    const [lo, hi] = room[i][side];
    const inside = xs.filter((x) => x.at >= lo && x.end <= hi);
    const picked = side === 'before' ? inside.slice(-n) : inside.slice(0, n);
    const dist = picked.length ? (side === 'before' ? anchors[i].at - picked[0].at : picked.at(-1)!.end - anchors[i].end) : Infinity;
    return { picked, dist };
  };
  // airports: two different ones nearest the number (codes where the room has any, else city names)
  const pairNear = (i: number, side: Side) => {
    for (const xs of [codes, cities]) {
      const [lo, hi] = room[i][side];
      const inside = xs.filter((x) => x.at >= lo && x.end <= hi);
      const ordered = side === 'before' ? [...inside].reverse() : inside;
      const first = ordered[0], second = ordered.find((x) => x.text !== first?.text);
      if (first && second) {
        const pair = side === 'before' ? [second, first] : [first, second];
        return { picked: pair, dist: side === 'before' ? anchors[i].at - pair[0].at : pair[1].end - anchors[i].end };
      }
    }
    return { picked: [] as Tk[], dist: Infinity };
  };
  // which side, for the whole document: the one that finds the detail for more flights, then the nearer
  const choose = (find: (i: number, side: Side) => { picked: Tk[]; dist: number }, need: number): Side => {
    const score = (side: Side) => {
      let found = 0, dist = 0;
      anchors.forEach((_, i) => { const r = find(i, side); if (r.picked.length >= need) { found++; dist += r.dist; } });
      return { found, dist };
    };
    const b = score('before'), a = score('after');
    return b.found > a.found || (b.found === a.found && b.dist < a.dist) ? 'before' : 'after';
  };
  const timeSide = choose((i, s) => near(times, i, s, 2), 1);
  // (a flight's date sits with its times — reading it on its own side would take the next flight's date as often as
  // its own — unless that side has no dates at all)
  const dateSide: Side = anchors.some((_, i) => near(dates, i, timeSide, 1).picked.length) ? timeSide : timeSide === 'before' ? 'after' : 'before';
  const portSide = choose(pairNear, 2);

  const out: FlightPlan[] = [];
  const seen = new Set<string>();
  let lastDate: [number, number, number] | null = null;
  anchors.forEach((a, i) => {
    const d = near(dates, i, dateSide, 1).picked[0] as (typeof dates)[number] | undefined;
    const date = d?.ymd ?? lastDate;
    const ports = pairNear(i, portSide).picked;
    const ts = near(times, i, timeSide, 2).picked.map((t) => t.text);
    if (!date || ports.length < 2 || !ts.length) return;
    lastDate = date;
    const from = airport(ports[0].text)!, to = airport(ports[1].text)!;
    const [y, m, dd] = date;
    const start = instantOf(y, m, dd, minutesOf(ts[0]), from.zone);
    const end = ts[1] ? landing(y, m, dd, minutesOf(ts[1]), to.zone, start) : start + 2 * 3_600_000;
    const key = `${a.no ?? from.code + to.code}|${y}-${m}-${dd}`;
    if (!(end > start) || seen.has(key)) return; // (emails often repeat a segment: the summary, then the details)
    seen.add(key);
    const flight: FlightInfo = { ...(a.no ? { no: a.no } : {}), from: from.code, to: to.code, fromZone: from.zone, toZone: to.zone };
    out.push({ title: flightTitle(flight), start, end, flight, from, to, hasArrival: !!ts[1] });
  });
  return out;
}

// ---------------------------------------------------------------- a train or bus ticket
export interface RidePlan { title: string; start: number; end: number; zone?: string; from: string; to: string; mode: 'train' | 'bus' | 'ferry'; /** both stops are places this app knows */ known: boolean }
// What makes a text a ticket and not a programme that mentions the shuttle bus: a ticket's own words, or stops that
// are places. (One ride word anywhere used to turn every "9:00 Welcome … 12:30 Lunch" into bus rides.)
const TICKET_WORDS = /\b(?:e-?tickets?|tickets?|booking|reservation|pnr|confirmation|passengers?|fare|seat|carriage|itinerary|coach\s*\d|car\s*\d|platform\s*\d)\b/i;
const AGENDA = /^(?:welcome|registration|check-?in|lunch|coffee|tea|break|breakfast|dinner|banquet|reception|keynote|talks?|sessions?|opening|closing|close|discussion|panel|posters?|workshop|lectures?|tutorial|remarks|introduction|intro|q&a|wrap|adjourn|free|social|excursion|tour|plenary|summary|end)\b/i;
const STATION = /(?<![\p{L}])(?:station|stn|hbf|bahnhof|gare|hlavn\S*|n[aá]dra[zž][ií]|centraal|centrale|central|terminal|airport|pier|quay|port|depot|stazione|estaci[oó]n)(?![\p{L}])/iu;
const RIDE_WORDS = /(?<![\p{L}])(?:train|rail|railway|bahn|sncf|trenitalia|renfe|amtrak|via rail|eurostar|české dráhy|ceske drahy|öbb|obb|sbb|ns international|omio|trainline|flixbus|bus|coach|megabus|greyhound|platform|carriage|coach \d|ferry|ferries|boat|bc ferries|stena line|p&o|dfds|brittany ferries|water taxi|catamaran)(?![\p{L}])/iu;
/** Each ride in a train or bus ticket: a departure time and station on one line ("11:58 AM Prague hlavní nádraží"),
 *  the arrival time and station a few lines on ("03:02 PM Brno hlavní nádraží"), on the date written before them. Both
 *  times are on the stations' own clock: the zone of the departure city (when it has an airport this app knows),
 *  else the viewer's. */
export function parseRides(text: string, now = new Date()): RidePlan[] {
  if (!RIDE_WORDS.test(text)) return [];
  const lines = text.split('\n').map((l) => l.trim());
  const STOP = new RegExp(`^(${TIME.source})\\s+([\\p{Lu}][^\\d|•]{2,60})$`, 'iu');
  const out: RidePlan[] = [];
  const seen = new Set<string>();
  let date: [number, number, number] | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (!STOP.test(lines[i])) {
      const d = lines[i].length < 60 ? dateIn(lines[i], now) : null;
      if (d) date = d;
      continue;
    }
    const j = lines.slice(i + 1, i + 4).findIndex((l) => STOP.test(l));
    if (j < 0 || !date) continue;
    const a = STOP.exec(lines[i])!, b = STOP.exec(lines[i + 1 + j])!;
    const station = (m: RegExpExecArray) => m[m.length - 1].replace(/\s+/g, ' ').trim();
    const [from, to] = [station(a), station(b)];
    const place0 = (s: string) => zonesOfCity(s).length > 0 || STATION.test(s);
    const known = place0(from) && place0(to);
    if (AGENDA.test(from) || AGENDA.test(to) || !(known || TICKET_WORDS.test(text))) continue;
    const place = (s: string) => s.split(/\s+(?:hlavn|hbf|centraal|centrale|central|station|gare|bahnhof|main|union|\(|–|-)/i)[0].trim();
    const [y, m, d] = date;
    // The stations' clock. Cities share names, and a train doesn't cross an ocean: of the places each stop may be,
    // the two nearest in time ("Kingston → Toronto" is not Jamaica's Kingston, "London → Toronto" not Heathrow's).
    const zf = zonesOfCity(from), zt = zonesOfCity(to);
    let zone = zf[0] ?? zt[0];
    if (zf.length && zt.length) {
      const noon = Date.UTC(y, m, d, 12);
      let best = Infinity;
      for (const a1 of zf) for (const b1 of zt) {
        const gap = Math.abs(zoneOffset(a1, noon) - zoneOffset(b1, noon)) + (a1 === b1 ? 0 : 0.5);
        if (gap < best) { best = gap; zone = a1; }
      }
    }
    const at = (t: string, k = 0) => (zone ? instantOf(y, m, d + k, minutesOf(t), zone) : new Date(y, m, d + k, 0, minutesOf(t)).getTime());
    const start = at(a[1]);
    let end = at(b[1]);
    for (let k = 1; end <= start && k <= 2; k++) end = at(b[1], k);
    const mode = /\b(?:ferry|ferries|boat|catamaran|water taxi)\b/i.test(text) && !/\b(?:train|rail)\b/i.test(text) ? 'ferry' as const
      : /\b(?:flixbus|bus|coach|megabus|greyhound)\b/i.test(text) && !/\b(?:train|rail)\b/i.test(text) ? 'bus' as const : 'train' as const;
    const kind = mode === 'ferry' ? 'Ferry' : mode === 'bus' ? 'Bus' : 'Train';
    const key = `${start}|${from}`;
    if (end <= start || seen.has(key)) continue;
    seen.add(key);
    out.push({ title: `${kind} to ${place(to)}`, start, end, zone, from: place(from), to: place(to), mode, known });
    i += 1 + j;
  }
  return out;
}
