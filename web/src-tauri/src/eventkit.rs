// Calendars on this Mac — iCloud, Google, Exchange, whatever the Calendar app has — through macOS's EventKit. The web
// app (data/macCalendars.ts) decides what to read and write; this is only the bridge: ask for access, list the
// calendars, read the events in a time range, save or delete one occurrence. Times cross as epoch milliseconds.
// A repeating event comes as its occurrences (each one: the series' identifier + the occurrence's original start).
#![cfg(target_os = "macos")]

use block2::RcBlock;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{Bool, NSObjectProtocol};
use objc2::{msg_send, sel};
use objc2::AnyThread;
use objc2_app_kit::NSColorSpace;
use objc2_event_kit::{
  EKAlarm, EKAuthorizationStatus, EKCalendar, EKEntityType, EKEvent, EKEventStore, EKRecurrenceDayOfWeek, EKRecurrenceEnd,
  EKRecurrenceFrequency, EKRecurrenceRule, EKSpan, EKWeekday,
};
use objc2_foundation::{NSArray, NSDate, NSError, NSNumber, NSString, NSTimeZone, NSURL};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct EkCal {
  id: String,
  title: String,
  color: String,
  account: String,
  writable: bool,
}

#[derive(Serialize)]
pub struct EkEvent {
  ext: String, // the event's identifier (the same for every occurrence of a series)
  occ: f64, // the occurrence's original start (ms) — with `ext`, names one occurrence
  calendar: String,
  title: String,
  start: f64,
  end: f64,
  all_day: bool,
  location: Option<String>,
  notes: Option<String>,
  url: Option<String>,
  recurring: bool,
}

#[derive(Deserialize, Clone)]
pub struct EkRule {
  freq: String, // daily | weekly | monthly | yearly
  interval: i64,
  by_day: Vec<i64>, // 0 = Sunday … 6 = Saturday
  until: Option<f64>,
  #[serde(default)]
  nth: Option<i64>, // monthly on the nth (1–4, -1 last) of its one weekday: "first Monday of the month"
  #[serde(default)]
  nths: Vec<i64>, // several of them: "2nd and 4th Monday"
  #[serde(default)]
  by_month_day: Vec<i64>, // monthly on these days of the month (-1: the last)
}

#[derive(Deserialize, Clone)]
pub struct EkSave {
  ext: Option<String>, // None: a new event
  occ: Option<f64>,
  calendar: String,
  title: String,
  start: f64,
  end: f64,
  all_day: bool,
  location: Option<String>,
  notes: Option<String>,
  url: Option<String>,
  rule: Option<EkRule>, // a new repeating event
  #[serde(default)]
  tz: Option<String>, // …and the time zone whose clock it repeats on ("Europe/London")
  alarms: Option<Vec<f64>>, // minutes before the start; None: leave the event's alarms as they are
}

fn date(ms: f64) -> Retained<NSDate> {
  NSDate::dateWithTimeIntervalSince1970(ms / 1000.0)
}
fn ms(d: &NSDate) -> f64 {
  (d.timeIntervalSince1970() * 1000.0).round()
}
fn ns(s: &str) -> Retained<NSString> {
  NSString::from_str(s)
}
fn err(e: Retained<NSError>) -> String {
  e.localizedDescription().to_string()
}

// EventKit's headers leave these "unspecified" about being nil, the bindings take that as never nil, and a nil one
// would stop the whole app (a panic aborts it) at every look at the calendars: an event with no title, or one whose
// dates a server sent broken. Asked for here in a way that takes nil for an answer.
fn title_of(e: &EKEvent) -> String {
  let t: Option<Retained<NSString>> = unsafe { msg_send![e, title] };
  t.map(|s| s.to_string()).unwrap_or_default()
}
fn start_of(e: &EKEvent) -> Option<f64> {
  let d: Option<Retained<NSDate>> = unsafe { msg_send![e, startDate] };
  d.map(|d| ms(&d)).filter(|t| t.is_finite())
}
fn end_of(e: &EKEvent) -> Option<f64> {
  let d: Option<Retained<NSDate>> = unsafe { msg_send![e, endDate] };
  d.map(|d| ms(&d)).filter(|t| t.is_finite())
}
fn text(s: Option<Retained<NSString>>) -> Option<String> {
  s.map(|s| s.to_string()).filter(|s| !s.is_empty())
}

/// An invitation from someone else (it has guests, and its organiser isn't you). Changing or deleting one from here
/// would answer the organiser on your behalf — a decline, or a change they'd be told of — without the question the
/// Calendar app asks first. Only its reminders are yours to set.
fn invitation(e: &EKEvent) -> bool {
  unsafe { e.hasAttendees() && e.organizer().is_some_and(|o| !o.isCurrentUser()) }
}
const INVITATION: &str = "it's an invitation from someone else — change, decline or delete it in the Calendar app";

