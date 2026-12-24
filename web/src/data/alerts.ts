// Reminders, delivered. Which alerts are due comes from lib/alerts.ts; this hands them to whatever can show them:
//   · the Mac app: the next day's alerts go to the native side (src-tauri/src/lib.rs → set_alerts), which shows each as
//     a Mac notification at its time — even while the window is hidden. Sent again whenever events or settings change,
//     and every 30 minutes (to reach further ahead).
//   · the iPhone / web version: only while it's open (a web page can't wake itself up later): a timer per alert, shown
//     in the app and, if allowed, as a notification.
import { useStore } from './store';
import { missedAlerts, upcomingAlerts, type Alert } from '../lib/alerts';
import { isApp } from '../lib/platform';

// How far ahead reminders are handed over. The Mac's native side keeps the list while the window is hidden and the
// page asleep, so it gets a week (a lid closed over a weekend still has Monday's); the web version's timers only run
// while it's open.
const AHEAD = (isApp() ? 7 * 24 : 26) * 3_600_000;
const LATE = 5 * 60_000; // a reminder up to 5 minutes late is still shown (the app was just opened, the Mac woke up)

const due = (now = Date.now(), from = now - LATE) => {
  const s = useStore.getState();
  return upcomingAlerts(s.events, s.calendars, s.settings, from, now + AHEAD);
};

// ---- the Mac app
async function sendToMac() {
  const { invoke } = await import('@tauri-apps/api/core');
  // (whole milliseconds: the native side reads an integer)
  await invoke('set_alerts', { alerts: due().map(({ key, at, title, body }) => ({ key, at: Math.round(at), title, body })) });
}

// The Mac was asleep when a reminder came due: the native side shows one only within 5 minutes of its time. On waking,
// those missed for something that hasn't started yet are shown after all.
let alive = Date.now(); // the page was running then (a heartbeat: see runAlerts)
const told = new Set<string>(); // what the native side has shown ("title|body"), so nothing is said twice
async function showMissed(since: number) {
  const now = Date.now();
  const missed = missedAlerts(due(now, since), since, now, LATE).filter((a) => !told.has(`${a.title}|${a.body}`));
  if (!missed.length) return;
  const { invoke } = await import('@tauri-apps/api/core');
  for (const a of missed.slice(-5)) {
    told.add(`${a.title}|${a.body}`);
    useStore.getState().showToast(`🔔 ${a.title} · ${a.body}`, false);
    await invoke('test_alert', { title: a.title, body: `Missed while asleep · ${a.body}` }).catch(() => undefined);
  }
}

// ---- the web version
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const shown = new Set<string>();
async function show(a: Alert) {
  if (shown.has(a.key)) return;
  if (shown.size > 1000) shown.clear(); // (only ever needed for alerts due in the last few minutes)
  shown.add(a.key);
  useStore.getState().showToast(`🔔 ${a.title} · ${a.body}`, false);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const reg = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
    if (reg) await reg.showNotification(a.title, { body: a.body, tag: a.key }).catch(() => undefined);
    else new Notification(a.title, { body: a.body, tag: a.key });
  }
}
function scheduleHere() {
  const now = Date.now();
  const list = due(now);
  // Every timer is set again from the time left now. A timer kept from an earlier pass counts from when it was set:
  // it runs late after the phone slept, and it keeps the old time when the event's time or travel time changed.
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  for (const a of list) {
    if (shown.has(a.key)) continue;
    timers.set(a.key, setTimeout(() => (timers.delete(a.key), void show(a)), Math.max(0, a.at - now)));
  }
}

let started = false;
/** Start delivering reminders (once, at launch). */
export function runAlerts() {
  if (started) return;
  started = true;
  const push = () => (isApp() ? void sendToMac().catch((e) => console.error('Alerts:', e)) : scheduleHere());
  let t: ReturnType<typeof setTimeout> | undefined;
  const soon = () => (clearTimeout(t), (t = setTimeout(push, 1500)));
  push();
  if (isApp()) {
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<[string, string]>('alert', (e) => {
        if (told.size > 500) told.clear();
        told.add(`${e.payload[0]}|${e.payload[1]}`);
        useStore.getState().showToast(`🔔 ${e.payload[0]} · ${e.payload[1]}`, false);
      }),
    );
    // a heartbeat: a long gap between two beats is the Mac having slept
    setInterval(() => {
      const since = alive;
      alive = Date.now();
      if (alive - since < 3 * 60_000) return;
      push();
      setTimeout(() => void showMissed(since).catch((e) => console.error('Alerts:', e)), 2000); // (after what the native side just showed is heard)
    }, 30_000);
  }
  useStore.subscribe((s, p) => (s.events !== p.events || s.calendars !== p.calendars || s.settings !== p.settings) && soon());
  setInterval(push, 30 * 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && push()); // (timers sleep with a hidden page)
}

/** Settings → Alerts: can this device show notifications, and ask if not yet decided. */
export async function notificationAccess(ask = false): Promise<'granted' | 'denied' | 'default' | 'unsupported'> {
  if (isApp()) {
    const n = await import('@tauri-apps/plugin-notification');
    if (await n.isPermissionGranted()) return 'granted';
    if (!ask) return 'default';
    return (await n.requestPermission()) === 'granted' ? 'granted' : 'denied';
  }
  if (typeof Notification === 'undefined') return 'unsupported';
  if (ask && Notification.permission === 'default') await Notification.requestPermission();
  return Notification.permission;
}

/** Settings → Alerts → Send a test alert. */
export async function testAlert() {
  const title = 'Worldline';
  const body = 'Reminders are working — this is how they’ll look.';
  if (isApp()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('test_alert', { title, body });
  } else await show({ key: `test-${Date.now()}`, at: Date.now(), title, body, eventId: '' });
}
