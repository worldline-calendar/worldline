// Guards in the store: events never move into a read-only calendar (a subscription's refresh would wipe them), there's
// always a calendar new events can go into, and saved data (or a backup) can't break loading.
import { beforeAll, describe, expect, it } from 'vitest';

const noop = () => {};
let writes = 0;
const storage = { getItem: () => null, setItem: (k: string) => void (k === 'calendar-v1' && writes++), removeItem: noop }; // (a save writes its changed collections, then the head: one head write per save)
Object.assign(globalThis, {
  localStorage: storage,
  window: { innerWidth: 1200, localStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false }) },
  document: { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible' },
});
let S: typeof import('./store');
const st = () => S.useStore.getState();
const sub = { id: 'sub-1', name: 'Seminars', color: '#888', visible: true, account: 'Subscribed', url: 'https://example.org/feed.ics' };
const t = (h: number) => new Date(2026, 9, 20, h).getTime();

beforeAll(async () => {
  S = await import('./store');
});
const fresh = () => {
  st().startFresh();
  S.useStore.setState((s) => ({ calendars: [...s.calendars, sub] }));
  return st().createEvent({ calendarId: 'personal', title: 'Mine', start: t(10), end: t(11), allDay: false });
};

describe('read-only calendars', () => {
  it('a calendar’s events can’t be “moved” into a subscription when it’s deleted', () => {
    fresh();
    S.useStore.setState((s) => ({ calendars: [...s.calendars, { id: 'work', name: 'Work', color: '#f00', visible: true, account: 'Local' }] }));
    st().deleteCalendar('personal', 'sub-1');
    expect(st().calendars.some((c) => c.id === 'personal')).toBe(true);
    expect(st().events.find((e) => e.title === 'Mine')?.calendarId).toBe('personal');
  });
  it('an event can’t be moved into a subscription', () => {
    const id = fresh();
    st().updateEvent(id, { calendarId: 'sub-1' });
    expect(st().events.find((e) => e.id === id)?.calendarId).toBe('personal');
  });
  it('a new event aimed at a subscription goes to a calendar you can write to', () => {
    fresh();
    const id = st().createEvent({ calendarId: 'sub-1', title: 'Quick add #seminars', start: t(12), end: t(13), allDay: false });
    expect(st().events.find((e) => e.id === id)?.calendarId).toBe('personal');
  });
});

describe('always a calendar for new events', () => {
  it('the last writable calendar can’t be deleted while only a subscription would be left', () => {
    fresh();
    st().deleteCalendar('personal', null);
    expect(st().calendars.map((c) => c.id)).toContain('personal');
  });
  it('removing the last Mac calendar brings back a calendar of your own', () => {
    st().startFresh();
    S.useStore.setState({ calendars: [{ id: 'mac:X', name: 'Home', color: '#0a0', visible: true, account: 'iCloud', mac: { id: 'X', host: 'h', writable: true } }] });
    st().removeMacCalendar('mac:X');
    expect(st().calendars.map((c) => c.id)).toEqual(['personal']);
  });
  it('choosing a calendar for a new event never throws, even with none', () => {
    expect(S.newEventCalendarId({ calendars: [], defaultCalendarId: 'x' })).toBe('personal');
    expect(S.newEventCalendarId({ calendars: [sub], defaultCalendarId: 'sub-1' })).toBe('personal');
  });
});

describe('loading saved data (or a backup)', () => {
  const current = { view: 'week' as const, hourH: 48, page: 'calendar' as const };
  it('keeps only valid fields and records; damaged ones don’t load', () => {
    const c = S.cleanSaved({
      events: [null, 7, { id: 'ok', calendarId: 'personal', start: 1, end: 2 }, { id: 'bad', calendarId: 'personal', start: 'x' }],
      calendars: [],
      view: 'decade',
      hourH: 1e9,
      undo: 'not a function', // not a saved field: ignored
      settings: 5,
    }, current);
    expect(c.events?.map((e) => e.id)).toEqual(['ok']);
    expect(c.calendars?.map((x) => x.id)).toEqual(['personal']); // none left → one of your own
    expect(c.view).toBe('week');
    expect(c.hourH).toBe(48);
    expect('undo' in c).toBe(false);
  });
  it('a valid file loads as it is', () => {
    const c = S.cleanSaved({ events: [{ id: 'a', calendarId: 'personal', start: 1, end: 2, title: 'A' }], view: 'month', myName: 'Sam' }, current);
    expect(c).toMatchObject({ view: 'month', myName: 'Sam', events: [{ id: 'a', title: 'A' }] });
  });
});

