// Drop anything, find what's in it: an email, a text thread, an invitation letter, a newsletter, a confirmation — the
// events, deadlines and to-dos it describes, each with the words it came from, for you to tick and add. Nothing leaves
// the device: the text is read here, by the same reader as quick add, one sentence (or "When: / Where:" block) at a time.
//   1. whole formats first: an .ics file (lib/ics.ts), a flight booking (lib/flights.ts)
//   2. what isn't the message is set aside: headers, quoted replies, signatures, footers, phone numbers, prices
//   3. the document's own date ("Sent: …") is what "tomorrow" and "Friday" count from
//   4. each sentence with a date or time becomes a proposal; a block of "When/Where/What" lines becomes one
//   5. cancelled ones are dropped, a later "7:30 it is" replaces an earlier "7?", the same thing twice is kept once
import { addDays, startOfDay } from 'date-fns';
import * as chrono from 'chrono-node';
import type { CalEvent, CalendarSource, Recurrence } from '../data/types';
import { parseQuick, type Parsed } from './quickparse';
import { guessKind } from './tasks';
import { parseIcs } from './ics';
import { parseItinerary, parseRides, type FlightInfo } from './flights';
import { parseCar, parseHotel, type TravelMode } from './travel';
import { encodeEvent, occurrences, splitOccurrenceId } from './recurrence';

export type ExtractKind = 'event' | 'deadline' | 'task';
export interface Proposal {
  kind: ExtractKind;
  parsed: Parsed;
  /** Where in the text it came from (character offsets), for highlighting. */
  from: number;
  to: number;
  /** How sure: 1 = stated plainly, lower = worked out (a guessed time, a relative day). Low ones start unticked. */
  confidence: number;
  why?: string;
  /** The meeting link (Zoom, Teams, Meet…) or the page it points to, and the details that go with it. */
  travel?: TravelMode; // a ride, a hotel check-in/out or a rental car's pick-up/return (lib/travel.ts)
  flight?: FlightInfo; // a flight from a booking: shown on its airports' clocks, with its countdown and reminders
  url?: string;
  notes?: string;
  /** A series from a calendar file: the dates its rule gives that the file skips (occurrence keys). */
  exdates?: number[];
}
export interface Extraction {
  proposals: Proposal[];
  /** What was seen but left out, and why ("Sent: …" — when the email was sent). */
  skipped: { text: string; why: string }[];
}

const MAX_TEXT = 200_000;
const MAX_DATES = 40; // of one series that can't be written as a rule, offered one by one
const DAY = 86_400_000;

