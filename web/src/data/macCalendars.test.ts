// Calendars on the Mac, end to end: the real store and runner (data/macCalendars.ts) against a fake Calendar app
// (standing in for src-tauri/src/eventkit.rs) — connect, changes both ways, deleting, a new event tied to its copy
// there, and the brake on deleting many at once.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { MacEvent, MacSave } from '../lib/macCalendars';

// ---- the fake Mac: its database (src-tauri/src/db.rs, for the app's own saving) and its Calendar app
const kv = new Map<string, string>();
const cal = { id: 'IC-HOME', title: 'Home', color: '#ff2d55', account: 'iCloud', writable: true };
let mac: MacEvent[] = [];
let nextId = 1;
let detaches = false; // the Calendar app renames a changed occurrence (a test below turns it on)
const invoke = vi.fn(async (cmd: string, a: Record<string, unknown> = {}) => {
  switch (cmd) {
    case 'db_get': return kv.get(String(a.key)) ?? null;
    case 'db_set': return void kv.set(String(a.key), String(a.value));
    case 'db_del': return void kv.delete(String(a.key));
    case 'ek_status': return 'full';
    case 'ek_calendars': return [cal];
    case 'ek_events': return mac.filter((e) => (a.calendars as string[]).includes(e.calendar)).map((e) => ({ ...e }));
    case 'ek_save': {
      const s = a.event as MacSave;
      const body = { calendar: s.calendar, title: s.title, start: s.start, end: s.end, all_day: s.all_day, location: s.location ?? null, notes: s.notes ?? null, url: s.url ?? null };
      if (s.ext) {
        // (as the real one does — src-tauri's self-test: a changed occurrence of a series gets an identifier of its own)
        const one = mac.find((e) => e.ext === s.ext && e.recurring && e.occ === s.occ);
        if (one && detaches) {
          const ext = `DET-${nextId++}`;
          mac = mac.map((e) => (e === one ? { ...e, ...body, ext } : e));
          return ext;
        }
        mac = mac.map((e) => (e.ext === s.ext ? { ...e, ...body } : e));
        return s.ext;
      }
      const ext = `NEW-${nextId++}`;
      mac.push({ ext, occ: s.start, recurring: !!s.rule, ...body });
      return ext;
    }
    case 'ek_delete':
      mac = mac.filter((e) => e.ext !== a.ext);
      return null;
  }
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, a?: Record<string, unknown>) => invoke(cmd, a) }));

const noop = () => {};
const storage = { getItem: () => null, setItem: noop, removeItem: noop };
Object.assign(globalThis, {
  localStorage: storage,
  window: { __TAURI_INTERNALS__: {}, innerWidth: 1200, localStorage: storage, setTimeout, clearTimeout, setInterval, clearInterval, addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false }) },
  document: { addEventListener: noop, removeEventListener: noop, visibilityState: 'visible' },
});

let useStore: typeof import('./store').useStore;
let mc: typeof import('./macCalendars');
const t = (d: number, h: number) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() + d, h).getTime();
const ev = (ext: string, title: string, d: number): MacEvent => ({ ext, occ: t(d, 10), calendar: cal.id, title, start: t(d, 10), end: t(d, 11), all_day: false, recurring: false });
const titles = () => useStore.getState().events.filter((e) => e.calendarId === 'mac:IC-HOME').map((e) => e.title).sort();
const macTitles = () => mac.map((e) => e.title).sort();
const settle = async () => {
  await mc.syncMacCalendars();
  await new Promise((r) => setTimeout(r, 30));
};

beforeAll(async () => {
  ({ useStore } = await import('./store'));
  mc = await import('./macCalendars');
  useStore.getState().startFresh();
  mac = [ev('E1', 'Group meeting', 1), ev('E2', 'Dentist', 2), ...Array.from({ length: 8 }, (_, i) => ev(`R${i}`, `Seminar ${i}`, 3 + i))];
});