describe('saving', () => {
  it('changes that touch nothing saved (a toast, a selection) aren’t saved; a burst of edits is saved once', async () => {
    const persist = await import('./persist');
    fresh();
    await persist.flush();
    writes = 0;
    for (let i = 0; i < 50; i++) st().showToast(`toast ${i}`);
    st().select(null);
    await persist.flush();
    expect(writes).toBe(0);
    const id = st().createEvent({ calendarId: 'personal', title: 'A', start: t(9), end: t(10), allDay: false });
    for (let i = 0; i < 30; i++) st().updateEvent(id, { title: `A${i}` }, true);
    await new Promise((r) => setTimeout(r, 400));
    await persist.flush(); // (whatever's still pending: a slow machine may not have written yet — it's still one save)
    expect(writes).toBe(1);
  });
});

describe('undo', () => {
  it('a new-event draft is one undo step even with a full undo history; ⌘Z with it open takes it away', () => {
    fresh();
    for (let i = 0; i < 60; i++) st().createEvent({ calendarId: 'personal', title: `E${i}`, start: t(1), end: t(2), allDay: false });
    const n = st().events.length;
    st().startDraft({ calendarId: 'personal', title: '', start: t(14), end: t(15), allDay: false });
    st().confirmDraft();
    expect(st().events.length).toBe(n + 1);
    st().undo();
    expect(st().events.length).toBe(n); // one ⌘Z: gone
    st().startDraft({ calendarId: 'personal', title: '', start: t(16), end: t(17), allDay: false });
    st().undo(); // with the draft open
    expect(st().pendingId).toBeNull();
    expect(st().events.length).toBe(n);
  });
  it('showing / hiding a calendar or a Mac calendar coming and going isn’t reverted by undoing an older edit', () => {
    const id = fresh();
    st().updateEvent(id, { title: 'Edited' });
    st().toggleCalendar('sub-1');
    st().addMacCalendar({ id: 'mac:X', name: 'Home', color: '#0a0', visible: true, account: 'iCloud', mac: { id: 'X', host: 'h', writable: true } });
    st().undo();
    expect(st().events.find((e) => e.id === id)?.title).toBe('Mine');
    expect(st().calendars.find((c) => c.id === 'sub-1')?.visible).toBe(false);
    expect(st().calendars.some((c) => c.id === 'mac:X')).toBe(true);
  });
});

describe('what goes with a deleted thing', () => {
  it('a deleted calendar: scheduling links stop pointing at it', () => {
    fresh();
    S.useStore.setState((s) => ({ calendars: [...s.calendars, { id: 'work', name: 'Work', color: '#f00', visible: true, account: 'Local' }] }));
    const lid = st().createLink('book');
    S.useStore.setState((s) => ({ links: s.links.map((l) => (l.id === lid ? { ...l, calendarId: 'work', blockingCalendars: ['work', 'personal'] } : l)) }));
    st().deleteCalendar('work', null);
    const l = st().links.find((x) => x.id === lid)!;
    expect(l.calendarId).toBe('personal');
    expect(l.blockingCalendars).toEqual(['personal']);
  });
  it('a deadline dropped from quick add takes its checklist steps with it', () => {
    fresh();
    const d = st().createEvent({ calendarId: 'personal', title: 'Grant report', kind: 'deadline', start: t(17), end: t(17), allDay: false });
    S.useStore.setState((s) => ({ tasks: [...s.tasks, { id: 'step', title: 'Budget', parentId: d, done: false } as never] }));
    st().applyChanges([], [d]);
    expect(st().tasks.some((x) => x.id === 'step')).toBe(false);
  });
  it('a deleted habit’s notes go too; typing an amount is one undo step', () => {
    fresh();
    const h = st().addHabit({ title: 'Read', kind: 'amount', goal: 20, unit: 'pages', period: 'day', color: '#00f' } as never);
    S.useStore.setState((s) => ({ habitNotes: { ...s.habitNotes, [h]: { 1: 'note' } } }));
    const before = st().past.length;
    st().setHabitAmount(h, 100, 1);
    st().setHabitAmount(h, 100, 12);
    expect(st().past.length).toBe(before + 1);
    st().deleteHabit(h);
    expect(st().habitNotes[h]).toBeUndefined();
  });
});