/// How many times a store had to be opened again before it knew the calendars (the self-test reports it).
static WAITS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// A new store for one call. macOS lets a program hold only about a dozen at a time: each is a connection to the
/// Calendar database, and one opened past the limit silently knows no calendars and no events. A store is let go
/// only when the autorelease pool it was made in drains — and the worker threads these calls run on have none of
/// their own — so every call below runs in a pool (`pooled`). Without that, the twelfth call in quick succession (a
/// series pushed with its changed days, a first sync) failed with "that calendar is gone", a delete answered "already
/// gone" without deleting, and a look at the calendars came back empty: their events vanished from Worldline until
/// the next look. As a second guard, a store that knows no calendars at all is opened again, for up to 2.5 s.
fn open() -> Retained<EKEventStore> {
  unsafe {
    let mut store = EKEventStore::new();
    if status() != "full" {
      return store;
    }
    for _ in 0..10 {
      if store.calendarsForEntityType(EKEntityType::Event).count() > 0 {
        break;
      }
      WAITS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
      std::thread::sleep(std::time::Duration::from_millis(250));
      store = EKEventStore::new();
    }
    store
  }
}

/// Run one call in its own autorelease pool, so the store it opens is closed when it returns (see `open`).
fn pooled<T>(f: impl FnOnce() -> T) -> T {
  autoreleasepool(|_| f())
}

fn status_name(s: EKAuthorizationStatus) -> &'static str {
  match s {
    EKAuthorizationStatus::FullAccess => "full",
    EKAuthorizationStatus::WriteOnly => "writeOnly",
    EKAuthorizationStatus::Denied => "denied",
    EKAuthorizationStatus::Restricted => "restricted",
    _ => "notDetermined",
  }
}

pub fn status() -> String {
  status_name(unsafe { EKEventStore::authorizationStatusForEntityType(EKEntityType::Event) }).into()
}

/// Ask for full access (macOS shows its dialog once). Waits for the answer.
pub fn request() -> Result<String, String> {
  pooled(request_now)
}
fn request_now() -> Result<String, String> {
  let store = unsafe { EKEventStore::new() };
  let (tx, rx) = std::sync::mpsc::channel::<bool>();
  let block = RcBlock::new(move |granted: Bool, _e: *mut NSError| {
    let _ = tx.send(granted.as_bool());
  });
  unsafe {
    if store.respondsToSelector(sel!(requestFullAccessToEventsWithCompletion:)) {
      store.requestFullAccessToEventsWithCompletion(RcBlock::as_ptr(&block));
    } else {
      #[allow(deprecated)]
      store.requestAccessToEntityType_completion(EKEntityType::Event, RcBlock::as_ptr(&block));
    }
  }
  rx.recv_timeout(std::time::Duration::from_secs(600)).map_err(|_| "No answer from macOS".to_string())?;
  Ok(status())
}

fn hex(cal: &EKCalendar) -> String {
  unsafe {
    let c: Option<Retained<objc2_app_kit::NSColor>> = msg_send![cal, color]; // (nil for some calendars: see title_of)
    match c.and_then(|c| c.colorUsingColorSpace(&NSColorSpace::sRGBColorSpace())) {
      Some(c) => {
        let to = |x: f64| (x.clamp(0.0, 1.0) * 255.0).round() as u8;
        format!("#{:02x}{:02x}{:02x}", to(c.redComponent()), to(c.greenComponent()), to(c.blueComponent()))
      }
      None => "#8e8e93".into(),
    }
  }
}

pub fn calendars() -> Vec<EkCal> {
  pooled(calendars_now)
}
fn calendars_now() -> Vec<EkCal> {
  unsafe {
    let store = open();
    store
      .calendarsForEntityType(EKEntityType::Event)
      .to_vec()
      .iter()
      .map(|c| EkCal {
        id: c.calendarIdentifier().to_string(),
        title: {
          let t: Option<Retained<NSString>> = msg_send![&**c, title];
          t.map(|s| s.to_string()).unwrap_or_default()
        },
        color: hex(c),
        account: c.source().map(|s| s.title().to_string()).unwrap_or_else(|| "On My Mac".into()),
        writable: c.allowsContentModifications(),
      })
      .collect()
  }
}

fn find_calendars(store: &EKEventStore, ids: &[String]) -> Vec<Retained<EKCalendar>> {
  unsafe { ids.iter().filter_map(|id| store.calendarWithIdentifier(&ns(id))).collect() }
}

fn to_event(e: &EKEvent) -> Option<EkEvent> {
  unsafe {
    let ext = e.eventIdentifier()?.to_string();
    // (an event without a start or an end isn't shown — and no longer stops the app)
    let start = start_of(e)?;
    let end = end_of(e)?.max(start);
    Some(EkEvent {
      ext,
      occ: e.occurrenceDate().map(|d| ms(&d)).unwrap_or(start),
      calendar: e.calendar()?.calendarIdentifier().to_string(),
      title: title_of(e),
      start,
      end,
      all_day: e.isAllDay(),
      location: text(e.location()),
      notes: text(e.notes()),
      url: e.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string()),
      recurring: e.hasRecurrenceRules() || e.isDetached(),
    })
  }
}

