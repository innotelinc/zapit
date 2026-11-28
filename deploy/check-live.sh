#!/usr/bin/env bash
# check-live.sh — the two things the App Store build needs, asserted against the
# running deployment instead of assumed from the image.
#
#   bash deploy/check-live.sh https://zapp.innotel.tech [attempts] [delay]
#
# Both of these exist only where the service actually runs, so a green image
# build says nothing about them. `docker.yml` runs this after it publishes.
#
#   1. /privacy serves the policy. The App Store listing points at that URL, so
#      an SPA fallback (or a 404) there is a submission blocker, not a cosmetic
#      bug — a reviewer who taps Privacy Policy URL has to land on the policy.
#
#   2. /api/config answers capacitor://localhost. That is the WebView's origin
#      in the iOS build; zapit/server.js only echoes an origin named in
#      ZAPIT_CORS_ORIGINS. Without it the app still pairs (the WebSocket upgrade
#      is not origin-checked) but every /api/* call is refused, so there is no
#      QR to scan and no auth state on screen.
#
# Exits 1 if either is wrong, after up to `attempts` tries `delay` seconds apart.
set -uo pipefail

ORIGIN="${1:?usage: check-live.sh <origin> [attempts] [delay-seconds]}"
ATTEMPTS="${2:-3}"
DELAY="${3:-20}"
APP_ORIGIN='capacitor://localhost'

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf '  \033[32m✔\033[0m %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  \033[31m✘\033[0m %s\n' "$1"; }

check() {
  local body headers
  # 1. The policy, at the address the listing uses — and not the app shell,
  #    which is what an older image answers here.
  body="$(curl -fsS --max-time 20 "$ORIGIN/privacy" 2>/dev/null || true)"
  if grep -q 'Privacy Policy' <<<"$body" && ! grep -q 'id="modeTag"' <<<"$body"; then
    ok "/privacy serves the policy"
  else
    bad "/privacy does not serve the policy — the app shell or an error came back (pull the current image on the app host)"
  fi

  # 2. The app's origin, named by the server that is running now.
  headers="$(curl -fsS --max-time 20 -D- -o /dev/null -H "Origin: $APP_ORIGIN" "$ORIGIN/api/config" 2>/dev/null || true)"
  if grep -qi "^access-control-allow-origin: *$APP_ORIGIN" <<<"$headers"; then
    ok "/api/config allows $APP_ORIGIN"
  else
    bad "/api/config does not allow $APP_ORIGIN — ZAPIT_CORS_ORIGINS is missing that origin in this deployment"
  fi
}

for attempt in $(seq 1 "$ATTEMPTS"); do
  if [ "$attempt" -gt 1 ]; then
    printf '\n… retrying in %ss (%s/%s)\n' "$DELAY" "$attempt" "$ATTEMPTS"
    sleep "$DELAY"
  fi
  pass=0
  fail=0
  printf '▶ %s\n' "$ORIGIN"
  check
  [ "$fail" -eq 0 ] && break
done

printf '\n%s passed, %s failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
