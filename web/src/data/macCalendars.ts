// Calendars on this Mac (iCloud, Google, Exchange… whatever the Calendar app has), kept in step with Worldline both
// ways. lib/macCalendars.ts decides what changed where; this runs it: read the Mac's events (src-tauri/src/eventkit.rs),
// take in its changes, save Worldline's changes back — when the app opens, every 2 minutes, when you come back to it,
// and a moment after you change something in one of those calendars.
//
// Only the Mac that connected a calendar (its `host`) does this. The iPhone and other devices see and edit those
// calendars through sync; their edits reach the Calendar app the next time that Mac runs this.
import { startOfDay } from 'date-fns';
import { useStore } from './store';
import { sideStore } from './persist';
import { calendarIdFor, fromMac, goneMark, keyOf, pruneKnown, reconcile, toSave, type MacEvent, type Push } from '../lib/macCalendars';
import { decodeEvent } from '../lib/recurrence';
import { decodeDay } from '../lib/zone';
import { isApp } from '../lib/platform';
import type { CalEvent, CalendarSource } from './types';

const HOST = 'worldline-mac-host'; // this Mac's id, to tell its calendars from another Mac's
const DAY = 86_400_000;
const MAX_DELETES = 5;
const MAX_WRITES = 25; // new or changed events saved to the Calendar app in one round

export interface MacCalendar { id: string; title: string; color: string; account: string; writable: boolean }
export type MacAccess = 'full' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';

