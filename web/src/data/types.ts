import type { FlightInfo } from '../lib/flights';
import type { TravelMode } from '../lib/travel';
export type ViewMode = 'day' | '3day' | 'week' | 'month';

export interface CalendarSource {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  account: string; // e.g. "Local", "Subscribed"
  /** A subscribed calendar (a department's, a team's, a Google "iCal address"): its .ics link. Read-only here;
   *  refreshed from the link. */
  url?: string;
  lastSync?: number; // last successful refresh
  syncError?: string; // why the last refresh failed
  autoName?: boolean; // named from the feed (until you rename it)
  alerts?: boolean; // reminders for its events: on unless false; a subscribed calendar's are off unless true (lib/alerts.ts)
  /** A calendar on the Mac (iCloud, Google, Exchange… through the Calendar app), kept in step both ways by the Mac
   *  named `host` (data/macCalendars.ts). Other devices see and edit it through sync. */
  mac?: { id: string; host: string; writable: boolean };
}

/**
 * Times are epoch milliseconds. All-day events run from local midnight to the
 * following midnight(s); `end` is exclusive (a one-day event ends at the next midnight).
 */
export interface CalEvent {
  id: string;
  calendarId: string;
  title: string;
  start: number;
  end: number;
  allDay: boolean;
  location?: string;
  notes?: string;
  url?: string;
  createdAt?: number; // when it was added in this app
  // Recurring events (same model as Google Calendar / iCalendar RRULE):
  recurrence?: Recurrence; // set on the series' "master" event
  exdates?: number[]; // master only: occurrence starts that were skipped or replaced
  seriesId?: string; // on generated occurrences and on one-off exceptions: the master's id
  originalStart?: number; // on an exception: the occurrence it replaces
  timeZone?: string; // timed series: the zone whose clock it repeats on ("America/Toronto")
  // Deadlines: a moment something is due (start = end = due), with a runway of work before it.
  kind?: 'deadline' | 'task'; // 'task' only on items drawn from the task list
  leadDays?: number; // runway length (default 14)
  done?: boolean;
  linkedTo?: string; // a block of time made for a task or deadline (dragged from the sidebar)
  bookedVia?: string; // made by someone booking through one of your scheduling links
  alert?: number | null; // reminder, minutes before the start (all-day: before the day starts); null = none; unset = the default
  /** An event in a calendar on the Mac: its identifier there and which occurrence (its original start); `recurring`:
   *  one occurrence of a series that repeats in the Calendar app. Unset on a new one not yet saved there. */
  ext?: { id: string; occ: number; recurring?: boolean };
  /** A flight (lib/flights.ts): its airports and their zones; start and end are the real departure and landing. */
  flight?: FlightInfo;
  /** Other travel (lib/travel.ts): a train, bus or ferry ride, a hotel's check-in or check-out, a rental car's pick-up or return. */
  travel?: TravelMode;
  travelMin?: number; // time to get there: drawn before it, and its alert counts from when you should leave
}

export type Freq = 'daily' | 'weekly' | 'monthly' | 'yearly';
export interface Recurrence {
  freq: Freq;
  interval: number; // every N days/weeks/months/years
  byDay?: number[]; // weekly: weekdays (0 = Sunday … 6 = Saturday)
  until?: number; // last possible start (inclusive); an all-day series: the last date (a day key — lib/recurrence.ts)
  nth?: number; // monthly on a weekday: which one (1–4; -1 = the last) — "first Monday of the month"; byDay holds the day
  nths?: number[]; // monthly on a weekday, several of them: "2nd and 4th Monday" ([2, 4]); byDay holds the day
  byMonthDay?: number[]; // monthly on these days: "1st and 15th" ([1, 15]); -1 = the last day of the month
}

export interface Range {
  start: number;
  end: number; // exclusive
}
