// Drop on everyday writing, second set: the cases found by the fourth inspection (2026-12-19). Each sentence rule has a
// twin here — a sentence it must keep whole, and one as like it as possible that must still be two.
import { describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { extract } from './extract';
import { DEFAULT_CALENDARS } from '../data/mock';

const NOW = new Date(2026, 11, 14, 10, 0); // Mon Dec 14 2026, 10:00
const read = (s: string) => extract(s, DEFAULT_CALENDARS, NOW).proposals;
const show = (s: string) => read(s).map((p) => `${p.kind} | ${p.parsed.title} | ${format(p.parsed.start, p.parsed.allDay ? 'MMM d' : 'MMM d HH:mm')}`);
const whens = (s: string) => read(s).map((p) => format(p.parsed.start, p.parsed.allDay ? 'MMM d' : 'MMM d HH:mm')).sort();

describe('"p.m." before a day, a month or a zone is not the end of the sentence', () => {
  it.each([
    ['The seminar is at 3 p.m. Thursday in MP 2318.', ['Dec 17 15:00']],
    ['Flight leaves at 6:40 p.m. Friday from Pearson.', ['Dec 18 18:40']],
    ['Lunch is at 12 p.m. Friday in the lounge.', ['Dec 18 12:00']],
    ['The party is at 7 p.m. Saturday, December 19.', ['Dec 19 19:00']],
    ['The defence is at 3 p.m. Dec. 17 in room 1210.', ['Dec 17 15:00']],
    ['The talk is at 3 p.m. on Thursday.', ['Dec 17 15:00']],
    ['The colloquium will be held at 3:10 p.m. Thursday in MP 102. Coffee at 2:45 p.m.', ['Dec 17 14:45', 'Dec 17 15:10']],
  ])('%s', (text, want) => expect(whens(text)).toEqual(want));
  // (a named zone is that zone's hour, whatever clock the test runs on: 9 a.m. EST is 14:00 UTC)
  it('The call is at 9 a.m. EST on Friday.', () => {
    expect(read('The call is at 9 a.m. EST on Friday.').map((p) => [p.parsed.title, new Date(p.parsed.start).toISOString()])).toEqual([['Call', '2026-12-18T14:00:00.000Z']]);
  });
  it('…and its twin: after "p.m." a new sentence is still a new sentence', () => {
    const two = read('We meet Friday at 2 P.M. Bring your laptop.');
    expect(two.filter((p) => p.kind === 'event').map((p) => [format(p.parsed.start, 'MMM d HH:mm'), /laptop/i.test(p.parsed.title)])).toEqual([['Dec 18 14:00', false]]);
    expect(whens('The talk is Thursday at 3 p.m. The reception is Friday at 5 p.m.')).toEqual(['Dec 17 15:00', 'Dec 18 17:00']);
  });
});

describe('a single capital before a full stop is an initial only in a name', () => {
  it('two sentences stay two: "…section A. Section B writes on Monday at 9am."', () => {
    expect(whens('The exam is Friday at 2pm in MP 102, section A. Section B writes on Monday at 9am.')).toEqual(['Dec 18 14:00', 'Dec 21 09:00']);
  });
  it('"5 ms." is a unit, not "Ms."', () => {
    expect(show('The delay is 5 ms. The talk is Thursday at 3pm.')).toEqual(['event | Talk | Dec 17 15:00']);
  });
  it('"…at 123 Bloor St. W. Please bring your health card." ends at the address', () => {
    const [p] = read('Your appointment is Friday at 2pm at 123 Bloor St. W. Please bring your health card.').filter((q) => q.kind === 'event');
    expect(format(p.parsed.start, 'MMM d HH:mm')).toBe('Dec 18 14:00');
    expect(`${p.parsed.title} ${p.parsed.location ?? ''}`).not.toMatch(/health card/i);
  });
  it('"…in Room B. Please arrive early." likewise', () => {
    const [p] = read('The review is Friday at 2pm in Room B. Please arrive early and bring the forms.').filter((q) => q.kind === 'event');
    expect(`${p.parsed.title} ${p.parsed.location ?? ''}`).not.toMatch(/arrive/i);
  });
  it('…and its twin: a name’s initial keeps the sentence whole', () => {
    expect(whens('The lecture by Mary J. Blige is on Thursday at 3pm.')).toEqual(['Dec 17 15:00']);
    expect(whens('Prof. Jane A. Doe will speak on Friday at 2pm in MP 102.')).toEqual(['Dec 18 14:00']);
    expect(whens('J. R. Smith visits on Friday at 2pm.')).toEqual(['Dec 18 14:00']);
  });
});

describe('"by" a person is not a deadline', () => {
  it.each([
    'Seminar by Mark on Dec 18 at 2pm',
    'Talk by Maria Friday 3pm',
    'Colloquium by Jane Doe, Thursday at 3:10 pm in MP 2318',
    'Lecture by Martin on Friday at 2pm',
    'Concert by Julian on Saturday at 8pm',
    'Talk by Monica Lee on Thursday at 3pm',
    'Talk by Sunil on Thursday at 3pm',
    'Talk by Decker on Thursday at 3pm',
    'Talk by Augustin on Thursday at 3pm',
    'Dinner hosted by May on Saturday at 7pm',
    'Presentation by 3 students Friday 3pm',
  ])('%s', (text) => expect(read(text).map((p) => p.kind)).toEqual(['event']));
  it.each([
    'Send the abstract by Friday',
    'Submit the form by Dec 18',
    'Reports are needed by 5pm on Friday',
    'Please reply by the 18th',
    'Hand it in by March 3',
    'Fees must be paid by 12/18',
    'Send the slides by tomorrow',
  ])('…and its twin, a real deadline: %s', (text) => expect(read(text).map((p) => p.kind)).toEqual(['deadline']));
});

describe('short lines that end in a time are plans, not chat stamps', () => {
  it('two appointments on two lines', () => {
    expect(show('Dentist 3:30 pm\nHaircut 5:00 pm').map((x) => x.split(' | ')[1]).sort()).toEqual(['Dentist', 'Haircut']);
  });
  it.each([
    ['Group Meeting 2:30 PM\nMP 1318', 'Dec 14 14:30'],
    ['Pickup 4:15 PM\nUnion Station', 'Dec 14 16:15'],
    ['Dentist 3:30 pm\nBring the forms', 'Dec 14 15:30'],
  ])('%j', (text, when) => expect(read(text).filter((p) => p.kind === 'event').map((p) => format(p.parsed.start, 'MMM d HH:mm'))).toEqual([when]));
  it('a day, then three lines of it', () => {
    expect(show('Tomorrow\nDentist 9:30\nLunch 12:30\nSeminar 15:00').map((x) => x.split(' | ').slice(1).join(' ')).sort()).toEqual(['Dentist Dec 15 09:30', 'Lunch Dec 15 12:30', 'Seminar Dec 15 15:00']);
  });
  it('a programme: the day on its own line, each line leading with its hour', () => {
    expect(show('Friday, Dec 18\n9:00 Welcome\n10:30 Coffee\nSeminar 15:00').map((x) => x.split(' | ').slice(1).join(' '))).toEqual(['Welcome Dec 18 09:00', 'Coffee Dec 18 10:30', 'Seminar Dec 18 15:00']);
  });
  it('…and its twin: a time on the next line is still the time of the thing above', () => {
    expect(show('climbing tomorrow?\n6pm at Basecamp').map((x) => x.split(' | ')[2])).toEqual(['Dec 15 18:00']);
  });
  it('"When:" padded with two spaces is still the date', () => {
    expect(whens('When:  12/18/2026 14:00\nWhere: MP 2318\nWhat: Thesis defence')).toEqual(['Dec 18 14:00']);
    expect(whens('Your appointment:  1/8/2027 09:30')).toEqual(['Jan 8 09:30']);
  });
  it('…and their twins: a chat log’s stamps and a receipt’s are still dropped', () => {
    expect(whens('Maya Chen 2:14 PM\nare we still on for dinner friday at 7?\nSam Lee 2:16 PM\nyes see you then')).toEqual(['Dec 18 19:00']);
    expect(whens('Maya Chen 2:15 PM\nare we still on for dinner friday at 7?\nSam Lee 2:20 PM\nyes\nMaya Chen 2:25 PM\ngreat')).toEqual(['Dec 18 19:00']);
    expect(read('LOBLAWS #1023  — 12/13/2026 14:31\nBANANAS        1.29\nTOTAL          6.93')).toEqual([]);
    expect(read('Date: 12/13/2026 14:31:07\nTOTAL 6.93')).toEqual([]);
  });
});

describe('three dots', () => {
  it('"Defence is Dec 18 at 2pm...then reception at 4pm." keeps both halves', () => {
    expect(whens('Defence is Dec 18 at 2pm...then reception at 4pm.')).toEqual(['Dec 18 14:00', 'Dec 18 16:00']);
  });
  it('no dot left in a title, and a question after them is still read', () => {
    expect(show('Running late...see you at 6:30 tomorrow')[0]).not.toMatch(/\| [.…]/);
    expect(whens('dinner friday at 7...does that work?')).toEqual(['Dec 18 19:00']);
  });
});

describe('labels, brackets and asides', () => {
  it('"Committee Meeting: Thursday 3pm" is titled by its label', () => {
    expect(show('Committee Meeting: Thursday 3pm')).toEqual(['event | Committee Meeting | Dec 17 15:00']);
  });
  it('…and its twin: a chat’s "Priya: dinner thursday at 7?" drops the name', () => {
    expect(show('Priya: dinner thursday at 7?')).toEqual(['event | Dinner | Dec 17 19:00']);
  });
  it('"Workshop (1.5 h): Thursday 3pm": the length in brackets is not a time', () => {
    const [p] = read('Workshop (1.5 h): Thursday 3pm');
    expect([p.parsed.title, format(p.parsed.start, 'MMM d HH:mm')]).toEqual(['Workshop', 'Dec 17 15:00']);
  });
  it('"Office hours Friday between noon and 2pm in room 5" is noon to 2', () => {
    const [p] = read('Office hours Friday between noon and 2pm in room 5');
    expect([p.parsed.title, format(p.parsed.start, 'MMM d HH:mm'), format(p.parsed.end, 'HH:mm')]).toEqual(['Office hours', 'Dec 18 12:00', '14:00']);
  });
  it('"Deadline: Friday 5pm for abstracts" is a deadline', () => {
    expect(read('Deadline: Friday 5pm for abstracts').map((p) => [p.kind, format(p.parsed.start, 'MMM d HH:mm')])).toEqual([['deadline', 'Dec 18 17:00']]);
  });
  it('"…seminar now in room 1210 on Thursday at 3pm": "now" is not a time', () => {
    expect(whens('Room change: seminar now in room 1210 on Thursday at 3pm')).toEqual(['Dec 17 15:00']);
  });
  it('"Seminar: Thursday, 3 p.m. EST (noon PST)": the other zone’s hour is an aside', () => {
    expect(read('Seminar: Thursday, 3 p.m. EST (noon PST)').map((p) => [p.parsed.title, new Date(p.parsed.start).toISOString()])).toEqual([['Seminar', '2026-12-17T20:00:00.000Z']]);
  });
});