describe('a calendar on this Mac, in Worldline', () => {
  it('connecting: the calendar and its events come in', async () => {
    await mc.showMacCalendar(cal, true);
    await settle();
    expect(useStore.getState().calendars.find((c) => c.id === 'mac:IC-HOME')).toMatchObject({ name: 'Home', account: 'iCloud', mac: { id: 'IC-HOME', writable: true } });
    expect(titles()).toEqual(macTitles());
  });
  it('an edit in Worldline reaches the Calendar app', async () => {
    const e = useStore.getState().events.find((x) => x.title === 'Dentist')!;
    useStore.getState().updateEvent(e.id, { title: 'Dentist (Dr. Lee)', location: 'Bloor St' });
    await settle();
    expect(mac.find((x) => x.ext === 'E2')).toMatchObject({ title: 'Dentist (Dr. Lee)', location: 'Bloor St' });
    expect(titles()).toEqual(macTitles());
  });
  it('a change in the Calendar app reaches Worldline (same event: its id stays)', async () => {
    const id = useStore.getState().events.find((x) => x.title === 'Group meeting')!.id;
    mac = mac.map((x) => (x.ext === 'E1' ? { ...x, title: 'Group meeting (room 1203)', start: t(1, 14), end: t(1, 15) } : x));
    await settle();
    expect(useStore.getState().events.find((x) => x.id === id)).toMatchObject({ title: 'Group meeting (room 1203)', start: t(1, 14) });
  });
  it('a new event in that calendar is created in the Calendar app and tied to it', async () => {
    const id = useStore.getState().createEvent({ calendarId: 'mac:IC-HOME', title: 'Lunch with Sam', start: t(2, 12), end: t(2, 13), allDay: false });
    await settle();
    expect(mac.some((x) => x.title === 'Lunch with Sam')).toBe(true);
    expect(useStore.getState().events.find((x) => x.id === id)?.ext?.id).toMatch(/^NEW-/);
    await settle(); // a second look: no duplicate
    expect(titles().filter((x) => x === 'Lunch with Sam')).toHaveLength(1);
  });
  it('deleting one in Worldline deletes it in the Calendar app; deleting one there removes it here', async () => {
    useStore.getState().deleteEvent(useStore.getState().events.find((x) => x.title === 'Lunch with Sam')!.id);
    await settle();
    expect(macTitles()).not.toContain('Lunch with Sam');
    mac = mac.filter((x) => x.ext !== 'E1');
    await settle();
    expect(titles()).not.toContain('Group meeting (room 1203)');
    expect(titles()).toEqual(macTitles());
  });
  it('many deleted here at once (an old backup restored…): nothing is deleted there; they come back', async () => {
    const before = macTitles();
    useStore.setState((s) => ({ events: s.events.filter((e) => !e.title.startsWith('Seminar')) }));
    await settle();
    await settle();
    expect(macTitles()).toEqual(before);
    expect(titles()).toEqual(before);
  });
  it('the calendar comes back empty for a moment (iCloud refreshing): nothing here disappears', async () => {
    const saved = mac;
    const before = titles();
    mac = [];
    await settle();
    expect(titles()).toEqual(before);
    mac = saved;
    await settle();
    expect(titles()).toEqual(macTitles());
  });
  it('stop showing it: its events leave Worldline only — the Calendar app keeps everything', async () => {
    const before = macTitles();
    await mc.showMacCalendar(cal, false);
    await settle();
    expect(titles()).toEqual([]);
    expect(macTitles()).toEqual(before);
  });
});