pub fn events(from: f64, to: f64, calendar_ids: Vec<String>) -> Vec<EkEvent> {
  pooled(|| events_now(from, to, calendar_ids))
}
fn events_now(from: f64, to: f64, calendar_ids: Vec<String>) -> Vec<EkEvent> {
  if !sane_time(from) || !sane_time(to) || to < from {
    return vec![];
  }
  unsafe {
    let store = open();
    let cals = find_calendars(&store, &calendar_ids);
    if cals.is_empty() {
      return vec![];
    }
    let pred = store.predicateForEventsWithStartDate_endDate_calendars(&date(from), &date(to), Some(&NSArray::from_retained_slice(&cals)));
    store.eventsMatchingPredicate(&pred).to_vec().iter().filter_map(|e| to_event(e)).collect()
  }
}

/// The one occurrence `ext` + `occ` (a series' identifier names its first occurrence; the others are found by date).
fn occurrence(store: &EKEventStore, ext: &str, occ: f64, calendar: &str) -> Option<Retained<EKEvent>> {
  unsafe {
    let first = store.eventWithIdentifier(&ns(ext))?;
    // only an event in the calendar it's said to be in
    if first.calendar().map(|c| c.calendarIdentifier().to_string()).as_deref() != Some(calendar) {
      return None;
    }
    if occ == 0.0 || !(first.hasRecurrenceRules() || first.isDetached()) {
      return Some(first); // a one-off event: its identifier alone
    }
    let first_occ = first.occurrenceDate().map(|d| ms(&d)).or_else(|| start_of(&first));
    if first_occ.is_some_and(|f| (f - occ).abs() < 1000.0) {
      return Some(first);
    }
    let cals = find_calendars(store, &[calendar.to_string()]);
    if cals.is_empty() {
      return None;
    }
    let cals = NSArray::from_retained_slice(&cals);
    let find = |from: f64, to: f64| {
      let pred = store.predicateForEventsWithStartDate_endDate_calendars(&date(from), &date(to), Some(&cals));
      store.eventsMatchingPredicate(&pred).to_vec().into_iter().find(|e| {
        e.eventIdentifier().map(|i| i.to_string() == ext).unwrap_or(false) && e.occurrenceDate().map(|d| (ms(&d) - occ).abs() < 1000.0).unwrap_or(false)
      })
    };
    const DAY: f64 = 86_400_000.0;
    // Where the series puts it — or, if it isn't there, wherever it was moved to: EventKit looks events up by where
    // they are now, so an occurrence moved more than a couple of days from its own date isn't in the first stretch.
    // (On the calendar this was tried on, a moved occurrence has an identifier of its own and is found by it,
    // above; this is for an account whose moved occurrences keep the series' identifier. Two stretches of two years:
    // the most EventKit searches at once is four.)
    find(occ - DAY, occ + 2.0 * DAY).or_else(|| find(occ - 730.0 * DAY, occ - DAY)).or_else(|| find(occ + 2.0 * DAY, occ + 730.0 * DAY))
  }
}

fn rule(r: &EkRule) -> Retained<EKRecurrenceRule> {
  unsafe {
    let freq = match r.freq.as_str() {
      "daily" => EKRecurrenceFrequency::Daily,
      "monthly" => EKRecurrenceFrequency::Monthly,
      "yearly" => EKRecurrenceFrequency::Yearly,
      _ => EKRecurrenceFrequency::Weekly,
    };
    let end = r.until.map(|u| EKRecurrenceEnd::recurrenceEndWithEndDate(&date(u)));
    // (weekdays 0–6 only: anything else from synced data is dropped, never handed to EventKit)
    let monthly_one_day = r.freq == "monthly" && r.by_day.len() == 1;
    let mut nths: Vec<i64> = r.nths.iter().copied().filter(|n| matches!(n, 1..=4 | -1)).collect();
    if nths.is_empty() {
      nths.extend(r.nth.filter(|n| matches!(n, 1..=4 | -1)));
    }
    let days: Vec<Retained<EKRecurrenceDayOfWeek>> = r
      .by_day
      .iter()
      .filter(|d| (0..7).contains(*d))
      .flat_map(|d| {
        let wd = EKWeekday((d + 1) as isize);
        if monthly_one_day && !nths.is_empty() {
          nths.iter().map(|n| EKRecurrenceDayOfWeek::dayOfWeek_weekNumber(wd, *n as isize)).collect::<Vec<_>>()
        } else {
          vec![EKRecurrenceDayOfWeek::dayOfWeek(wd)]
        }
      })
      .collect();
    // (days of the month 1–31, or -1 for the last: anything else from synced data is dropped)
    let month_days: Vec<Retained<NSNumber>> =
      if r.freq == "monthly" { r.by_month_day.iter().filter(|d| (1..=31).contains(*d) || **d == -1).map(|d| NSNumber::new_isize(*d as isize)).collect() } else { vec![] };
    let alloc = EKRecurrenceRule::alloc();
    if !month_days.is_empty() {
      EKRecurrenceRule::initRecurrenceWithFrequency_interval_daysOfTheWeek_daysOfTheMonth_monthsOfTheYear_weeksOfTheYear_daysOfTheYear_setPositions_end(
        alloc, freq, r.interval.max(1) as _, None, Some(&NSArray::from_retained_slice(&month_days)), None, None, None, None, end.as_deref(),
      )
    } else if days.is_empty() {
      EKRecurrenceRule::initRecurrenceWithFrequency_interval_end(alloc, freq, r.interval.max(1) as _, end.as_deref())
    } else {
      EKRecurrenceRule::initRecurrenceWithFrequency_interval_daysOfTheWeek_daysOfTheMonth_monthsOfTheYear_weeksOfTheYear_daysOfTheYear_setPositions_end(
        alloc, freq, r.interval.max(1) as _, Some(&NSArray::from_retained_slice(&days)), None, None, None, None, None, end.as_deref(),
      )
    }
  }
}

