import { useMemo } from 'react';
import { useStore } from './store';
import { decodeEvent, expand } from '../lib/recurrence';
import type { CalEvent } from './types';

/** Events to show in [from, to): one-off events plus occurrences of recurring series. */
export function useEventsIn(from: number, to: number) {
  const events = useStore((s) => s.events);
  return useMemo(() => expand(events, from, to), [events, from, to]);
}

/** Deadlines only (picked out before unrolling anything: the Deadlines card and the runways look far ahead, and
 *  unrolling every series that far on each change took a fifth of a second with years of events). */
let lastDeadlines: { events: CalEvent[]; out: CalEvent[] } | null = null;
const deadlinesOf = (events: CalEvent[]) =>
  lastDeadlines?.events === events ? lastDeadlines.out : (lastDeadlines = { events, out: events.filter((e) => e.kind === 'deadline') }).out;
export function useDeadlinesIn(from: number, to: number) {
  const events = useStore((s) => s.events);
  return useMemo(() => expand(deadlinesOf(events), from, to), [events, from, to]);
}
/** The Deadlines card's list: those in [from, to), and every one-off deadline not yet done however far outside it —
 *  one never marked done dropped out of "Overdue" (and the count) after four months, and one more than 400 days
 *  ahead wasn't counted. (A repeating deadline's occurrences stay within the window: years of them would be listed.) */
export const openDeadlines = (events: CalEvent[], from: number, to: number): CalEvent[] => {
  const all = deadlinesOf(events);
  const inside = expand(all, from, to);
  // (outside is whatever the window didn't give: asked again by start time, an all-day deadline on the day the
  // window's edge cuts through — the edge is an hour off midnight after a clock change — was listed twice)
  const ids = new Set(inside.map((e) => e.id));
  const far = all.filter((e) => !e.recurrence && !e.done && !ids.has(e.id)).map(decodeEvent);
  return far.length ? [...inside, ...far] : inside;
};
export function useOpenDeadlines(from: number, to: number) {
  const events = useStore((s) => s.events);
  return useMemo(() => openDeadlines(events, from, to), [events, from, to]);
}