const invoke = async <T,>(cmd: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<T>(cmd, args);

let hostId: string | null = null;
/** This Mac's id (made once). */
export async function macHost(): Promise<string> {
  if (hostId) return hostId;
  hostId = (await sideStore.get(HOST).catch(() => null)) ?? null;
  if (!hostId) {
    hostId = crypto.randomUUID();
    await sideStore.set(HOST, hostId);
  }
  return hostId;
}

export const macAccess = () => invoke<MacAccess>('ek_status');
export const askMacAccess = () => invoke<MacAccess>('ek_request');
export const macCalendarList = () => invoke<MacCalendar[]>('ek_calendars');

/** Show a Mac calendar in Worldline (then bring its events in), or stop showing it. */
export async function showMacCalendar(c: MacCalendar, on: boolean) {
  const st = useStore.getState();
  const id = calendarIdFor(c.id);
  if (!on) {
    st.removeMacCalendar(id);
    return;
  }
  const cal: CalendarSource = { id, name: c.title, color: c.color, visible: true, account: c.account, mac: { id: c.id, host: await macHost(), writable: c.writable } };
  st.addMacCalendar(cal);
  await syncMacCalendars();
}

// ---- running it: one at a time; a request while running runs once more after
let running = false;
let again = false;
let failedCreates = new Set<string>(); // new events the Mac refused (said once; not retried until next launch)

export async function syncMacCalendars(): Promise<void> {
  if (!isApp()) return;
  if (running) return void (again = true);
  running = true;
  try {
    await once();
  } catch (e) {
    console.error('Calendars on this Mac:', e);
  } finally {
    running = false;
    if (again) {
      again = false;
      void syncMacCalendars();
    }
  }
}

async function once() {
  const host = await macHost();
  const mine = () => new Map(useStore.getState().calendars.filter((c) => c.mac?.host === host).map((c) => [c.id, c.mac!.id]));
  const macCals = mine();
  {
    // (a calendar that isn't shown any more: what its events looked like is forgotten — see pruneKnown)
    const st = useStore.getState();
    const kept = pruneKnown(st.macKnown, new Set(st.calendars.map((c) => c.id)));
    if (kept !== st.macKnown) st.setMacKnown(kept);
  }
  if (!macCals.size) return;
  if ((await macAccess()) !== 'full') return; // (Settings → Calendars says what to do)

  // the calendars themselves: name, colour, account, writable — as the Calendar app has them now
  const list = await macCalendarList();
  const st0 = useStore.getState();
  for (const c of st0.calendars.filter((x) => x.mac?.host === host)) {
    const now = list.find((x) => x.id === c.mac!.id);
    if (!now) continue; // (gone from the Mac: its events go below; the calendar stays, in case it comes back)
    if (now.title !== c.name || now.writable !== c.mac!.writable || now.account !== c.account)
      st0.addMacCalendar({ ...c, name: now.title, account: now.account, mac: { ...c.mac!, writable: now.writable } });
  }

  const from = startOfDay(Date.now()).getTime() - 60 * DAY;
  const window = { from, to: from + 460 * DAY };
  const mac = await invoke<MacEvent[]>('ek_events', { from: window.from, to: window.to, calendars: [...macCals.values()] });
  const known = useStore.getState().macKnown; // (saved with the app's data: a restored backup brings its own)

  // A calendar that comes back empty while Worldline has several of its events is more likely mid-refresh (iCloud
  // does this) than emptied: it sits this round out rather than flicker away and back.
  const inStep = mine();
  for (const [wid, macId] of inStep) {
    const here = useStore.getState().events.filter((e) => e.calendarId === wid && e.ext && e.start >= window.from && e.start < window.to).length;
    if (here > 5 && !mac.some((m) => m.calendar === macId)) inStep.delete(wid);
  }
  if (!inStep.size) return;

  // decide against Worldline's events as they are now (they may have changed while the Mac was answering)
  const before = useStore.getState().events;
  const plan = reconcile(before, mac, known, inStep, window, decodeEvent);
  if (plan.events.length !== before.length || plan.events.some((e, i) => e !== before[i])) useStore.getState().applySynced({ events: plan.events });

  // A brake: never delete more than a few events in the Calendar app in one go. Many at once means Worldline's data
  // jumped (an old backup restored, another device's data taken) rather than you deleting them one by one: they're
  // brought back here instead, and you're told.
  const deletes = plan.pushes.filter((p) => p.op === 'delete');
  if (deletes.length > MAX_DELETES) {
    plan.pushes = plan.pushes.filter((p) => p.op !== 'delete');
    for (const d of deletes) delete plan.known[d.key]; // (unknown again: the next look brings them back)
    // …those the Mac is asked about, that is. One long past or more than a year ahead isn't looked at: it stays in
    // the Calendar app and doesn't return here (until the stretch of time looked at reaches it).
    const asked = new Set(mac.map((m) => keyOf(fromMac(m).ext!)));
    const unseen = deletes.filter((d) => !asked.has(d.key)).length;
    const back = unseen === deletes.length ? 'they stay there, but are too far back or ahead to be shown here again' : unseen ? `they’re coming back here (but for ${unseen} too far back or ahead, which stay there only)` : 'they’re coming back here';
    useStore.getState().showToast(`Worldline didn’t delete ${deletes.length} events in the Calendar app all at once — ${back}. Delete them in the Calendar app if you meant to.`, false);
    setTimeout(() => void syncMacCalendars(), 1000);
  }

  // …and the same brake on creating and saving: many at once means something is off (it's never a person typing)
  // (the rest wait for the next round: what was last agreed stays as it is, so they're still "changed in Worldline"
  // then — forgetting it would hand them to the Calendar app's old version instead. A new event the Mac refused
  // takes no place in the queue.)
  const writes = plan.pushes.filter((p) => p.op !== 'delete' && !(p.op === 'create' && failedCreates.has(p.localId)));
  plan.pushes = [...plan.pushes.filter((p) => p.op === 'delete'), ...writes.slice(0, MAX_WRITES)];
  if (writes.length > MAX_WRITES) setTimeout(() => void syncMacCalendars(), 5000);

  let pushed = false;
  for (const p of plan.pushes) {
    try {
      await push(p, plan.known);
      pushed = true;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 160);
      const title = p.op === 'delete' ? 'an event' : `“${p.save.title}”`;
      useStore.getState().showToast(`Couldn’t ${p.op === 'delete' ? 'delete' : 'save'} ${title} in the Calendar app: ${msg}`, false);
      if (p.op === 'save') {
        plan.known[p.key] = p.fp; // next time the Calendar app's version comes back (no retry loop)
        // (its reminder too: one the Calendar app won't take — a read-only calendar's event — isn't sent again every round)
        if (p.alert !== undefined) plan.known[`a:${p.key}`] = p.alert;
      }
      // refused (someone else's invitation, a read-only calendar): it's still in the Calendar app, so it comes back
      // here at the next look — said once, rather than tried and refused again every two minutes
      if (p.op === 'delete') delete plan.known[p.key];
      if (p.op === 'create') failedCreates.add(p.localId);
    }
  }
  useStore.getState().setMacKnown(plan.known);
  if (pushed) setTimeout(() => void syncMacCalendars(), 2000); // read back what the Calendar app made of it
}