// ---------------------------------------------------------------- what isn't the message
const HEADER = /^\s*(?:from|to|cc|bcc|sent|date|reply-to|received|message-id|importance|attachments?)\s*:/i;
const SIGNOFF = /^\s*(?:best|best regards|regards|kind regards|warm regards|thanks|thank you|many thanks|cheers|sincerely|yours|all the best|talk soon|-- ?)\s*[,!.]?\s*$/i;
const QUOTED = /^\s*>|^\s*On .{5,120}wrote:\s*$|^-{2,}\s*original message\s*-{2,}/i;
const FORWARDED = /^\s*-{2,}\s*forwarded message\s*-{2,}\s*$|^\s*begin forwarded message:\s*$/i;
const ORIGINAL = /^\s*-{2,}\s*original message\s*-{2,}\s*$/i;
const LINE_MAX = 2000;
const FOOTER = /©|\bcopyright\b|\bunsubscribe\b|\ball rights reserved\b|\bprivacy policy\b|\bview (?:this|in) (?:email|browser)\b/i;
// "Maya Chen  2:14 PM", "[10:42] Sam", a receipt's "11/22/2026 14:31": when a message was written, not a plan.
// A name is capitalised words and holds no day or date ("Dinner Friday 7:30pm" is a plan), and a name with a time is a
// stamp only above the message it stamps (`stamp`, below). These patterns were one, case-blind: any line of up to four
// words and a time — "Dentist tomorrow 3:30 pm" — was thrown away, and so was any line ending in "1/8/2027 09:30".
const DATE_WORD = /^(?:mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs?|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|today|tomorrow|tonight|yesterday|noon|midnight|next|this)\.?$/i;
const NAME_STAMP = /^\s*([A-Z][\w.'-]*(?:\s[A-Z][\w.'-]*){0,3})\s+(?:\d{1,2}:\d{2}\s?(?:[aApP]\.?[mM]\.?)?|[Yy]esterday|[Tt]oday)\s*$/;
const BRACKET_STAMP = /^\s*\[?\d{1,2}:\d{2}(?:\s?[aApP][mM])?\]\s*[A-Z][\w.'-]*(?:\s[A-Z][\w.'-]*)?\s*$/;
// (a receipt's: the line itself, one with seconds, or set off from a shop's name — "LOBLAWS #1023  — 11/22/2026 14:31")
const RECEIPT_STAMP = /^\s*(?:[\w ]{0,24}:\s*)?\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}:\d{2}\s*$|(?:^|\s[—–|-]|\s{2,})\s*\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}\s*$|\btracking\s*(?:#|no\.?|number)?:?\s*[\d ]{10,}/i;
/** A line shaped like a chat's "Name 2:14 PM": the name and the minutes past the hour — or null. */
function nameStamp(s: string) {
  const m = NAME_STAMP.exec(s);
  if (!m || m[1].split(/\s+/).some((w) => DATE_WORD.test(w))) return null;
  const min = /:(\d{2})/.exec(s.slice(m[1].length));
  return { name: m[1].toLowerCase(), minutes: min ? +min[1] : null };
}
/** Is this line only a stamp (who wrote the next line, and when)? `next`: the line after it; `chat`: is the text a
 *  chat log (`isChat`)?
 *  "Group Meeting 2:30 PM" over "MP 2318" has the same shape as "Maya Chen 2:14 PM" over her message. What tells a
 *  chat's stamp from a plan: it stands over a message (never over another line of its kind — "Dentist 3:30 pm" /
 *  "Haircut 5:00 pm" are two plans), in a text where somebody writes twice or a stamp shows a minute nothing is ever
 *  scheduled at (2:14). */
function stamp(s: string, next: string | undefined, chat: boolean) {
  if (BRACKET_STAMP.test(s)) return true;
  // ("When:  12/18/2026 14:00" — a label, padded as mail programs pad it — is the appointment, not a receipt's stamp)
  if (RECEIPT_STAMP.test(s)) return !/^\s*[^:\d]{1,40}:\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}\s*$/.test(s);
  return chat && !!nameStamp(s) && !!next?.trim() && !nameStamp(next);
}
function isChat(lines: string[]) {
  const names = new Map<string, number>();
  let odd = false;
  for (const [n, l] of lines.entries()) {
    const m = l.length < 80 ? nameStamp(l.replace(/\r$/, '')) : null;
    const next = lines[n + 1]?.replace(/\r$/, '');
    if (!m || !next?.trim() || nameStamp(next)) continue;
    names.set(m.name, (names.get(m.name) ?? 0) + 1);
    if (m.minutes !== null && m.minutes % 5 !== 0) odd = true;
  }
  return odd || [...names.values()].some((n) => n > 1);
}
// "Returns accepted within 30 days", "valid for 12 months", "allow 5–7 business days": a rule, not an appointment
const POLICY = /\b(?:within|for up to|up to|allow|takes?|valid for|expires? in|after)\s+\d+(?:\s*[-–]\s*\d+)?\s+(?:business\s+|working\s+|calendar\s+)?(?:days?|weeks?|months?|hours?)\b(?!\s+(?:from now|before))|\b(?:returns?|refunds?|exchanges?)\s+(?:are\s+)?(?:accepted|available|policy)\b/i;
const CANCELLED = /\b(?:cancel+ed|called off|postponed|no longer|won'?t be happening|is off\b|scrapped)\b/i;
const PAST_REF = /\b(?:thank(?:s| you) (?:to )?(?:everyone|all) who|was held|took place|last (?:week|month|year)|came out to|attended)\b/i;

/** The lines that carry the message, with their offsets: headers, quoted replies, signatures and footers are left out. */
function messageLines(text: string) {
  return joinWrapped(rawLines(text));
}
/** Lines that are one sentence wrapped across two (a PDF's, a narrow email's) joined back: a line that doesn't end a
 *  sentence, followed by one that continues it in lowercase or with the rest of a date/time. */
function joinWrapped(lines: { s: string; at: number }[]) {
  const out: { s: string; at: number }[] = [];
  for (const l of lines) {
    const prev = out[out.length - 1];
    const cont = prev && prev.s.trim() && l.s.trim() && !/[.!?:;]\s*$/.test(prev.s) && !KEY.test(l.s) && !/^\s*[-•*·–]|^\s*\d{1,2}[.)]\s/.test(l.s) &&
      (/^\s*[a-z(]/.test(l.s) || /^\s*(?:from|at|until|to|and|in|on)\b/i.test(l.s) || (prev.s.length > 45 && /^\s*\d/.test(l.s)));
    if (cont) prev.s = `${prev.s.trimEnd()} ${l.s.trim()}`;
    else out.push({ ...l });
  }
  return out;
}
function rawLines(text: string) {
  const lines: { s: string; at: number }[] = [];
  let at = 0, signed = false, quoted = false;
  let inHeader = /^\s*(?:from|to|sent|date|subject)\s*:/i.test(text);
  const all = text.split('\n');
  const chat = isChat(all);
  for (const [n, raw] of all.entries()) {
    // (a line thousands of characters long — a picture as data, a run of spaces — is no sentence about a plan, and
    // reading it as one took the sentence patterns many seconds)
    const s = raw.length > LINE_MAX ? raw.slice(0, LINE_MAX).replace(/\s{50,}/g, (m) => m.slice(0, 50)).replace(/\r$/, '') : raw.replace(/\r$/, '');
    const here = at;
    at += raw.length + 1;
    // A forwarded message is the message: what follows the marker is read (its own From/To/Date lines are headers).
    // "Original Message" is a quoted reply only under a reply — with nothing above it, it's a forward too.
    if (FORWARDED.test(s) || (ORIGINAL.test(s) && !lines.some((l) => l.s.trim()))) {
      inHeader = true;
      continue;
    }
    if (QUOTED.test(s)) quoted = true;
    if (quoted || signed) continue;
    if (SIGNOFF.test(s)) { signed = lines.length > 0; continue; }
    // (header lines only at the top of an email: "Date: December 2" further down is the appointment)
    if ((inHeader && HEADER.test(s)) || FOOTER.test(s) || stamp(s, all[n + 1], chat)) continue;
    if (!s.trim()) inHeader = false;
    lines.push({ s, at: here });
  }
  return lines;
}

/** The document's own date: "Sent: Monday, November 23, 2026 9:12 AM", "Date: 2026-11-20" — else now. */
export function documentDate(text: string, now: Date) {
  // (only in an email's header — "Date: December 2" in a confirmation is the appointment, not when it was sent)
  // (a forwarded message: when the message inside was sent — its "tomorrow" counts from then, not from the forward)
  const fwd = /^\s*-{2,}\s*(?:forwarded message|original message)\s*-{2,}\s*$|^\s*begin forwarded message:\s*$/im.exec(text.slice(0, 8000));
  const inner = fwd ? /^\s*(?:sent|date)\s*:\s*(.+)$/im.exec(text.slice(fwd.index).split('\n').slice(0, 12).join('\n')) : null;
  const head = text.split('\n').slice(0, 15).join('\n');
  if (!inner && !/^\s*(?:from|to)\s*:/im.test(head)) return now;
  const m = inner ?? /^\s*(?:sent|date)\s*:\s*(.+)$/im.exec(head);
  const d = m ? chrono.parseDate(m[1], now) : null;
  return d && Math.abs(d.getTime() - now.getTime()) < 400 * DAY ? d : now;
}

/** The subject or heading, as a fallback title: "Subject: Committee meeting + draft chapter" → "Committee meeting". */
function subjectOf(text: string) {
  const m = /^\s*subject\s*:\s*(?:(?:re|fwd?|fw)\s*:\s*)*(.+)$/im.exec(text);
  if (m) return m[1].split(/\s*(?:\+|&|—|–|-|\|)\s*/)[0].trim();
  const first = text.split('\n').map((s) => s.trim()).find((s) => s && s.length <= 70 && !HEADER.test(s));
  return first && !/[.!?:]$/.test(first) && first.split(/\s+/).length <= 9 ? first : undefined;
}

/** RRULE of a dropped VEVENT, as the app's rule — a guess at it: the caller keeps it only if it gives exactly the
 *  dates the file's own reader (lib/ics.ts) found. `last`: the series' last occurrence in the file (as shown), which
 *  is where a rule that says "COUNT=4" ends. */
function icsRule(text: string, last?: CalEvent): Recurrence | undefined {
  const m = /^RRULE:(.+)$/im.exec(text);
  if (!m) return undefined;
  const kv = Object.fromEntries(m[1].trim().split(';').map((x) => x.split('=') as [string, string]));
  let freq = ({ DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' } as const)[kv.FREQ as 'DAILY'] as Recurrence['freq'] | undefined;
  if (!freq) return undefined;
  const codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const days = (kv.BYDAY ?? '').split(',').map((d) => /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d.trim())).filter((x): x is RegExpExecArray => !!x).map((x) => ({ n: x[1] ? +x[1] : 0, d: codes.indexOf(x[2]) }));
  const rule: Recurrence = { freq, interval: Math.max(1, +(kv.INTERVAL ?? 1) || 1) };
  // "every day, Monday to Friday" is the app's weekly rule on those days
  if (freq === 'daily' && days.length && rule.interval === 1) freq = rule.freq = 'weekly';
  if (freq === 'weekly' && days.length) rule.byDay = [...new Set(days.map((x) => x.d))];
  if (freq === 'monthly') {
    // "the first Tuesday" (BYDAY=1TU, or BYDAY=TU;BYSETPOS=1), "the 2nd and 4th Monday", "the 1st and 15th"
    const which = days.some((x) => x.n) ? days.map((x) => x.n) : (kv.BYSETPOS ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0);
    if (days.length && which.length && new Set(days.map((x) => x.d)).size === 1) {
      rule.byDay = [days[0].d];
      if (which.length === 1) rule.nth = which[0];
      else rule.nths = which;
    } else if (kv.BYMONTHDAY) rule.byMonthDay = kv.BYMONTHDAY.split(',').map(Number).filter((n) => Number.isInteger(n) && n !== 0);
  }
  const u = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(kv.UNTIL ?? '');
  if (u) rule.until = u[7] ? Date.UTC(+u[1], +u[2] - 1, +u[3], +u[4], +u[5], +u[6]) : new Date(+u[1], +u[2] - 1, +u[3], u[4] ? +u[4] : 23, u[5] ? +u[5] : 59).getTime();
  else if (kv.COUNT && last) rule.until = last.allDay ? new Date(new Date(last.start).getFullYear(), new Date(last.start).getMonth(), new Date(last.start).getDate(), 23, 59).getTime() : last.start;
  return rule;
}

/** Does `rule`, started on the series' first date, give the dates the file lists? Returns the dates it gives that the
 *  file doesn't (skipped ones — EXDATE, or an occurrence changed into an event of its own): the series skips them.
 *  Null: it isn't that series (a date of the file's is missing, or too many would have to be skipped). */
const MAX_SKIPS = 60;
const isZone = (z: string) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};
/** Does `rule`, started at the group's first occurrence, give the file's dates? → the dates to skip, and the
 *  occurrences to offer apart (the ones the file itself moved off the rule: `changed`) — or null.
 *  (parseIcs hands events back as shown — all-day ones at local midnights. They are not decoded again here: beyond
 *  UTC+12 that second conversion put every all-day event of a dropped file on the day before.) */
function ruleFits(group: CalEvent[], changed: Set<CalEvent> | undefined, rule: Recurrence, to: number, zone?: string): { skip: number[]; apart: CalEvent[]; first: CalEvent } | null {
  const plain = group.filter((e) => !changed?.has(e));
  if (plain.length < 2) return null;
  const first = plain[0];
  const got = occurrences({ ...encodeEvent(first), id: 'drop-series', recurrence: rule, ...(zone ? { timeZone: zone } : {}) }, first.start, to).filter((o) => o.start < to);
  const have = new Set(got.map((o) => o.start));
  for (const e of plain) if (e.start < to && !have.has(e.start)) return null;
  // (a changed occurrence that still stands where the rule puts it — a new room, say — is one of the series)
  const want = new Set(group.filter((e) => !changed?.has(e) || have.has(e.start)).map((e) => e.start));
  const extra = got.filter((o) => !want.has(o.start));
  if (extra.length > MAX_SKIPS) return null;
  return { skip: extra.map((o) => splitOccurrenceId(o.id).start), apart: group.filter((e) => changed?.has(e) && !have.has(e.start)), first };
}

/** Written dates made plain for the reader: a weekday in front of a full date goes ("Thursday, December 10", "Thu 17
 *  Dec 2026" — the date says it), "Dep 10:00 Arr 14:24" is a range. */
const SMALL: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const ORD_W: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, thirtieth: 30 };
const ordWord = (w: string) => {
  const m = /^(twenty|thirty)[-\s]?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)$/i.exec(w);
  return m ? (m[1].toLowerCase() === 'twenty' ? 20 : 30) + ORD_W[m[2].toLowerCase()] : ORD_W[w.toLowerCase()];
};
const ORD_RE = '(?:(?:twenty|thirty)[-\\s]?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth|thirtieth)';
/** Formal dates in words: "June twelfth, two thousand twenty-seven" → "June 12 2027"; "the first of April" → "April 1". */
function wordDates(t: string) {
  const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
  t = t.replace(/\btwo thousand(?:\s+and)?\s+(twenty|thirty)(?:[-\s](one|two|three|four|five|six|seven|eight|nine))?\b/gi, (_, tens: string, one?: string) => String(2000 + (tens.toLowerCase() === 'twenty' ? 20 : 30) + (one ? SMALL[one.toLowerCase()] : 0)));
  t = t.replace(new RegExp(`\\b${MON}\\s+(?:the\\s+)?(${ORD_RE})\\b`, 'gi'), (m, _mo: string, o: string) => m.replace(o, String(ordWord(o))).replace(/\s+the\s+/i, ' '));
  t = t.replace(new RegExp(`\\b(?:the\\s+)?(${ORD_RE})\\s+(?:day\\s+)?of\\s+${MON}\\b`, 'gi'), (m, o: string) => `${m.replace(/^(?:the\s+)?\S+(?:[-\s](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth))?\s+(?:day\s+)?of\s+/i, '')} ${ordWord(o)}`);
  return t;
}

