#!/bin/bash
# Tries Worldline's Calendar-app code (src-tauri/src/eventkit.rs) against the real Calendar app on this Mac.
#
# macOS asks for the Calendars permission only on behalf of an app bundle that says why it wants it, so the Rust test
# binary is wrapped in a small one ("Worldline Calendar Test") and started from there. macOS shows its dialog once:
# choose "Allow Full Access". The test reads every calendar, then makes a test event and a test weekly series in your
# default calendar (June 2030, titled "Worldline self-test (safe to delete)"), changes, moves and deletes them, and
# removes anything of its own that is left. The permission is taken away again at the end.
#
#   bash scripts/calendar-selftest.sh        (needs cargo on the PATH: PATH=$HOME/.cargo/bin:$PATH)
#
# KEEP=1 leaves the bundle and its permission in place, and REUSE=1 runs the bundle already there (macOS ties the
# permission to the exact program, so a rebuilt one is asked about again). An argument names another of the tests:
# real_calendar_sweep only removes the test's own events.
set -euo pipefail
cd "$(dirname "$0")/.."
ID=io.github.bradenseefeldt.worldline.selftest
OUT="${SELFTEST_DIR:-$(mktemp -d)}"
TEST="${1:-real_calendar_roundtrip}"
app="$OUT/Worldline Calendar Test.app"
if [ "${REUSE:-}" != 1 ] || [ ! -x "$app/Contents/MacOS/selftest" ]; then
exe=$(cargo test --lib --manifest-path src-tauri/Cargo.toml --no-run 2>&1 | sed -n 's/.*Executable unittests src\/lib.rs (\(.*\))$/\1/p')
[ -x "$exe" ] || { echo "couldn't build the test program"; exit 1; }
rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$exe" "$app/Contents/MacOS/selftest"
cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>$ID</string>
  <key>CFBundleName</key><string>Worldline Calendar Test</string>
  <key>CFBundleExecutable</key><string>selftest</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>NSCalendarsFullAccessUsageDescription</key>
  <string>A one-off check of Worldline's Calendar code: it reads your calendars, adds a test event in June 2030 and deletes it again.</string>
  <key>NSCalendarsUsageDescription</key>
  <string>A one-off check of Worldline's Calendar code: it reads your calendars, adds a test event in June 2030 and deletes it again.</string>
</dict>
</plist>
PLIST
codesign --force -s - "$app" >/dev/null 2>&1
fi
: > "$OUT/selftest.out"
: > "$OUT/selftest.err"
echo "Starting — if macOS asks, choose Allow Full Access (it waits up to 10 minutes)…"
open -W -n --stdout "$OUT/selftest.out" --stderr "$OUT/selftest.err" "$app" --args --ignored --nocapture --exact "eventkit::tests::$TEST" || true
cat "$OUT/selftest.out"
if [ "${KEEP:-}" != 1 ]; then
  tccutil reset Calendar "$ID" >/dev/null 2>&1 || true
  rm -rf "$app"
fi
grep -q "^RESULT: ok" "$OUT/selftest.out"
