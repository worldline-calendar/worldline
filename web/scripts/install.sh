#!/bin/sh
# Install (or update) Worldline, the Mac app, from the newest published release:
#   curl -fsSL https://worldline-calendar.github.io/worldline/install.sh | sh
# It downloads Worldline.dmg, copies Worldline.app into /Applications (or ~/Applications if that isn't writable), and
# opens it. Files downloaded by Terminal aren't flagged by macOS, so there's no "Open Anyway" step. A Worldline
# already there is moved to the Trash (never deleted). Published on GitHub Pages by vite.guest.config.ts.
#
# Everything is inside main(), called on the last line: if the download of this script is cut short, nothing runs.
set -eu

main() {
  url="${WORLDLINE_DMG:-https://github.com/worldline-calendar/worldline/releases/latest/download/Worldline.dmg}" # (override: testing)

  if [ "$(uname -s)" != "Darwin" ]; then
    echo "Worldline's app is for macOS. On an iPhone, open https://worldline-calendar.github.io/worldline/app/ in Safari."
    exit 1
  fi
  if pgrep -f "/Worldline.app/Contents/MacOS/" >/dev/null 2>&1; then
    echo "Worldline is open. Quit it first (Worldline → Quit, or ⌘Q), then run this again."
    exit 1
  fi

  dest="${WORLDLINE_DEST:-/Applications}"
  [ -w "$dest" ] || { dest="$HOME/Applications"; mkdir -p "$dest"; }
  tmp=$(mktemp -d)
  trap 'hdiutil detach -quiet "$tmp/mnt" 2>/dev/null || true; rm -rf "$tmp" "$dest/Worldline.app.new"' EXIT INT TERM

  echo "Downloading Worldline…"
  curl -fL --progress-bar -o "$tmp/Worldline.dmg" "$url"
  # The release publishes the disk image's SHA-256 beside it: a download that was cut short, damaged or swapped on the
  # way doesn't get installed. A release from before this check has none, and the server says so plainly (404): said,
  # and carried on. Any other failure to fetch it (no answer, an error page) stops the install — "couldn't check" is
  # not "checked". (With WORLDLINE_DMG set, for testing, a missing checksum is let through as well.)
  # This is a check against damage, not a signature: it comes from the same place as the image. The app's own
  # updater verifies a signature.
  if code=$(curl -fsL -o "$tmp/Worldline.dmg.sha256" -w '%{http_code}' "$url.sha256" 2>/dev/null); then
    want=$(awk 'NR==1 {print tolower($1)}' "$tmp/Worldline.dmg.sha256")
    have=$(shasum -a 256 "$tmp/Worldline.dmg" | awk '{print tolower($1)}')
    case "$want" in
      ????????????????????????????????????????????????????????????????) ;;
      *) echo "The published checksum can't be read — nothing was installed. Try again later."; exit 1 ;;
    esac
    if [ "$want" != "$have" ]; then
      echo "The download doesn't match its published checksum — nothing was installed. Try again."
      exit 1
    fi
  elif [ "$code" = "404" ] || [ -n "${WORLDLINE_DMG:-}" ]; then
    echo "(This release has no published checksum; the download wasn't checked.)"
  else
    echo "The download's checksum couldn't be fetched, so the download couldn't be checked — nothing was installed. Try again."
    exit 1
  fi
  hdiutil attach -quiet -nobrowse -readonly -mountpoint "$tmp/mnt" "$tmp/Worldline.dmg"
  [ -d "$tmp/mnt/Worldline.app" ] || { echo "The download doesn't contain Worldline.app — try again later."; exit 1; }

  ditto "$tmp/mnt/Worldline.app" "$dest/Worldline.app.new"
  if [ -e "$dest/Worldline.app" ]; then
    old="$HOME/.Trash/Worldline $(date +%Y-%m-%d\ %H.%M.%S).app"
    mv "$dest/Worldline.app" "$old"
    echo "The previous Worldline.app is in the Trash."
  fi
  mv "$dest/Worldline.app.new" "$dest/Worldline.app"

  echo "Installed in $dest. Opening Worldline…"
  open "$dest/Worldline.app"
}

main "$@"