function plainDates(t: string) {
  t = wordDates(t);
  // an itinerary's "07:30 → 13:10" is a range
  t = t.replace(/(\d{1,2}:\d\d)\s*(?:→|->|⇒|➔)\s*(\d{1,2}:\d\d)/g, '$1-$2');
  // a rota's shorthand: "3p-11p", "7a–3p" → "3pm-11pm"
  t = t.replace(/\b(\d{1,2}(?::\d\d)?)([ap])(?=\s*[-–]\s*\d{1,2}(?::\d\d)?[ap]\b)/gi, '$1$2m').replace(/(?<=[-–]\s*)(\d{1,2}(?::\d\d)?)([ap])\b/gi, '$1$2m');
  const WD = '(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|nesday|sday|urday)?\\.?,?';
  const MON = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?';
  return t
    .replace(new RegExp(`\\b${WD}\\s+(?=(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+${MON}|${MON}\\s+\\d{1,2}\\b|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2})`, 'gi'), '')
    .replace(/\bdep(?:art(?:s|ure)?)?\.?\s*:?\s*(\d{1,2}:\d\d(?:\s*[ap]m)?)\s+arr(?:ives?|ival)?\.?\s*:?\s*(\d{1,2}:\d\d(?:\s*[ap]m)?)/gi, '$1 - $2');
}
const LENGTH = /\b(?:plan for|allow|it(?:'ll| will) (?:take|last|run)|lasts?|runs?|about|approx(?:imately)?\.?)\s+(?:about\s+)?(\d+(?:\.\d+)?|an?|one|two|three)\s*(hours?|hrs?|minutes?|mins?)\b/i;
/** "Dentist appointment" for a dental clinic's confirmation, and the like — when the document is about an appointment. */
function appointmentTitle(text: string) {
  if (!/\bappointment\b/i.test(text)) return undefined;
  const kinds: [RegExp, string][] = [[/\bdent(?:al|ist)\b/i, 'Dentist appointment'], [/\bvet(?:erinary)?\b|\banimal hospital\b/i, 'Vet appointment'], [/\b(?:physio(?:therapy)?)\b/i, 'Physio appointment'], [/\b(?:optometr\w*|eye exam)\b/i, 'Eye exam'], [/\b(?:salon|barber|haircut)\b/i, 'Haircut'], [/\b(?:clinic|doctor|dr\.|physician|medical)\b/i, "Doctor's appointment"]];
  return kinds.find(([re]) => re.test(text))?.[1] ?? 'Appointment';
}

// ---------------------------------------------------------------- units: sentences and When/Where blocks
interface Unit { s: string; from: number; to: number; where?: string; what?: string; heading?: string }
const KEY = /^\s*(when|date|time|where|location|venue|place|room|what|event|title|deadline|due|rsvp)\s*[:\-–]\s*(.+)$/i;

function units(text: string): Unit[] {
  const out: Unit[] = [];
  const lines = messageLines(text);
  let block: Unit | null = null;
  let heading: string | undefined;
  const flush = () => { if (block) out.push(block); block = null; };
  for (const { s: line, at } of lines) {
    // a chat line: "[11/23, 9:52 PM] Priya: dinner thursday" — the stamp is when it was sent, the name who said it
    // (links hidden from the reader — a Zoom ID is all digits — and kept for the event: attachLinks)
    // ("2pm...then reception": a run of dots is a pause, written as one character so the sentence isn't cut there —
    // cut, the words before the dots were in no sentence at all, and the next began with a dot)
    const raw = line.replace(URL_RE, (m) => ' '.repeat(m.length)).replace(/\.{2,}/g, (m) => `…${' '.repeat(m.length - 1)}`).replace(/^\s*\[[^\]]{3,30}\]\s*/, (m) => ' '.repeat(m.length)).replace(/^(\s*)([A-Z][a-zA-Z .'-]{0,20}?(?:\s*\p{Extended_Pictographic})?)\s*:\s+(?=\S)/u, (m, sp: string, who: string, at: number, all: string) => (/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|today|tomorrow|tonight)[a-z]*\b/i.test(who) || KEY_WORD.test(who.trim()) || isLabel(who, all.slice(at + m.length)) || onlyWhen(all.slice(at + m.length)) ? m : sp + ' '.repeat(m.length - sp.length)));
    const s = plainDates(raw);
    const kv = KEY.exec(s);
    if (kv) {
      const k = kv[1].toLowerCase(), v = kv[2].trim();
      block ??= { s: '', from: at, to: at + raw.length, heading };
      block.to = at + raw.length;
      if (/^(where|location|venue|place|room)$/.test(k)) block.where = v;
      else if (/^(what|event|title)$/.test(k)) block.what = v;
      else block.s += (block.s ? ' ' : '') + (/^(deadline|due|rsvp)$/.test(k) ? `${k} ${v}` : v);
      continue;
    }
    flush();
    if (!s.trim()) continue;
    // a short line with no date of its own is a heading for what follows ("Train 45 Toronto → Ottawa")
    if (/^\s*(?:dear|hi|hello|hey|good (?:morning|afternoon|evening))\b[^.!?\d]{0,40},?\s*$/i.test(s)) continue; // ("Hi TAs," alone)
    if (s.trim().length <= 70 && !/\d{1,2}[:/]\d|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d/i.test(s) && !/[.!?]$/.test(s.trim())) heading = s.trim().replace(/[:\-–]\s*$/, '');
    // a line may hold several sentences; each is a unit (bullets and "Date: thing" newsletter lines too)
    const re = /[^.!?\n—]+?(?:[.!?]+(?=\s|$)|\s+—\s+|\s+-{1,2}\s+(?=[a-z])|$)/gi;
    // (split the line as written, so a unit's span is where it really sits; then make each piece plain)
    for (const m of innerDots(raw).matchAll(re)) {
      const t = plainDates(m[0].replaceAll(DOT, '.')).trim();
      if (t.length < 4) continue;
      out.push({ s: t.replace(/^(?:[-•*·–]+\s*|\d{1,2}[.)]\s+)/, ''), from: at + m.index!, to: at + m.index! + m[0].length, heading });
    }
  }
  flush();
  return out;
}

// A full stop that doesn't end a sentence, hidden from the splitter above (one character for one, so every offset
// holds): inside a word or number ("p.m.", "3.30pm", "ctap.example.ca", "v2.1"), and after an abbreviation that
// carries on ("Dec. 18", "Thurs. at 3", "Dr. Lee", "St. Michael's", "9:15 a.m. at…"). Taken for sentence ends, the
// first kind left the words before it in no sentence at all — "The talk is Thursday at 3 p.m." was read as nothing —
// and the second cut the date from its event ("…on Dec." / "18 at 2 pm": an event called "18", today).
const DOT = '\u2024';
const MONTH_ABBR = 'jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const DAY_NAME = '(?:Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
const MONTH_NAME = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const ZONE_ABBR = '(?:[ECMPA][SD]?T|H[SD]T|AK[SD]T|N[SD]T|UTC|GMT|BST|CES?T|EES?T|WES?T|IST|JST|KST|SGT|HKT|A[ECW][SD]T|NZ[SD]T)';
const INNER_DOTS: RegExp[] = [
  /\.(?=[^\s.!?])/g, // (inside a word or a number, or before a comma or a bracket: only one before a space can end a sentence)
  new RegExp(`(?<=\\b(?:${MONTH_ABBR}))\\.(?=\\s+\\d)`, 'gi'), // "Dec. 18"
  // "Thurs. at 3", "Fri. Dec 18" (what follows in lower case, a number or a month: "…where I sat. Then" is two sentences)
  /(?<=\b(?:[Mm]on|[Tt]ues?|[Ww]ed|[Tt]hu(?:rs?)?|[Ff]ri|[Ss]at|[Ss]un))\.(?=,?\s+(?:[a-z\d]|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)))/g,
  // "Dr. Lee" — as written, with its capital: "the delay is 5 ms. The talk…" is two sentences
  /(?<=\b(?:Dr|Prof|Mr|Mrs|Ms|Mx))\.(?=\s+\S)/g,
  /(?<=\b(?:vs|approx|e\u2024g|i\u2024e))\.(?=\s+\S)/gi,
  // an address carries on in lower case, a number or a compass point ("Bloor St. W"); "1080 Bathurst St. Please bring…" doesn't
  /(?<=\b(?:St|Ave|Blvd|Rd|Rm|Bldg|Apt|Ste|Dept|Univ))\.(?=\s+(?:[a-z\d#]|[NSEW]\b))/g,
  /(?<!\d\s+[\w'’-]+\s+)(?<=\bSt)\.(?=\s+[A-Z][a-z])/g, // a saint: "St. Michael’s" (no street number before it)
  /(?<=\bNo)\.(?=\s+\d)/g, // "No. 5"
  // "9:15 a.m. at 123 Bloor" — and the time before its day, as formal email has it: "at 3 p.m. Thursday", "at 3 p.m.
  // Dec. 17", "at 9 a.m. EST". (Cut there, the first half was a time with no day — a ticked event today — and the
  // second a day with no time.) "…at 2 P.M. Bring your laptop." is still two.
  new RegExp(`(?<=\\b[aApP]\u2024?[mM])\\.(?=,?\\s+(?:[a-z\\d(]|${DAY_NAME}\\b|${MONTH_NAME}[.\u2024]?\\s+\\d|${ZONE_ABBR}\\b))`, 'g'),
];
// An initial: "Mary J. Blige", "J. R. Smith", "Regards, J. Smith". One capital before a full stop is also how a
// sentence ends after "section A", "Room B", "Bloor St. W" — so it is an initial only after a name-like word (not one
// of the words a letter labels), another initial, a comma, or at the start of the line.
const LETTERED = /^(?:room|rm|section|sec|plan|building|bldg|hall|gate|terminal|platform|group|lab|part|appendix|option|level|floor|block|unit|suite|wing|lot|row|door|vitamin|grade|class|type|phase|zone|track|table|figure|fig|exhibit|schedule|form|studio|theatre|theater|lecture|tutorial|panel|session|team|stream|version|model|series|exit|entrance|pier|dock|bay|stage|court|field|pool|tower|pod|ward|parking|garage|line|route|vitamins?)$/i;
const INITIAL = /(?<=(?:^|[\s(])[A-Z])\.(?=\s+[A-Z][a-z])/g;
function isInitial(s: string, dot: number) {
  const before = s.slice(0, dot - 1);
  if (!before.trim()) return true;
  const prev = /(\S+)\s+$/.exec(before)?.[1];
  if (!prev) return /\($/.test(before);
  if (/[,;:]$/.test(prev)) return true;
  if (/^[A-Z][.\u2024]$/.test(prev)) return true;
  return /^[A-Z][a-z'’-]+$/.test(prev) && !LETTERED.test(prev);
}
const innerDots = (s: string) => INNER_DOTS.reduce((t, re) => t.replace(re, DOT), s).replace(INITIAL, (m, at: number, all: string) => (isInitial(all, at) ? DOT : m));

// "by Friday", "by Dec 18", "by 5pm", "by the 18th", "by end of day" — a deadline. Whole day and month words only:
// by their first three letters, "by Mark", "by Maria", "by Jane", "by Julian", "by Sunil" and "by Decker" were all
// deadlines, and so was "by 3 students".
const BY_DAY = 'mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?';
const BY_MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const BY_WHEN = new RegExp(
  `\\bby\\s+(?:the\\s+)?(?:end\\b|close\\b|eod\\b|cob\\b|noon\\b|midnight\\b|tonight\\b|today\\b|tomorrow\\b|next\\b|this\\b` +
    `|\\d{1,2}(?::\\d\\d)?\\s*[ap]\\.?m\\b|\\d{1,2}:\\d\\d|\\d{1,2}[/.-]\\d{1,2}\\b|\\d{4}-\\d\\d|\\d{1,2}(?:st|nd|rd|th)\\b` +
    `|\\d{1,2}(?=\\s*(?:$|[,.;!?)]|on\\b|this\\b|next\\b|tomorrow\\b|today\\b|tonight\\b|(?:${BY_DAY}|${BY_MONTH})\\b))` +
    `|(?:${BY_DAY})\\b\\.?(?!\\s+[A-Z][a-z]+\\b(?<!\\b(?:${DAY_NAME}|${MONTH_NAME})))` +
    `|(?:${BY_MONTH})\\b\\.?(?=\\s+\\d|\\s*$|\\s*[,.;!?)]))`,
  'i',
);
/** Nothing but a day and an hour: "Thursday 3pm", "Tomorrow", "Dec 18, 2:30 – 4 pm". After "Committee Meeting:" it
 *  means the words before the colon are the only name the thing has (as a speaker's name they were thrown away, and
 *  the event was called "Thursday 3pm"); alone on a line it is the day of the lines under it. */
const WHEN_WORDS = /\b(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b\.?|\b(?:today|tomorrow|tonight|noon|midnight|this|next|week|morning|afternoon|evening|at|on|from|to|until|the|of|and)\b|\d{1,2}(?:st|nd|rd|th)\b|\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\b\.?)?|\b(?:19|20)\d\d\b/gi;
const onlyWhen = (s: string) => /[a-z\d]/i.test(s) && !/[a-z\d]/i.test(s.replace(/\b[A-Z]{2,4}\b/g, '').replace(WHEN_WORDS, ''));
// (the words a block is labelled with — KEY, below — are not somebody speaking either)
const KEY_WORD = /^(?:when|date|time|where|location|venue|place|room|what|event|title|deadline|due|rsvp)$/i;
/** "Pre-proposal webinar: Wednesday, December 9, 1:00 pm" — what stands before the colon is the thing, not who is
 *  speaking: it isn't written like a name (each word capitalised), and a day or an hour follows it directly. */
const isLabel = (who: string, rest: string) =>
  !/^[A-Z][a-zA-Z.'-]*(?:\s+[A-Z][a-zA-Z.'-]*){0,2}(?:\s*\p{Extended_Pictographic})?$/u.test(who.trim()) &&
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|today\b|tomorrow\b|tonight\b|next\b|this\b|\d)/i.test(rest);
const hasWhen = (s: string, now: Date) => chrono.parse(s, now, { forwardDate: true }).some((r) => r.start.isCertain('day') || r.start.isCertain('weekday') || r.start.isCertain('hour')) || /\b(?:by|on|before|until)\s+the\s+\d{1,2}(?:st|nd|rd|th)\b/i.test(s); // ("reply by the 18th")
const GENERIC = /^(?:it|this|that|we|let'?s|meet|the meeting|meeting|event|new event|untitled|please|reminder|note|join(?: the)? meeting|join (?:on|with) (?:zoom|teams)|alternatively|add to calendar)$|\|.*\|/i;

/** A short, natural title for what a sentence describes, when the reader's own is a whole clause. */
function tidyTitle(title: string, unit: Unit, subject?: string, preferSubject = false) {
  let t = (unit.what ?? title).trim();
  // "Running late… see you" (at 6:30): the clause the time belongs to names the thing — the last one, unless that is
  // only a question about it ("dinner friday at 7… does that work?")
  if (t.includes('…')) {
    const parts = t.split('…').map((x) => x.replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')).filter(Boolean);
    const tail = /^(?:does|do|did|is|are|will|would|can|could|should|ok(?:ay)?|right|yes|no|let me know|thoughts|sounds?|works?|if|or)\b/i;
    t = parts.filter((x) => !tail.test(x)).pop() ?? parts[0] ?? '';
  }
  t = t.replace(/^(?:please\s+)?(?:note|reminder|fyi|just a reminder)\s*(?:that|:)?\s*/i, '')
    .replace(/^(?:we(?:'re| are| will| ?'ll)?|i(?:'m| am| will| ?'ll)?|you(?:'re| are)?|let'?s|can we|could we|shall we|our)\s+(?:have\s+(?:a|an|the|our)\s+|be\s+having\s+(?:a|an|the|our)\s+|meet(?:ing)?\s*(?:for|to)?\s*|do\s+|hold\s+(?:a|an|the|our)\s+)?/i, '')
    .replace(/^(?:(?:you(?:'re| are)\s+)?(?:cordially\s+)?invited\s+to|join us (?:for|at)|please join us (?:for|at)|we invite you to|welcome to)\s+/i, '')
    .replace(/^(?:the|a|an|our|your)\s+/i, '')
    .replace(/\s*\(\s*\d+(?:\.\d+)?\s*(?:h|hrs?|hours?|mins?|minutes?)\s*\)/gi, '') // ("(1.5 h)": how long, not what)
    .replace(/\s*,?\s*\b(?:room|rm)\s+[\w-]+\s*$/i, '')
    .replace(/(?:\s+(?:on|at|in|from|by))+\s*[,;]?\s*$/i, '')
    .replace(/\s+(?:is|are|will be|has been|have been|was)\s*(?:on|scheduled|set|planned|booked)?\s*(?:for)?\s*$/i, '')
    .replace(/\s+(?:is|are)\s+(?:scheduled|set|planned|booked)(?:\s+for)?\b.*$/i, '')
    .replace(/[,;:]\s*$/, '')
    .trim();
  const junk = !t || GENERIC.test(t) || t.split(/\s+/).length > 9 || t.length < 3 ||
    /^[\d\s:,.\-–/]+$|^(?:dep|arr|coach|seat|gate|platform|time|date|dates|hours|runs|welcome|this confirms|confirm|want to|if not|arrive|all |unless|moves?|no )\b|^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}$|\b(?:is|are|was|were|be)\s*$|[,(]\s*$/i.test(t);
  if (junk) t = (preferSubject ? subject : undefined) ?? (unit.heading && unit.heading.split(/\s+/).length <= 9 && !/^this confirms|:$/i.test(unit.heading) ? unit.heading : subject ?? t);
  return t ? t[0].toUpperCase() + t.slice(1) : 'New event';
}

/** Pasted HTML source or Markdown, as plain text with every character where it was (the highlights still line up):
 *  tags and ** markers become spaces, a closing block tag a line break, an entity its character. */
const blank = (m: string) => m.replace(/[^\n]/g, ' ');
const ENTITY: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', hellip: '…' };
export function unmark(text: string) {
  let t = text;
  if ((t.match(/<\/?(?:p|br|div|li|ul|td|tr|table|b|strong|span|h\d|a)\b[^>]*>/gi)?.length ?? 0) >= 3) {
    t = t.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, blank)
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d|\/table)\b[^>]*>/gi, (m) => '\n' + ' '.repeat(m.length - 1))
      .replace(/<[^>\n]*>/g, blank)
      .replace(/&(#\d+|[a-z]+);/gi, (m, n: string) => {
        const c = n[0] === '#' ? String.fromCharCode(+n.slice(1)) : ENTITY[n.toLowerCase()];
        return c === undefined ? m : c + ' '.repeat(m.length - 1);
      });
  }
  return t.replace(/\*\*|__(?=\w)|(?<=\w)__/g, blank);
}

// ---------------------------------------------------------------- the reading
export function extract(input: string, calendars: CalendarSource[], now = new Date()): Extraction {
  const text = unmark(input.length > MAX_TEXT ? input.slice(0, MAX_TEXT) : input);
  const skipped: Extraction['skipped'] = [];

  // 1. whole formats
  if (/BEGIN:VEVENT/i.test(text)) {
    const cal = parseIcs(text, 'drop', now.getTime() - 30 * DAY, now.getTime() + 800 * DAY);
    // A repeating event comes back as its occurrences. One proposal per series — its first date, with its rule — when
    // a rule of the app's gives exactly those dates (less the ones to skip); else its dates one by one. (The rule
    // used to be read here on its own, in part: "4 times" repeated for ever, "the first Tuesday" became "the 5th",
    // a weekday-only rule ran through weekends, and skipped dates were back.)
    const groups = new Map<string, CalEvent[]>(); // (one per series: the occurrences' ids share its part)
    for (const e of cal.events.sort((a, b) => a.start - b.start)) {
      const k = e.id.split('~').slice(0, 2).join('~');
      groups.set(k, [...(groups.get(k) ?? []), e]);
    }
    const until = now.getTime() + 798 * DAY; // (compared short of the far edge, where the two readers may round differently)
    const proposals: Proposal[] = [];
    const propose = (e: CalEvent, recurrence?: Recurrence, skip?: number[], zone?: string) => {
      const parsed: Parsed = { title: e.title, start: e.start, end: e.end, allDay: e.allDay, location: e.location, hasDate: true, hasDay: true, hasTime: !e.allDay, timeFromWords: false, hasEnd: true, recurrence, ...(zone ? { timeZone: zone } : {}) };
      const link = e.url ?? meetingLinks(e.notes ?? '')[0]?.url ?? e.location?.match(URL_RE)?.[0];
      proposals.push({ kind: 'event', parsed, from: 0, to: text.length, confidence: 1, why: 'calendar file (.ics)', ...(skip?.length ? { exdates: skip } : {}), ...(link ? { url: link } : {}), ...(e.notes?.trim() ? { notes: e.notes.trim().slice(0, 2000) } : {}) });
    };
    for (const [key, g] of groups) {
      // (the series' own rule, as parseIcs read it: by the file's UID, not by a title that may be wrapped, missing or
      // shared with another series)
      const info = g.length > 1 ? cal.series?.get(key) : undefined;
      const rule = info ? icsRule(`RRULE:${info.rule}`, g[g.length - 1]) : undefined;
      let series: (NonNullable<ReturnType<typeof ruleFits>> & { zone?: string }) | undefined;
      // on this device's clock — or, where that drifts from the file's dates (another zone's daylight saving, a time
      // given in UTC), on the clock the file names: the series then keeps to that one
      if (rule)
        for (const zone of [undefined, ...(info!.zone && !g[0].allDay && isZone(info!.zone) ? [info!.zone] : [])]) {
          const fit = ruleFits(g, cal.changed, rule, until, zone);
          if (fit) { series = { ...fit, zone }; break; }
        }
      if (series && rule) {
        // A rule with parts the app's can't say ("only in term months", "in week 20") fits with the other dates
        // skipped — but only as far as the file was read. Past that the skipped months would be back: it ends there.
        if (series.skip.length && rule.until === undefined && /\bBY(?:MONTH|WEEKNO|YEARDAY|HOUR|MINUTE)=/i.test(info!.rule)) {
          const last = g[g.length - 1];
          rule.until = last.allDay ? new Date(new Date(last.start).getFullYear(), new Date(last.start).getMonth(), new Date(last.start).getDate(), 23, 59).getTime() : last.start;
          skipped.push({ text: g[0].title, why: `read up to ${new Date(last.start).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })} — it repeats in a way Worldline can’t write in full, so the series ends there` });
        }
        propose(series.first, rule, series.skip, series.zone);
        // (a meeting the file moved to another hour or day: the series skips that date, and the moved one stands apart)
        for (const e of series.apart) propose(e);
      } else if (info) {
        // a rule there was, and no rule of the app's gives its dates: the first of them, one by one
        for (const e of g.slice(0, MAX_DATES)) propose(e);
        if (g.length > MAX_DATES) skipped.push({ text: g[0].title, why: `${g.length - MAX_DATES} more dates of it — it repeats in a way Worldline can’t write as one rule; subscribe to the calendar instead` });
      } else for (const e of g) propose(e); // (events the file lists one by one are each offered, however many share a title)
    }
    proposals.sort((a, b) => a.parsed.start - b.parsed.start);
    return { proposals, skipped };
  }
  if (/\b(?:automatic reply|auto-?reply|out of (?:the )?office)\b/i.test(text.slice(0, 600)) || /\bterms (?:of service|and conditions)\b/i.test(text.slice(0, 800)))
    return { proposals: [], skipped: [{ text: text.slice(0, 80), why: 'an automatic reply or terms — nothing to add' }] };
  const flights = parseItinerary(text, now);
  const rides = flights.length ? [] : parseRides(text, now);
  const stays = [...parseHotel(text, now), ...parseCar(text, now)];
  let docNow = documentDate(text, now);
  // a shift schedule: three or more lines that are just a day and hours ("Wed 3p-11p", "12/6 D 07:00-19:30")
  const ROTA_LINE = /^[ \t]*(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?|\d{1,2}\/\d{1,2})[ \t]+(?:(?:[DNE]|day|night|eve)[ \t]+)?(?:\d{1,2}(?::?\d\d)?[ \t]*(?:[ap]m?[ \t]*)?[-–][ \t]*\d{1,2}(?::?\d\d)?(?:[ \t]*[ap]m?)?|off|rest|—)[ \t]*$/i;
  // (short lines only: a schedule row is short, and a long line can't make the pattern slow)
  const isRota = (l: string) => l.length < 80 && ROTA_LINE.test(l);
  const rota = text.split('\n').filter(isRota).length >= 3;
  if (rota) {
    // "Rota wk of Nov 30": its weekdays are that week's
    const wk = /\b(?:wk|week)\s+(?:of|starting|beginning|commencing)\s+([^\n—,(]+)/i.exec(text);
    const p = wk && parseQuick(wk[1], calendars, docNow);
    if (p?.hasDay) docNow = new Date(startOfDay(p.start).getTime() - DAY / 2);
  }
  const thread = /^\s*(?:\[[^\]]+\]\s*)?[A-Z][\w .'-]{0,20}:\s+\S/m.test(text) && (text.match(/^\s*(?:\[[^\]]+\]\s*)?[A-Z][\w .'-]{0,20}:\s+\S/gm)?.length ?? 0) >= 2 || /^\s*(?:re|fwd?):/im.test(text) || /\bwrote:\s*$/im.test(text);
  const appt = appointmentTitle(text);
  const subject = appt ?? subjectOf(text);

  // 4. each unit with a date or time
  let proposals: Proposal[] = flights.map((f) => ({
    kind: 'event' as const,
    parsed: { title: f.title, start: f.start, end: f.end, allDay: false, hasDate: true, hasDay: true, hasTime: true, timeFromWords: false, hasEnd: f.hasArrival, timeZone: f.flight.fromZone },
    from: 0, to: 0, confidence: 1, why: 'flight booking', flight: f.flight,
  }));
  for (const r of rides)
    proposals.push({ kind: 'event', parsed: { title: r.title, start: r.start, end: r.end, allDay: false, hasDate: true, hasDay: true, hasTime: true, timeFromWords: false, hasEnd: true, timeZone: r.zone, location: r.from }, from: 0, to: 0, confidence: 1, why: 'train or bus ticket', travel: r.mode });
  for (const s of stays)
    proposals.push({ kind: 'event', parsed: { title: s.title, start: s.start, end: s.end, allDay: false, hasDate: true, hasDay: true, hasTime: true, timeFromWords: false, hasEnd: true, timeZone: s.zone, ...(s.place ? { location: s.place } : {}) }, from: 0, to: 0, confidence: 1, why: s.mode.startsWith('car') ? 'car rental' : 'hotel booking', travel: s.mode });
  const cancelledDays = new Set<number>();
  let lastEvent: Proposal | null = null;
  const dayHeads = new Set<Proposal>(), usedHeads = new Set<Proposal>(), under = new Map<Proposal, Proposal>();
  for (const u of units(text)) {
    const s = u.s;
    const len = LENGTH.exec(s);
    if (len && lastEvent && !lastEvent.parsed.allDay && !hasWhen(s.replace(len[0], ''), docNow)) {
      const n = /^an?$|^one$/i.test(len[1]) ? 1 : len[1] === 'two' ? 2 : len[1] === 'three' ? 3 : +len[1];
      lastEvent.parsed = { ...lastEvent.parsed, end: lastEvent.parsed.start + n * (/^h/i.test(len[2]) ? 3_600_000 : 60_000) };
      continue;
    }
    // a chore that belongs to the thing just mentioned ("please bring the vaccine record", "bring snacks pls", "also book
    // the projector beforehand", "I'll make mashed potatoes"): a to-do due that day
    const chore = /^(?:(?:also|and|so|pls|please|just|oh|and also)\s+)*(?:i'?ll\s+|you'?ll need to\s+|you need to\s+|remember to\s+|don'?t forget to\s+|make sure to\s+|be sure to\s+)?(bring|book|make|pick up|send|print|pack|fill out|fill in|sign|order|buy|prepare|prep)\b\s+(.{3,80}?)(?:\s+(?:pls|please|beforehand|before(?:\s+then)?|ahead of time|in advance|that day|with you))*[.!]*$/i.exec(s.trim());
    if (chore && lastEvent && !hasWhen(s, docNow)) {
      const title = `${chore[1][0].toUpperCase()}${chore[1].slice(1).toLowerCase()} ${chore[2].replace(/\s+(?:pls|please)$/i, '')}`.trim();
      const d0 = startOfDay(lastEvent.parsed.start).getTime();
      proposals.push({ kind: 'task', parsed: { title, start: d0, end: d0, allDay: false, hasDate: true, hasDay: true, hasTime: false, timeFromWords: false, hasEnd: false }, from: u.from, to: u.to, confidence: 0.5, why: `for ${lastEvent.parsed.title}` });
      continue;
    }
    if (!hasWhen(s, docNow)) {
      // "7:30 it is", "can we do 7:30" with no day: a change to the last thing proposed
      const t = /^(?:(?:ok(?:ay)?|sure|great|perfect|yes|yep|ya|let'?s (?:do|say|make it)|can we (?:do|make it)|how about|actually|make it|at|around)\s*[,!]?\s*)*(\d{1,2}(?::\d\d)?\s*(?:am|pm)?)\s*(?:it is|works|then|instead|\?|!|$)/i.exec(s.trim());
      if (t && lastEvent) {
        const p = parseQuick(`${lastEvent.parsed.title} ${new Date(lastEvent.parsed.start).toDateString()} at ${t[1]}`, calendars, docNow);
        if (p.hasTime) {
          const len = lastEvent.parsed.allDay ? p.end - p.start : lastEvent.parsed.end - lastEvent.parsed.start;
          lastEvent.parsed = { ...lastEvent.parsed, allDay: false, hasTime: true, start: p.start, end: p.start + len };
          lastEvent.to = u.to;
          lastEvent.why = `time from a later message: ${t[1]}`;
        }
      }
      continue;
    }
    if (CANCELLED.test(s)) {
      const p = parseQuick(s, calendars, docNow);
      cancelledDays.add(startOfDay(p.start).getTime());
      skipped.push({ text: s, why: 'cancelled' });
      continue;
    }
    // a document's own title line ("CTAP Seminar Series — Winter 2027", "Lab meeting notes — Mon Nov 23"): what it is, not an event in it
    if (u.from < 200 && !/\d{1,2}(?::\d\d)?\s*(?:am|pm)\b|\d{1,2}:\d\d/i.test(s) && /\b(?:newsletter|digest|notes|minutes|schedule|calendar|series|agenda|update|bulletin|timetable|syllabus|key dates|important dates|upcoming dates)\b/i.test(s) && s.length < 90 && text.slice(0, u.from).split('\n').filter((l) => l.trim()).length <= 1) { skipped.push({ text: s, why: 'the document’s title' }); continue; }
    if (rota && /^\s*\S+\s+(?:off|rest|—)\s*$/i.test(s)) { skipped.push({ text: s, why: 'a day off' }); continue; }
    if (POLICY.test(s)) { skipped.push({ text: s, why: 'a policy, not a date' }); continue; }
    if (PAST_REF.test(s)) { skipped.push({ text: s, why: 'already happened' }); continue; }
    // a sentence with two things ("dentist tue 9am and haircut thu 4"): each on its own
    if (rota && /\b(?:wk|week)\s+(?:of|starting|beginning|commencing)\b/i.test(s) && s.length < 60) continue; // (the schedule's own title)
    const parts = rota && isRota(s) ? [s.replace(/^(\s*\S+\s+)(?:[DNE]|day|night|eve)\s+/i, '$1')] : splitTwo(s, docNow);
    for (const whole of parts) {
      // "Workshop (1.5 h): Thursday 3pm" — how long it runs, in brackets: not a time ("in 1.5 h": today at 11:30)
      const long = /\(\s*(\d+(?:\.\d+)?)\s*(h|hrs?|hours?|mins?|minutes?)\s*\)/i.exec(whole);
      // …and "3 p.m. EST (noon PST)" — the same hour on another clock, an aside: not the time, not the title
      const part = (long ? whole.replace(long[0], ' ') : whole).replace(/\(\s*(?:noon|midnight|\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?)\s+[A-Z]{2,4}(?:\s*[/,]\s*(?:noon|midnight|\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?)\s+[A-Z]{2,4})*\s*\)/g, ' ');
      const p = parseQuick(part.slice(0, 300), calendars, docNow);
      if (!p.hasDate) continue;
      if (long && p.hasTime && !p.hasEnd) { p.end = p.start + +long[1] * (/^h/i.test(long[2]) ? 3_600_000 : 60_000); p.hasEnd = true; }
      // a time with no day of its own, after something with a day ("climbing tomorrow? 6pm at Basecamp", "ok 3",
      // "fine gerstein 3pm"): the time of that thing, not a new one today
      if (lastEvent && p.hasTime && !p.hasDay && !p.recurrence && lastEvent.parsed.hasDay) {
        const day = new Date(lastEvent.parsed.start);
        const at = new Date(p.start);
        const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), at.getHours(), at.getMinutes()).getTime();
        // …unless it names a thing of its own, in the same breath ("Defence Dec 18 at 2pm. Reception 4pm"): a second
        // event that day — the first one's time stays as it was said
        const FILLER = /^(?:okay|fine|sure|yeah|sounds|good|great|works|perfect|then|lets|let's|meet|maybe|about|around|there|still|also|with|that|this|will|would|could|should|make|made|same|time|from|until)$/i;
        const lead = /^\s*([A-Za-z][A-Za-z'’-]{3,})/.exec(part)?.[1]; // (it starts with the thing: "Reception 4pm" — not "6pm at Basecamp")
        const own = !!lead && !FILLER.test(lead) && p.title.trim().length >= 4;
        const sameLine = !/\n/.test(text.slice(lastEvent.to, u.from));
        // …or stands under a day that has a line to itself ("Tomorrow" / "Dentist 9:30" / "Lunch 12:30"): each line
        // is a thing of that day (they were all read as new times for one event called "Tomorrow")
        const head = dayHeads.has(lastEvent) ? lastEvent : under.get(lastEvent);
        // (under such a day a line may lead with its hour: "9:00 Welcome")
        const named = own || (!!head && p.title.trim().length >= 3 && !FILLER.test(p.title.trim().split(/\s+/)[0]));
        if (named && head && !thread) {
          const parsed: Parsed = { ...p, hasDay: true, hasDate: true, start, end: start + (p.hasEnd ? p.end - p.start : 3_600_000), title: tidyTitle(p.title, { ...u, heading: undefined }), location: u.where ?? p.location }; // (its own words name it: "Welcome", not the day above)
          const prop: Proposal = { kind: 'event', parsed, from: u.from, to: u.to, confidence: 0.8, why: 'the day from the line above' };
          proposals.push(prop);
          under.set(prop, head);
          usedHeads.add(head);
          lastEvent = prop;
          continue;
        }
        if (own && sameLine && !thread && start !== lastEvent.parsed.start) {
          const parsed: Parsed = { ...p, hasDay: true, hasDate: true, start, end: start + (p.hasEnd ? p.end - p.start : 3_600_000), title: tidyTitle(p.title, u, subject, !!appt), location: u.where ?? p.location };
          proposals.push({ kind: 'event', parsed, from: u.from, to: u.to, confidence: 0.8, why: 'the day from the sentence before' });
          continue;
        }
        const len = p.hasEnd ? p.end - p.start : lastEvent.parsed.allDay ? 3_600_000 : lastEvent.parsed.end - lastEvent.parsed.start;
        lastEvent.parsed = { ...lastEvent.parsed, allDay: false, hasTime: true, start, end: start + len, location: u.where ?? p.location ?? lastEvent.parsed.location };
        lastEvent.to = u.to;
        lastEvent.why = 'time from a later line';
        continue;
      }
      // in a thread, "ok sunday then! meet at Union 8am", "actually thursday at 4": the plan changed, not a second one
      if (lastEvent && thread && /\b(?:then|instead|actually|ok(?:ay)?|let'?s do|works better|moved? to|change(?:d)? to|switch(?:ed)? to)\b/i.test(part) && p.hasDay) {
        lastEvent.parsed = { ...lastEvent.parsed, allDay: p.allDay, hasTime: p.hasTime, start: p.start, end: p.allDay ? p.end : p.start + (p.hasEnd ? p.end - p.start : 3_600_000), location: p.location ?? lastEvent.parsed.location };
        lastEvent.to = u.to;
        lastEvent.why = 'changed later in the thread';
        continue;
      }
      if (p.start < startOfDay(docNow).getTime() - DAY && !p.recurrence) { skipped.push({ text: part, why: 'already past' }); continue; }
      // A day with no year that has just gone by ("the Nov 3 session", read on Nov 23) is read as next year's: far
      // more likely something that happened. Offered, not ticked.
      const passed = p.hasDay && !p.recurrence && !/\b(?:19|20)\d\d\b/.test(part) && p.start - docNow.getTime() > 300 * DAY;
      const deadlineWords = /\b(?:due|deadline|by|before|no later than|rsvp|register|registration|submit|submission|closes?|cut-?off|apply|send)\b/i.test(part);
      let kind: ExtractKind = guessKind(part, p) === 'task' ? 'task' : p.deadline ? 'deadline' : 'event';
      // ("by" only where it stands before the day or the hour — "by Friday", "by 5pm": a "talk by Walt, Friday 3pm" is an event)
      if (kind === 'event' && deadlineWords && !p.hasEnd && (/\b(?:due|deadline|rsvp|registration|submission|closes?|cut-?off)\b/i.test(part) || BY_WHEN.test(part))) kind = 'deadline';
      // a deadline with a day and no hour is due at the end of that working day
      if (kind === 'deadline' && !p.hasTime) {
        const d = startOfDay(p.start); d.setHours(17);
        p.start = p.end = d.getTime(); p.allDay = false;
      }
      let title = tidyTitle(p.title, u, subject, !!appt);
      if (rota && isRota(u.s)) {
        const code = /^\s*\S+\s+([DNE]|day|night|eve)\b/i.exec(u.s)?.[1].toLowerCase()[0];
        title = code === 'n' ? 'Night shift' : code === 'd' ? 'Day shift' : code === 'e' ? 'Evening shift' : 'Shift';
      }
      const parsed: Parsed = { ...p, title, location: u.where ?? p.location };
      const confidence = (p.hasTime || p.allDay ? 0.6 : 0.4) + (p.hasDay ? 0.3 : 0) + (u.what || u.where ? 0.1 : 0);
      const prop: Proposal = { kind, parsed, from: u.from, to: u.to, confidence: Math.min(1, passed ? 0.3 : confidence), ...(passed ? { why: 'that date has just passed — next year’s?' } : {}) };
      proposals.push(prop);
      if (kind === 'event') lastEvent = prop;
      if (kind === 'event' && p.allDay && parts.length === 1 && onlyWhen(u.s)) dayHeads.add(prop);
    }
  }
  // (a day that only headed the lines under it is not an event of its own)
  if (usedHeads.size) proposals = proposals.filter((q) => !usedHeads.has(q));

  // a schedule's own time ("All seminars are Tuesdays 11:00–12:00", "every session runs 7–9 pm"): its all-day rows get it
  const common = /\b(?:all|every|each)\s+(?:seminars?|sessions?|talks?|classes|lectures?|meetings?|events?|games?|practices?|shifts?|rehearsals?)\b[^.\n]{0,80}?\b(\d{1,2}(?::\d\d)?\s*(?:am|pm)?)\s*(?:-|–|to|until)\s*(\d{1,2}(?::\d\d)?\s*(?:am|pm)?)/i.exec(text)
    ?? /\b(?:all|every|each)\s+(?:seminars?|sessions?|talks?|classes|lectures?|meetings?|events?|games?|practices?|shifts?|rehearsals?)\b[^.\n]{0,80}?\bat\s+(\d{1,2}(?::\d\d)?\s*(?:am|pm)?)/i.exec(text);
  if (common) {
    const p = parseQuick(`x today ${common[1]}${common[2] ? ` - ${common[2]}` : ''}`, calendars, docNow);
    if (p.hasTime) {
      const startMin = new Date(p.start).getHours() * 60 + new Date(p.start).getMinutes(), len = p.end - p.start;
      for (const q of proposals) if (q.kind === 'event' && q.parsed.allDay && startOfDay(q.parsed.end - 1).getTime() === startOfDay(q.parsed.start).getTime()) {
        const d = new Date(q.parsed.start);
        const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, startMin).getTime();
        q.parsed = { ...q.parsed, allDay: false, hasTime: true, start, end: start + len };
      }
    }
  }

  // 5. cancelled days out; the same thing twice kept once (the one with more said about it)
  proposals = proposals.filter((p) => !cancelledDays.has(startOfDay(p.parsed.start).getTime()) || !!p.flight || !!p.travel);
  const kept: Proposal[] = [];
  for (const p of proposals) {
    const dup = kept.find((k) => k.kind === p.kind && Math.abs(k.parsed.start - p.parsed.start) < 60_000 && (k.parsed.title === p.parsed.title || k.kind === 'event'));
    if (!dup) kept.push(p);
    else if ((p.parsed.location && !dup.parsed.location) || p.confidence > dup.confidence) Object.assign(dup, p);
  }
  attachLinks(kept, text);
  // a booking: its flights are what it's for. Anything else dated in it (a fee, a fare rule, "Departure • Tue 01 Dec")
  // is offered unticked, and what falls on a flight's own day is the flight said again
  if (flights.length || rides.length || stays.length) {
    const trip = (p: Proposal) => !!p.flight || !!p.travel;
    // (a ride between stops this app doesn't know is a guess: it doesn't push the day's other things out)
    const days = new Set([...flights, ...rides.filter((r) => r.known), ...stays].map((f) => startOfDay(f.start).getTime()));
    return { proposals: kept.filter((p) => trip(p) || !days.has(startOfDay(p.parsed.start).getTime())).map((p) => (trip(p) ? p : { ...p, confidence: Math.min(p.confidence, 0.5) })).sort((a, b) => a.parsed.start - b.parsed.start), skipped };
  }
  return { proposals: kept.sort((a, b) => a.parsed.start - b.parsed.start), skipped };
}

// ---------------------------------------------------------------- links and dial-in details
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/gi;
const MEETING_HOST = /(?:^|\.)(?:zoom\.us|zoomgov\.com|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|webex\.com|whereby\.com|gotomeet(?:ing)?\.com|meet\.jit\.si|bluejeans\.com|chime\.aws|discord\.gg|skype\.com|ringcentral\.com)$/i;
const DETAIL = /^\s*(?:meeting\s*id|webinar\s*id|conference\s*id|passcode|password|pin|access\s*code|dial[- ]?in|dial by your location|phone|one tap mobile|join by phone|call[- ]in|toll[- ]free|\+?\d[\d\s().-]{8,}\d)\b.*$/i;
const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };
/** Every link in the text with where it sits; meeting links first. */
export function meetingLinks(text: string) {
  return [...text.matchAll(URL_RE)].map((m) => ({ url: m[0], at: m.index!, meeting: MEETING_HOST.test(hostOf(m[0])) }));
}
/** Each event gets the meeting link that belongs to it (in its sentence or just after it, or the document's only one)
 *  and the lines that go with joining (meeting ID, passcode, dial-in). A deadline or to-do gets the link in its own
 *  sentence (the form, the registration page). */
export function attachLinks(props: Proposal[], text: string) {
  const links = meetingLinks(text);
  if (!links.length) return;
  const meetings = links.filter((l) => l.meeting);
  const distinct = [...new Set(meetings.map((l) => l.url.split('?')[0]))];
  const details = text.split('\n').filter((l) => DETAIL.test(l)).map((l) => l.trim()).filter((l, i, a) => a.indexOf(l) === i).slice(0, 8);
  const order = [...props].sort((a, b) => a.from - b.from);
  for (const p of order) {
    const next = order.find((q) => q.from > p.from && q !== p)?.from ?? text.length;
    const own = links.find((l) => l.at >= p.from && l.at < p.to);
    let url = own?.url;
    if (p.kind === 'event') {
      const near = meetings.find((l) => l.at >= p.from && l.at < next);
      url = (own?.meeting ? own.url : undefined) ?? near?.url ?? (distinct.length === 1 ? meetings[0].url : undefined) ?? url;
      if (url && MEETING_HOST.test(hostOf(url))) {
        const service = /zoom/i.test(url) ? 'Zoom' : /teams/i.test(url) ? 'Microsoft Teams' : /meet\.google/i.test(url) ? 'Google Meet' : /webex/i.test(url) ? 'Webex' : 'Video call';
        const extra = details.length && distinct.length <= 1 ? details : [];
        p.notes = [`${service}: ${url}`, ...extra].join('\n');
        if (!p.parsed.location) p.parsed = { ...p.parsed, location: service };
      }
    }
    if (url) p.url = url;
  }
}

/** "dentist tue 9am and haircut thu 4", "call Bob at 2, then gym at 5": two things, each with its own when. */
export function splitTwo(s: string, now: Date): string[] {
  const m = /^(.+?)(?:,?\s+(?:and then|then|and also|and|plus|also)\s+|;\s*)(.+)$/i.exec(s);
  if (!m) return [s];
  const [a, b] = [m[1], m[2]];
  // ("between 9:00 a.m. and 12:00 p.m." is one stretch of time, not two things)
  if (/\bbetween\s+(?:noon|midnight|\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?)$/i.test(a)) return [s];
  const whenA = chrono.parse(a, now).length > 0 || /\b\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i.test(a);
  const whenB = chrono.parse(b, now).length > 0 || /\b\d{1,2}(?::\d\d)?\s*(?:am|pm)?\b/i.test(b);
  // both halves need a thing and a when ("lunch with Sam and Ana at noon" is one thing)
  const thing = (x: string) => x.replace(/\b(?:at|on|by|from|to|\d{1,2}(?::\d\d)?\s*(?:am|pm)?|mon|tue|wed|thu|fri|sat|sun|today|tomorrow|tonight)[a-z]*\b/gi, '').trim().split(/\s+/).filter(Boolean).length >= 1;
  return whenA && whenB && thing(a) && thing(b) ? [a, ...splitTwo(b, now)] : [s];
}

/** Days from now (start-of-day), for labels. */
export const dayOffset = (t: number, now: Date) => Math.round((startOfDay(t).getTime() - startOfDay(now).getTime()) / DAY);
void addDays;