/// A time the bridge accepts: a real instant between 1900 and 2200 (synced data is checked before EventKit sees it).
fn sane_time(ms: f64) -> bool {
  ms.is_finite() && (-2_208_988_800_000.0..7_258_118_400_000.0).contains(&ms)
}

/// Is this something EventKit can be asked to save? (Checked here too, whatever the page sends.)
pub fn check(s: &EkSave) -> Result<(), String> {
  if !sane_time(s.start) || !sane_time(s.end) || s.end < s.start {
    return Err("That event's times aren't valid".into());
  }
  if s.occ.is_some_and(|o| !sane_time(o) && o != 0.0) || s.rule.as_ref().is_some_and(|r| r.until.is_some_and(|u| !sane_time(u)) || !(1..=1000).contains(&r.interval)) {
    return Err("That event's repeat isn't valid".into());
  }
  if s.title.len() > 10_000 || s.location.as_ref().is_some_and(|x| x.len() > 10_000) || s.notes.as_ref().is_some_and(|x| x.len() > 1_000_000) || s.url.as_ref().is_some_and(|x| x.len() > 10_000) {
    return Err("That event is too big for the Calendar app".into());
  }
  Ok(())
}

/// Save one occurrence (or a new event); returns its identifier.
pub fn save(s: EkSave) -> Result<String, String> {
  pooled(|| save_now(s))
}
fn save_now(s: EkSave) -> Result<String, String> {
  check(&s)?;
  unsafe {
    let store = open();
    let cal = store.calendarWithIdentifier(&ns(&s.calendar)).ok_or("That calendar is gone from this Mac")?;
    if !cal.allowsContentModifications() {
      return Err("That calendar is read-only in the Calendar app".into());
    }
    let ev = match (&s.ext, s.occ) {
      (Some(ext), Some(occ)) => occurrence(&store, ext, occ, &s.calendar).ok_or("That event is gone from the Calendar app")?,
      _ => EKEvent::eventWithEventStore(&store),
    };
    // Only what differs is written. Setting a field to what it already is isn't nothing to EventKit: writing the
    // place again throws away its map pin, and saving an untouched occurrence still cuts it out of its series.
    let is_new = s.ext.is_none() || s.occ.is_none();
    let end = if s.all_day { s.end - 1000.0 } else { s.end };
    let near = |a: Option<f64>, b: f64| a.is_some_and(|a| (a - b).abs() < 1000.0);
    let d_cal = is_new || ev.calendar().map(|c| c.calendarIdentifier().to_string()).as_deref() != Some(s.calendar.as_str());
    let d_title = is_new || title_of(&ev) != s.title;
    let d_all_day = is_new || ev.isAllDay() != s.all_day;
    let d_start = is_new || d_all_day || !near(start_of(&ev), s.start);
    let d_end = is_new || d_all_day || !near(end_of(&ev), end);
    let d_location = is_new || text(ev.location()) != s.location.clone().filter(|x| !x.is_empty());
    let d_notes = is_new || text(ev.notes()) != s.notes.clone().filter(|x| !x.is_empty());
    // (a link EventKit can't read leaves the event's link as it was, rather than clearing it)
    // (none sent: the event keeps its link, which may be one Worldline doesn't show — message:, maps:; "" clears it)
    let has_url = ev.URL().and_then(|u| u.absoluteString()).map(|x| x.to_string());
    let url = match s.url.as_deref() {
      None => None,
      Some("") => has_url.is_some().then_some(None),
      Some(u) => NSURL::URLWithString(&ns(u)).filter(|_| has_url.as_deref() != Some(u)).map(Some),
    };
    // (Worldline's reminders, written into the event: the Calendar app, and the iPhone through iCloud, remind you
    // even when Worldline isn't open)
    let alarms = s.alarms.as_ref().map(|mins| mins.iter().take(5).map(|m| -m * 60.0).collect::<Vec<f64>>()).filter(|want| {
      let mut have: Vec<f64> = ev.alarms().map(|a| a.to_vec().iter().map(|x| x.relativeOffset()).collect()).unwrap_or_default();
      let mut want = want.clone();
      have.sort_by(f64::total_cmp);
      want.sort_by(f64::total_cmp);
      is_new || have.len() != want.len() || have.iter().zip(&want).any(|(a, b)| (a - b).abs() > 1.0)
    });
    let content = d_cal || d_title || d_all_day || d_start || d_end || d_location || d_notes || url.is_some();
    if !is_new && content && invitation(&ev) {
      return Err(format!("“{}” wasn't changed: {INVITATION}", s.title));
    }
    if !content && alarms.is_none() {
      // nothing to write
      return ev.eventIdentifier().map(|i| i.to_string()).ok_or_else(|| "The Calendar app gave that event no identifier".into());
    }
    if d_cal {
      ev.setCalendar(Some(&cal));
    }
    if d_title {
      ev.setTitle(Some(&ns(&s.title)));
    }
    if d_all_day {
      ev.setAllDay(s.all_day);
    }
    if d_start || d_end {
      // (both, start first: EventKit keeps an event's length when only its start is set)
      ev.setStartDate(Some(&date(s.start)));
      ev.setEndDate(Some(&date(end)));
    }
    if d_location {
      ev.setLocation(s.location.as_deref().filter(|x| !x.is_empty()).map(ns).as_deref());
    }
    if d_notes {
      ev.setNotes(s.notes.as_deref().filter(|x| !x.is_empty()).map(ns).as_deref());
    }
    if let Some(u) = url {
      ev.setURL(u.as_deref());
    }
    if let Some(offsets) = alarms {
      let alarms: Vec<Retained<EKAlarm>> = offsets.iter().map(|o| EKAlarm::alarmWithRelativeOffset(*o)).collect();
      ev.setAlarms(Some(&NSArray::from_retained_slice(&alarms)));
    }
    if is_new {
      if let Some(r) = &s.rule {
        // (left unset, the Calendar app repeats it on this Mac's clock: a London series was an hour off in the weeks
        // when only one of the two places had changed its clocks. A name macOS doesn't know leaves it as it was)
        if let Some(z) = s.tz.as_deref().and_then(|z| NSTimeZone::timeZoneWithName(&ns(z))) {
          ev.setTimeZone(Some(&z));
        }
        ev.addRecurrenceRule(&rule(r));
      }
    }
    store.saveEvent_span_commit_error(&ev, EKSpan::ThisEvent, true).map_err(err)?;
    ev.eventIdentifier().map(|i| i.to_string()).ok_or_else(|| "Saved, but the Calendar app gave it no identifier".into())
  }
}