// The cases that could lose events in the real calendar (code review, v0.20.11).
describe('nothing in the Calendar app is lost', () => {
  const prints = () => Object.values(useStore.getState().macKnown).filter((v) => v.startsWith('[')); // (what events looked like when last agreed)
  const here = (title: string) => useStore.getState().events.filter((e) => e.calendarId === 'mac:IC-HOME' && e.title === title);
  it('a calendar with a few events, hidden and shown again: every event is still in the Calendar app', async () => {
    mac = [ev('S1', 'Flight home', 1), ev('S2', 'Hotel', 2), ev('S3', 'Talk', 3)];
    invoke.mockClear();
    await mc.showMacCalendar(cal, true);
    await settle();
    expect(titles()).toEqual(['Flight home', 'Hotel', 'Talk']);
    await mc.showMacCalendar(cal, false);
    expect(prints()).toEqual([]); // (what they looked like is forgotten with the calendar)
    await mc.showMacCalendar(cal, true);
    await settle();
    expect(macTitles()).toEqual(['Flight home', 'Hotel', 'Talk']);
    expect(titles()).toEqual(['Flight home', 'Hotel', 'Talk']);
    expect(invoke.mock.calls.filter(([c]) => c === 'ek_delete')).toHaveLength(0);
  });
  it('another device stopped showing it (the change arrives through sync): forgotten here too', async () => {
    const s = useStore.getState();
    expect(prints()).toHaveLength(3);
    s.applySynced({ calendars: s.calendars.filter((c) => c.id !== 'mac:IC-HOME'), events: s.events.filter((e) => e.calendarId !== 'mac:IC-HOME') });
    expect(prints()).toEqual([]);
    await mc.showMacCalendar(cal, true);
    await settle();
    expect(macTitles()).toEqual(['Flight home', 'Hotel', 'Talk']);
  });
  it('a delete, sent to the Calendar app, then undone: the event is made again there', async () => {
    useStore.getState().deleteEvent(here('Talk')[0].id);
    await settle();
    expect(macTitles()).toEqual(['Flight home', 'Hotel']);
    useStore.getState().undo();
    expect(here('Talk')).toHaveLength(1);
    await settle();
    await settle();
    expect(macTitles()).toEqual(['Flight home', 'Hotel', 'Talk']);
    expect(here('Talk')).toHaveLength(1);
  });
  it('an event deleted in the Calendar app still leaves Worldline', async () => {
    mac = mac.filter((x) => x.title !== 'Hotel');
    await settle();
    expect(titles()).toEqual(['Flight home', 'Talk']);
  });
  it('only a reminder changed here: written into the Calendar app’s event', async () => {
    invoke.mockClear();
    useStore.getState().updateEvent(here('Talk')[0].id, { alert: 30 });
    await settle();
    const saves = invoke.mock.calls.filter(([c]) => c === 'ek_save').map(([, a]) => (a as { event: MacSave }).event);
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ title: 'Talk', alarms: [30] });
    invoke.mockClear();
    await settle(); // (and only once)
    expect(invoke.mock.calls.filter(([c]) => c === 'ek_save')).toHaveLength(0);
  });
  it('more edits than one round sends: the rest go the next round (none is undone)', async () => {
    mac = Array.from({ length: 40 }, (_, i) => ev(`B${i}`, `Paper ${i}`, 1 + (i % 20)));
    await settle();
    useStore.setState((s) => ({ events: s.events.map((e) => (e.title.startsWith('Paper') ? { ...e, title: `${e.title} (read)` } : e)) }));
    await settle();
    expect(mac.filter((x) => x.title.endsWith('(read)'))).toHaveLength(25);
    await settle();
    await settle();
    expect(mac.filter((x) => x.title.endsWith('(read)'))).toHaveLength(40);
    expect(titles().filter((x) => x.endsWith('(read)'))).toHaveLength(40);
  });
  it('a repeat set here on one of the Mac’s events: it becomes a repeating event there (not a single one, edited in place)', async () => {
    mac = [ev('W1', 'Journal club', 2)];
    await settle();
    useStore.getState().updateEvent(here('Journal club')[0].id, { recurrence: { freq: 'weekly', interval: 1 } });
    expect(useStore.getState().events.find((e) => e.title === 'Journal club')?.ext).toBeUndefined();
    await settle();
    await settle();
    expect(mac.filter((x) => x.title === 'Journal club')).toHaveLength(1);
    expect(mac.find((x) => x.title === 'Journal club')).toMatchObject({ recurring: true });
    expect(mac.find((x) => x.title === 'Journal club')!.ext).toMatch(/^NEW-/);
  });
  it('a series made here with a skipped week and a moved one: both are carried to the Calendar app', async () => {
    mac = [];
    await settle();
    const st = useStore.getState();
    const id = st.createEvent({ calendarId: 'mac:IC-HOME', title: 'Reading group', start: t(1, 15), end: t(1, 16), allDay: false, recurrence: { freq: 'weekly', interval: 1 } });
    const { expand } = await import('../lib/recurrence');
    const occs = expand(useStore.getState().events, t(0, 0), t(40, 0)).filter((e) => e.seriesId === id);
    st.deleteEvent(occs[1].id);
    useStore.getState().updateEvent(occs[2].id, { title: 'Reading group (room 5)' });
    invoke.mockClear();
    await settle();
    const calls = invoke.mock.calls.map(([c, a]) => [c, a] as [string, Record<string, unknown>]);
    const made = calls.findIndex(([c, a]) => c === 'ek_save' && !!(a.event as MacSave).rule);
    expect(made).toBeGreaterThanOrEqual(0);
    expect(calls.some(([c, a]) => c === 'ek_delete' && a.occ === occs[1].start)).toBe(true);
    expect(calls.some(([c, a]) => c === 'ek_save' && (a.event as MacSave).occ === occs[2].start && (a.event as MacSave).title === 'Reading group (room 5)')).toBe(true);
  });
  it('one occurrence of the Mac’s series changed here: the Calendar app renames it, and it stays the same event here (reminder and all)', async () => {
    const occ = (d: number): MacEvent => ({ ...ev('SER', 'Group meeting', d), recurring: true });
    mac = [occ(2), occ(9), occ(16)];
    await settle();
    const mine = () => useStore.getState().events.filter((e) => e.calendarId === 'mac:IC-HOME' && e.title.startsWith('Group meeting'));
    expect(mine()).toHaveLength(3);
    const second = mine().find((e) => e.start === t(9, 10))!;
    detaches = true;
    try {
      useStore.getState().updateEvent(second.id, { title: 'Group meeting (room 1210)', alert: 30, travelMin: 20 });
      await settle();
      const renamed = mac.find((x) => x.title === 'Group meeting (room 1210)')!;
      expect(renamed.ext).toMatch(/^DET-/); // (the fake Calendar app did what the real one does)
      await settle();
      await settle();
      const after = mine();
      expect(after).toHaveLength(3);
      // the very same event — not a copy under a new id, with the reminder and travel time gone
      expect(after.find((e) => e.id === second.id)).toMatchObject({ title: 'Group meeting (room 1210)', alert: 30, travelMin: 20, ext: { id: renamed.ext, occ: t(9, 10) } });
      expect(mac).toHaveLength(3);
      // …and round after round nothing more is sent
      invoke.mockClear();
      await settle();
      expect(invoke.mock.calls.filter(([c]) => c === 'ek_save' || c === 'ek_delete')).toHaveLength(0);
    } finally {
      detaches = false;
    }
  });
});