async function push(p: Push, known: Record<string, string>) {
  if (p.op === 'delete') {
    await invoke('ek_delete', { ext: p.ext, occ: p.occ, calendar: p.calendar });
    known[p.key] = goneMark(Date.now()); // (remembered as Worldline's own delete: an undo makes it again)
    return;
  }
  if (p.op === 'save') {
    const ext = await invoke<string | null>('ek_save', { event: p.save });
    let key = p.key;
    // The Calendar app gives a changed occurrence of a series an identifier of its own (it stops being the series'
    // event) and says so in its answer. Worldline's event takes the new name. Left under the old one, the next look
    // found "its" event gone from the Mac and an unknown one in its place: the event you had just changed was swapped
    // for a copy — its card closed, and its reminder setting and travel time were lost.
    if (typeof ext === 'string' && ext && p.save.ext && ext !== p.save.ext) {
      const st = useStore.getState();
      const mine = st.events.find((e) => e.ext && keyOf(e.ext) === p.key);
      key = keyOf({ id: ext, occ: p.save.occ ?? 0 });
      if (mine) st.applySynced({ events: st.events.map((e) => (e === mine ? { ...mine, ext: { ...mine.ext!, id: ext } } : e)) });
      delete known[p.key];
      delete known[`a:${p.key}`];
    }
    known[key] = p.fp;
    if (p.alert !== undefined) known[`a:${key}`] = p.alert;
    return;
  }
  // new: create it, then tie Worldline's event to it (a repeating one: its occurrences come back on their own)
  const ext = await invoke<string>('ek_save', { event: p.save });
  const st = useStore.getState();
  const local = st.events.find((e) => e.id === p.localId);
  if (!local) return;
  if (p.repeating) {
    // The series is in the Calendar app now, every occurrence as the rule makes it. The days skipped here are deleted
    // there, and the occurrences changed here are saved over theirs — before Worldline's own copies go (the Mac's
    // occurrences replace them at the next look). One that fails stays as the rule made it.
    const day = (t: number) => (local.allDay ? decodeDay(t) : t); // (all-day: stored as dates; the Mac names them by local midnight)
    for (const x of local.exdates ?? []) {
      if (st.events.some((e) => e.seriesId === p.localId && e.originalStart === x)) continue; // (changed, not skipped: below)
      await invoke('ek_delete', { ext, occ: day(x), calendar: p.save.calendar }).catch(() => undefined);
    }
    for (const e of st.events) {
      if (e.seriesId !== p.localId || e.originalStart === undefined) continue;
      const save = { ...toSave({ ...e, recurrence: undefined, ext: undefined }, p.save.calendar, decodeEvent), ext, occ: day(e.originalStart) };
      await invoke('ek_save', { event: save }).catch(() => undefined);
    }
    const now = useStore.getState();
    now.applySynced({ events: now.events.filter((e) => e.id !== p.localId && e.seriesId !== p.localId) });
    return;
  }
  const tied: CalEvent = { ...local, ext: { id: ext, occ: 0 } }; // (a one-off event: named by its identifier alone)
  st.applySynced({ events: st.events.map((e) => (e.id === p.localId ? tied : e)) });
  // (what was sent — not what's here now: an edit made while the Mac was saving is still "changed in Worldline" next round)
  known[keyOf(tied.ext!)] = p.fp;
}

let started = false;
/** Start keeping Mac calendars in step (the Mac app, at launch). */
export function runMacCalendars() {
  if (started || !isApp()) return;
  started = true;
  void syncMacCalendars();
  setInterval(() => void syncMacCalendars(), 2 * 60_000);
  window.addEventListener('focus', () => void syncMacCalendars());
  // a change in one of those calendars here: saved to the Mac a moment later
  let t: ReturnType<typeof setTimeout> | undefined;
  useStore.subscribe((s, p) => {
    if (s.events === p.events && s.calendars === p.calendars) return;
    if (!s.calendars.some((c) => c.mac) && !p.calendars.some((c) => c.mac)) return;
    clearTimeout(t);
    t = setTimeout(() => void syncMacCalendars(), 1500);
  });
}