/// Delete one occurrence.
pub fn delete(ext: String, occ: f64, calendar: String) -> Result<(), String> {
  pooled(|| delete_now(ext, occ, calendar))
}
fn delete_now(ext: String, occ: f64, calendar: String) -> Result<(), String> {
  if !(occ == 0.0 || sane_time(occ)) {
    return Err("That event's time isn't valid".into());
  }
  unsafe {
    let store = open();
    if store.calendarWithIdentifier(&ns(&calendar)).is_some_and(|c| !c.allowsContentModifications()) {
      return Err("That calendar is read-only in the Calendar app".into());
    }
    match occurrence(&store, &ext, occ, &calendar) {
      Some(ev) if invitation(&ev) => Err(format!("“{}” wasn't deleted: {INVITATION}", title_of(&ev))),
      Some(ev) => store.removeEvent_span_commit_error(&ev, EKSpan::ThisEvent, true).map_err(err),
      None => Ok(()), // already gone
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  fn ev(start: f64, end: f64) -> EkSave {
    EkSave { ext: None, occ: None, calendar: "c".into(), title: "t".into(), start, end, all_day: false, location: None, notes: None, url: None, rule: None, tz: None, alarms: None }
  }
  // ---- Against the real Calendar app (ignored in the ordinary run). macOS only asks for the Calendars permission on
  // behalf of an app bundle that says why it wants it, so this test binary is run from inside one — scripts/calendar-selftest.sh
  // builds the bundle and starts it. It reads every calendar, then makes a test event and a test series in the default
  // calendar (June 2030), changes, moves and deletes them, and sweeps up anything of its own that's left.
  const TEST_TITLE: &str = "Worldline self-test (safe to delete)";
  const T0: f64 = 1906729200000.0; // 2030-06-03 15:00 UTC
  const HOUR: f64 = 3_600_000.0;
  const DAY: f64 = 86_400_000.0;

  struct Seen {
    title: String,
    start: f64,
    end: f64,
    location: Option<String>,
    alarms: usize,
    modified: Option<f64>,
  }
  fn look(ext: &str, occ: f64, cal: &str) -> Option<Seen> {
    pooled(|| unsafe {
      let store = open();
      occurrence(&store, ext, occ, cal).map(|e| Seen {
        title: title_of(&e),
        start: start_of(&e).unwrap_or(0.0),
        end: end_of(&e).unwrap_or(0.0),
        location: text(e.location()),
        alarms: e.alarms().map(|a| a.count()).unwrap_or(0),
        modified: e.lastModifiedDate().map(|d| ms(&d)),
      })
    })
  }
  /// The test's own events still in the Calendar app (whatever went wrong above): removed. Returns how many.
  fn sweep() -> usize {
    unsafe {
      let mut removed = 0;
      for _ in 0..3 {
        let n = pooled(|| {
          let store = open();
          let cals = store.calendarsForEntityType(EKEntityType::Event);
          let pred = store.predicateForEventsWithStartDate_endDate_calendars(&date(T0 - 10.0 * DAY), &date(T0 + 90.0 * DAY), Some(&cals));
          let mine: Vec<Retained<EKEvent>> = store.eventsMatchingPredicate(&pred).to_vec().into_iter().filter(|e| title_of(e).starts_with(TEST_TITLE)).collect();
          mine.iter().filter(|e| store.removeEvent_span_commit_error(e, EKSpan::ThisEvent, true).is_ok()).count()
        });
        if n == 0 {
          break;
        }
        removed += n;
        std::thread::sleep(std::time::Duration::from_millis(500));
      }
      removed
    }
  }
  /// What a store opened this instant sees (no waiting): how many calendars, and whether `cal` is one of them.
  fn raw_view(cal: &str) -> String {
    pooled(|| unsafe {
      let store = EKEventStore::new();
      format!("{} calendars, the test calendar {}", store.calendarsForEntityType(EKEntityType::Event).count(), if store.calendarWithIdentifier(&ns(cal)).is_some() { "there" } else { "missing" })
    })
  }
  /// A save or delete that failed: say what a new store sees over the next two seconds, then try once more.
  fn again<T>(what: &str, cal: &str, f: impl Fn() -> Result<T, String>) -> Result<T, String> {
    match f() {
      Ok(x) => Ok(x),
      Err(e) => {
        println!("  !!   {what} failed: {e}");
        for ms in [0u64, 500, 1000, 2000] {
          std::thread::sleep(std::time::Duration::from_millis(if ms == 0 { 0 } else { 500 }));
          println!("  !!   a store opened {ms} ms later sees: {}", raw_view(cal));
        }
        f()
      }
    }
  }

  fn roundtrip(fails: &mut Vec<String>) -> Result<(), String> {
    let mut check = |ok: bool, what: &str| {
      println!("  {} {what}", if ok { "ok  " } else { "FAIL" });
      if !ok {
        fails.push(what.to_string());
      }
    };
    let pause = || std::thread::sleep(std::time::Duration::from_millis(400));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as f64).unwrap_or(0.0);

    // -- reading: every calendar, every event from two months back to about a year ahead
    let cals = calendars();
    println!("calendars: {} ({} writable, {} without a name)", cals.len(), cals.iter().filter(|c| c.writable).count(), cals.iter().filter(|c| c.title.is_empty()).count());
    let ids: Vec<String> = cals.iter().map(|c| c.id.clone()).collect();
    let t = std::time::Instant::now();
    let evs = events(now - 60.0 * DAY, now + 400.0 * DAY, ids.clone());
    println!(
      "events in the window: {} ({} repeating, {} all-day, {} untitled), read in {} ms",
      evs.len(),
      evs.iter().filter(|e| e.recurring).count(),
      evs.iter().filter(|e| e.all_day).count(),
      evs.iter().filter(|e| e.title.is_empty()).count(),
      t.elapsed().as_millis()
    );
    check(evs.iter().all(|e| e.end >= e.start && sane_time(e.start)), "every event read has sane times");
    let invited = pooled(|| unsafe {
      let store = open();
      let all = find_calendars(&store, &ids);
      let pred = store.predicateForEventsWithStartDate_endDate_calendars(&date(now - 60.0 * DAY), &date(now + 400.0 * DAY), Some(&NSArray::from_retained_slice(&all)));
      store.eventsMatchingPredicate(&pred).to_vec().iter().filter(|e| invitation(e)).count()
    });
    println!("of those, invitations from someone else (left alone by Worldline from now on): {invited}");

    // -- writing: a test event in the default calendar
    let (cal, cal_title) = pooled(|| unsafe {
      let store = open();
      let c = store.defaultCalendarForNewEvents().filter(|c| c.allowsContentModifications()).ok_or("no writable default calendar")?;
      let t: Option<Retained<NSString>> = msg_send![&*c, title];
      Ok::<_, String>((c.calendarIdentifier().to_string(), t.map(|s| s.to_string()).unwrap_or_default()))
    })?;
    println!("test calendar: “{cal_title}”");
    let base = EkSave {
      ext: None,
      occ: None,
      calendar: cal.clone(),
      title: TEST_TITLE.into(),
      start: T0,
      end: T0 + HOUR,
      all_day: false,
      location: Some("Room 1210 (test)".into()),
      notes: Some("Made by Worldline's self-test; deleted again a moment later.".into()),
      url: None,
      rule: None, tz: None,
      alarms: Some(vec![30.0]),
    };
    println!("a single event:");
    let id = again("a save", &cal, || save(base.clone()))?;
    pause();
    let a = look(&id, 0.0, &cal).ok_or("the new event can't be found again")?;
    check(a.title == TEST_TITLE && a.start == T0 && a.end == T0 + HOUR, "made, with its title and times");
    check(a.location.as_deref() == Some("Room 1210 (test)") && a.alarms == 1, "…its place and its one reminder");
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let same = EkSave { ext: Some(id.clone()), occ: Some(0.0), ..base.clone() };
    check(again("a save", &cal, || save(same.clone()))? == id, "saved again unchanged: the same event");
    pause();
    let b = look(&id, 0.0, &cal).ok_or("gone after an unchanged save")?;
    check(b.modified == a.modified, "…and nothing was written (its last-modified time is untouched)");
    again("a save", &cal, || save(EkSave { title: format!("{TEST_TITLE} — moved"), start: T0 + 2.0 * DAY, end: T0 + 2.0 * DAY + HOUR, ..same.clone() }))?;
    pause();
    let c = look(&id, 0.0, &cal).ok_or("gone after being moved")?;
    check(c.title.ends_with("moved") && c.start == T0 + 2.0 * DAY && c.end == c.start + HOUR, "renamed and moved two days");
    check(c.location.as_deref() == Some("Room 1210 (test)") && c.alarms == 1, "…its place and reminder as they were");
    again("a save", &cal, || save(EkSave { title: format!("{TEST_TITLE} — moved"), start: T0 + 2.0 * DAY, end: T0 + 2.0 * DAY + HOUR, alarms: Some(vec![]), ..same.clone() }))?;
    pause();
    check(look(&id, 0.0, &cal).is_some_and(|x| x.alarms == 0), "reminder turned off");
    again("a delete", &cal, || delete(id.clone(), 0.0, cal.clone()))?;
    pause();
    check(look(&id, 0.0, &cal).is_none(), "deleted");
    check(again("a delete", &cal, || delete(id.clone(), 0.0, cal.clone())).is_ok(), "deleting it again is no error");

    // -- a weekly series of four, one occurrence moved five days
    println!("a weekly series:");
    let s0 = T0 + 7.0 * DAY;
    let rule = EkRule { freq: "weekly".into(), interval: 1, by_day: vec![], until: Some(s0 + 22.0 * DAY), nth: None, nths: vec![], by_month_day: vec![] };
    let sid = again("a save", &cal, || save(EkSave { start: s0, end: s0 + HOUR, rule: Some(rule.clone()), alarms: None, ..base.clone() }))?;
    pause();
    let mine = |cal: &str| -> Vec<EkEvent> { events(s0 - DAY, s0 + 60.0 * DAY, vec![cal.to_string()]).into_iter().filter(|e| e.title.starts_with(TEST_TITLE)).collect() };
    let occs = mine(&cal);
    check(occs.len() == 4 && occs.iter().all(|e| e.ext == sid && e.recurring), "made: four occurrences under one identifier");
    let o2 = s0 + 7.0 * DAY;
    let moved_to = o2 + 5.0 * DAY;
    let rid = again("a save", &cal, || save(EkSave { ext: Some(sid.clone()), occ: Some(o2), title: format!("{TEST_TITLE} — moved occurrence"), start: moved_to, end: moved_to + HOUR, alarms: None, ..base.clone() }))?;
    pause();
    let after = mine(&cal);
    let m = after.iter().find(|e| (e.start - moved_to).abs() < 1000.0).ok_or("the moved occurrence isn't where it was put")?;
    println!("  (the moved occurrence's identifier is {} the series'; the save returned {})", if m.ext == sid { "the same as" } else { "different from" }, if rid == sid { "the series' identifier" } else { "another one" });
    check(after.len() == 4 && (m.occ - o2).abs() < 1000.0, "second occurrence moved five days; it still answers to its own date");
    let (m_ext, m_occ) = (m.ext.clone(), m.occ);
    let found = look(&m_ext, m_occ, &cal);
    check(found.as_ref().is_some_and(|x| (x.start - moved_to).abs() < 1000.0), "the moved occurrence is found again, five days from its own date");
    again("a save", &cal, || save(EkSave { ext: Some(m_ext.clone()), occ: Some(m_occ), title: format!("{TEST_TITLE} — moved occurrence, edited"), start: moved_to, end: moved_to + HOUR, alarms: None, ..base.clone() }))?;
    pause();
    check(look(&m_ext, m_occ, &cal).is_some_and(|x| x.title.ends_with("edited")), "…and can be changed");
    again("a delete", &cal, || delete(m_ext.clone(), m_occ, cal.clone()))?;
    pause();
    let rest = mine(&cal);
    check(rest.len() == 3 && rest.iter().all(|e| (e.occ - o2).abs() > 1000.0), "…and deleted: three left, the others untouched");
    for e in &rest {
      again("a delete", &cal, || delete(e.ext.clone(), e.occ, cal.clone()))?;
    }
    pause();
    check(mine(&cal).is_empty(), "the rest deleted one by one: the series is gone");
    Ok(())
  }

  /// Only the clean-up, and a count of what is still there afterwards (0).
  #[test]
  #[ignore]
  fn real_calendar_sweep() {
    if status() != "full" {
      println!("RESULT: skipped — no access to the calendars");
      return;
    }
    println!("test events found and removed: {}", sweep());
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let left = sweep();
    println!("test events still there after that: {left}");
    println!("RESULT: {}", if left == 0 { "ok" } else { "FAILED" });
  }

  #[test]
  #[ignore]
  fn real_calendar_roundtrip() {
    let in_bundle = std::env::current_exe().map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/")).unwrap_or(false);
    let mut access = status();
    println!("calendar access: {access}");
    if access == "notDetermined" && in_bundle {
      access = request().unwrap_or_else(|e| e);
      println!("after asking: {access}");
    }
    if access != "full" {
      println!("RESULT: skipped — no access to the calendars (run it with scripts/calendar-selftest.sh, and allow it)");
      return;
    }
    println!("left over from an earlier run, removed first: {}", sweep());
    let mut fails = vec![];
    let done = roundtrip(&mut fails);
    println!("left behind by the test and removed at the end: {}", sweep());
    println!("times a store had to be opened again before it knew the calendars: {}", WAITS.load(std::sync::atomic::Ordering::Relaxed));
    // many calls in a row, as a big push makes them: each still sees the calendars
    let n = calendars().len();
    let steady = (0..60).all(|_| calendars().len() == n && n > 0);
    println!("  {} sixty more calls in a row each see all {n} calendars", if steady { "ok  " } else { "FAIL" });
    if !steady {
      fails.push("many calls in a row".into());
    }
    // the control, last (it uses the connections up for good): stores opened and never let go
    let mut held = vec![];
    let kept: Vec<usize> = (0..16)
      .map(|_| unsafe {
        let store = EKEventStore::new();
        let n = store.calendarsForEntityType(EKEntityType::Event).count();
        held.push(store);
        n
      })
      .collect();
    match kept.iter().position(|c| *c == 0) {
      Some(i) => println!("(control: opened without being let go, store number {} is the first to know no calendars)", i + 1),
      None => println!("(control: sixteen stores opened without being let go all knew the calendars)"),
    }
    match (&done, fails.is_empty()) {
      (Ok(()), true) => println!("RESULT: ok"),
      (Err(e), _) => println!("RESULT: FAILED — stopped at: {e} ({} checks failed before that)", fails.len()),
      (Ok(()), false) => println!("RESULT: FAILED — {}", fails.join("; ")),
    }
    assert!(done.is_ok() && fails.is_empty());
  }

  #[test]
  fn checks_what_it_is_asked_to_save() {
    assert!(check(&ev(1.7e12, 1.7e12 + 3.6e6)).is_ok());
    assert!(check(&ev(1.7e12, 1.6e12)).is_err()); // ends before it starts
    assert!(check(&ev(f64::INFINITY, 1.7e12)).is_err());
    assert!(check(&ev(1e16, 1e16)).is_err());
    let mut r = ev(1.7e12, 1.7e12 + 1.0);
    r.rule = Some(EkRule { freq: "weekly".into(), interval: 0, by_day: vec![9], until: None, nth: None, nths: vec![], by_month_day: vec![] });
    assert!(check(&r).is_err());
    r.rule = Some(EkRule { freq: "weekly".into(), interval: 2, by_day: vec![1, 9], until: Some(1.8e12), nth: None, nths: vec![], by_month_day: vec![] });
    assert!(check(&r).is_ok());
    let mut big = ev(1.7e12, 1.7e12);
    big.title = "x".repeat(20_000);
    assert!(check(&big).is_err());
  }
}