describe('replacing everything', () => {
  it('loading the demo data tells sync first, as starting over does (it must never go out as everyone’s edits)', async () => {
    const { onDataReplaced } = await import('./persist');
    let told = 0;
    const off = onDataReplaced(() => void told++);
    st().resetDemo();
    expect(told).toBe(1);
    st().startFresh();
    expect(told).toBe(2);
    off();
  });
});

describe('a repeat set from the event card', () => {
  it('the series gets a time zone, as one made repeating from the start does', () => {
    const id = fresh();
    st().updateEvent(id, { recurrence: { freq: 'weekly', interval: 1 } });
    expect(st().events.find((e) => e.id === id)!.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('the event card and undo (code review, v0.20.11)', () => {
  it('the Deadline switch works: a deadline belongs to no calendar', () => {
    const id = fresh();
    st().updateEvent(id, { kind: 'deadline', calendarId: '', allDay: false, start: t(17), end: t(17), leadDays: 7 });
    expect(st().events.find((e) => e.id === id)).toMatchObject({ kind: 'deadline', calendarId: '', start: t(17) });
    // (an ordinary event still can't be left without a calendar)
    const other = st().createEvent({ calendarId: 'personal', title: 'Other', start: t(12), end: t(13), allDay: false });
    st().updateEvent(other, { calendarId: '' });
    expect(st().events.find((e) => e.id === other)!.calendarId).toBe('personal');
  });
  it('several things added at once are one undo step, also when the history is full', () => {
    fresh();
    for (let i = 0; i < 60; i++) st().createEvent({ calendarId: 'personal', title: `Filler ${i}`, start: t(10), end: t(11), allDay: false });
    expect(st().past).toHaveLength(50);
    const before = st().events.length;
    st().addMany(() => { for (let i = 0; i < 3; i++) st().createEvent({ calendarId: 'personal', title: `Leg ${i}`, start: t(10), end: t(11), allDay: false }); });
    expect(st().events).toHaveLength(before + 3);
    st().undo();
    expect(st().events).toHaveLength(before);
  });
  it.each([49, 50, 60, 120])('a batch of %i (a dropped timetable) is one undo step too, and the step before it is still there', (n) => {
    fresh();
    st().createEvent({ calendarId: 'personal', title: 'Before the batch', start: t(10), end: t(11), allDay: false });
    const before = st().events.length;
    st().addMany(() => { for (let i = 0; i < n; i++) st().createEvent({ calendarId: 'personal', title: `Class ${i}`, start: t(10), end: t(11), allDay: false }); });
    expect(st().events).toHaveLength(before + n);
    st().undo();
    expect(st().events).toHaveLength(before);
    st().undo();
    expect(st().events).toHaveLength(before - 1);
    st().redo();
    st().redo();
    expect(st().events).toHaveLength(before + n);
  });
  it('a batch that adds nothing leaves no undo step', () => {
    fresh();
    const steps = st().past.length;
    st().addMany(() => {});
    expect(st().past).toHaveLength(steps);
  });
  it('a draft thrown away after another device’s change leaves no undo step behind (⌘Z brought back an untitled ghost)', () => {
    fresh();
    const steps = st().past.length;
    const draft = st().startDraft({ calendarId: 'personal', title: '', start: t(14), end: t(15), allDay: false });
    st().applySynced({ events: [...st().events, { id: 'remote', calendarId: 'personal', title: 'From the phone', start: t(8), end: t(9), allDay: false }] });
    st().select(null); // (Escape: the draft goes)
    expect(st().events.some((e) => e.id === draft)).toBe(false);
    expect(st().past).toHaveLength(steps);
    st().undo();
    expect(st().events.some((e) => e.id === draft)).toBe(false);
  });
});

describe('logging a habit', () => {
  const DAY = 20_800; // (an epoch day)
  const habit = () => {
    st().startFresh();
    st().addHabit({ title: 'Gym', color: '#000', kind: 'check', goal: 1, period: 'day', match: 'gym' });
    return st().habits.at(-1)!.id;
  };
  it('"Rest day" is saved (it was thrown away: only amounts above 0 were kept)', () => {
    const id = habit();
    st().setHabitAmount(id, DAY, -1);
    expect(st().habitLog[id]).toEqual({ [DAY]: -1 });
    st().setHabitAmount(id, DAY, 0); // (and taken off again)
    expect(st().habitLog[id]).toEqual({});
  });
  it('"not done" on a day the calendar ticked is kept as 0; on any other day the entry is just cleared', () => {
    const id = habit();
    st().setHabitAmount(id, DAY, 0, true);
    expect(st().habitLog[id]).toEqual({ [DAY]: 0 });
    st().setHabitAmount(id, DAY, 1, true);
    expect(st().habitLog[id]).toEqual({ [DAY]: 1 });
    st().setHabitAmount(id, DAY + 1, 2);
    st().setHabitAmount(id, DAY + 1, 0);
    expect(st().habitLog[id]).toEqual({ [DAY]: 1 });
  });
  it('a kept 0 survives saving and loading (it is a number like any other)', () => {
    expect(S.cleanSaved({ habitLog: { h: { [DAY]: 0, [DAY + 1]: -1 } } }, { view: 'week', hourH: 48, page: 'calendar' }).habitLog).toEqual({ h: { [DAY]: 0, [DAY + 1]: -1 } });
  });
});

describe('scheduling links and calendars added later', () => {
  it('a calendar of your own, added, imported or connected after a link was made, counts as busy for it (not for a closed one)', () => {
    st().startFresh();
    const open = st().createLink('book');
    const shut = st().createLink('poll');
    st().updateLink(shut, { closed: true });
    const before = st().links.find((l) => l.id === open)!.blockingCalendars;
    const a = st().addCalendar('Teaching', '#123456');
    const b = st().importIcs('BEGIN:VCALENDAR\r\nEND:VCALENDAR', 'Imported', '#654321').id;
    st().addMacCalendar({ id: 'mac-1', name: 'iCloud', color: '#111111', visible: true, account: 'iCloud', mac: { id: 'X', host: 'h', writable: true } });
    st().addMacCalendar({ id: 'mac-1', name: 'iCloud renamed', color: '#111111', visible: true, account: 'iCloud', mac: { id: 'X', host: 'h', writable: true } });
    expect(st().links.find((l) => l.id === open)!.blockingCalendars).toEqual([...before, a, b, 'mac-1']);
    expect(st().links.find((l) => l.id === shut)!.blockingCalendars).toEqual(before);
    // unticked in the editor, it stays unticked
    st().updateLink(open, { blockingCalendars: before });
    st().addMacCalendar({ id: 'mac-1', name: 'iCloud again', color: '#111111', visible: true, account: 'iCloud', mac: { id: 'X', host: 'h', writable: true } });
    expect(st().links.find((l) => l.id === open)!.blockingCalendars).toEqual(before);
  });
  it('…but not a feed you subscribe to, nor a read-only Calendar-app calendar: other people’s events take no slots unseen', () => {
    st().startFresh();
    const open = st().createLink('book');
    const before = st().links.find((l) => l.id === open)!.blockingCalendars;
    const sub = st().subscribeCalendar('https://example.org/seminars.ics', 'Seminars', '#abcdef');
    st().addMacCalendar({ id: 'mac-ro', name: 'Holidays', color: '#111111', visible: true, account: 'iCloud', mac: { id: 'H', host: 'h', writable: false } });
    expect(st().calendars.some((c) => c.id === sub)).toBe(true);
    expect(st().links.find((l) => l.id === open)!.blockingCalendars).toEqual(before);
  });
  it('a saved link keeps its all-day switch; nonsense in it is read as off', () => {
    const link = (extra: object) => S.cleanSaved({ links: [{ id: 'L', mode: 'book', ...extra }] }, { view: 'week', hourH: 48, page: 'calendar' }).links![0];
    expect(link({ allDayBusy: true }).allDayBusy).toBe(true);
    expect(link({ allDayBusy: 'yes' }).allDayBusy).toBe(false);
    expect('allDayBusy' in link({})).toBe(false);
  });
});

describe('third inspection: small guards', () => {
  const current = { view: 'week' as const, hourH: 48, page: 'calendar' as const };
  it('saved skipped dates and dismissed suggestions keep only entries of their own kind', () => {
    const c = S.cleanSaved({ skipped: [{ key: 'gym', at: 5 }, 7, null, 'x', { key: 3, at: 5 }, { key: 'run' }], dismissed: ['a', 4, null, { id: 'b' }] }, current);
    expect(c.skipped).toEqual([{ key: 'gym', at: 5 }]);
    expect(c.dismissed).toEqual(['a']);
  });
  it('the Deadlines card: a one-off deadline never marked done stays listed however old; done ones and repeats keep the window', async () => {
    const { openDeadlines } = await import('./useEvents');
    const day = 86_400_000, now = new Date(2026, 11, 19, 12).getTime();
    const dl = (id: string, start: number, extra: object = {}) => ({ id, calendarId: 'personal', title: id, start, end: start, allDay: false, kind: 'deadline' as const, ...extra });
    const events = [
      dl('old-open', now - 300 * day),
      dl('old-done', now - 300 * day, { done: true }),
      dl('recent', now - 10 * day),
      dl('soon', now + 10 * day),
      dl('far-ahead', now + 500 * day),
      dl('weekly', now - 700 * day, { recurrence: { freq: 'weekly', interval: 1 } }),
      { id: 'meeting', calendarId: 'personal', title: 'meeting', start: now - 300 * day, end: now - 300 * day + 1, allDay: false },
    ];
    const got = openDeadlines(events, now - 120 * day, now + 400 * day);
    const ids = got.filter((e) => !e.recurrence && !e.id.startsWith('weekly')).map((e) => e.id).sort();
    expect(ids).toEqual(['far-ahead', 'old-open', 'recent', 'soon']);
    const weekly = got.filter((e) => e.title === 'weekly');
    expect(weekly.length).toBeGreaterThan(70); // (its occurrences in the window…)
    expect(weekly.every((e) => e.start >= now - 120 * day && e.start < now + 400 * day)).toBe(true); // (…and none from before it)
  });
  it('…and an all-day deadline on the day the window’s edge cuts through is listed once', async () => {
    const { openDeadlines } = await import('./useEvents');
    const { encodeEvent } = await import('../lib/recurrence');
    // the edge at 1 am (as it falls after a clock change): the day it cuts is inside by its end and "before" by its start
    const edge = new Date(2026, 7, 21, 1).getTime(), day0 = new Date(2026, 7, 21).getTime();
    const events = [encodeEvent({ id: 'thesis', calendarId: 'personal', title: 'thesis', start: day0, end: day0 + 86_400_000, allDay: true, kind: 'deadline' as const })];
    expect(openDeadlines(events, edge, edge + 520 * 86_400_000).map((e) => e.id)).toEqual(['thesis']);
    expect(openDeadlines(events, edge + 86_400_000, edge + 520 * 86_400_000).map((e) => e.id)).toEqual(['thesis']); // (wholly before: still listed, once)
  });
});
