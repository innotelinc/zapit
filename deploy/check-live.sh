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
# The two failures mean different things, and the report says which one it is:
# an origin that answers but serves the app shell at /privacy is a host running
# an older image (pull it), while an origin that never answers is a network or
# proxy problem that no pull will fix. Exit 2 marks the unreachable case.
set -uo pipefail

ORIGIN="${1:?usage: check-live.sh <origin> [attempts] [delay-seconds]}"
ATTEMPTS="${2:-3}"
DELAY="${3:-20}"
APP_ORIGIN='capacitor://localhost'

pass=0
fail=0
reachable=0
privacy_code=""
config_code=""
ok()  { pass=$((pass + 1)); printf '  \033[32m✔\033[0m %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  \033[31m✘\033[0m %s\n' "$1"; }

# curl's own exit status is kept, so "no answer" can be told from "answered 500":
# --write-out still prints 000 when the transfer fails, but a failed DNS lookup
# or refused connection also has to be visible as a failed probe.
probe() {
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$1" 2>/dev/null)" || code=000
  printf '%s' "${code:-000}"
}

check() {
  local body headers
  # 1. The policy, at the address the listing uses — and not the app shell,
  #    which is what an older image answers here.
  privacy_code="$(probe "$ORIGIN/privacy")"
  body="$(curl -fsS --max-time 20 "$ORIGIN/privacy" 2>/dev/null || true)"
  if grep -q 'Privacy Policy' <<<"$body" && ! grep -q 'id="modeTag"' <<<"$body"; then
    ok "/privacy serves the policy"
  else
    bad "/privacy does not serve the policy (HTTP $privacy_code; the app shell or an error came back)"
  fi

  # 2. The app's origin, named by the server that is running now.
  config_code="$(probe "$ORIGIN/api/config")"
  headers="$(curl -fsS --max-time 20 -D- -o /dev/null -H "Origin: $APP_ORIGIN" "$ORIGIN/api/config" 2>/dev/null || true)"
  if grep -qi "^access-control-allow-origin: *$APP_ORIGIN" <<<"$headers"; then
    ok "/api/config allows $APP_ORIGIN"
  else
    bad "/api/config does not allow $APP_ORIGIN (HTTP $config_code; ZAPIT_CORS_ORIGINS is missing that origin in this deployment)"
  fi

  # Reachability is its own question: a host that never answers cannot be fixed
  # by pulling a newer image, and saying "stale" there would send someone to the
  # wrong place.
  health="$(probe "$ORIGIN/healthz")"
  case "$health" in
    000|"") ;;
    *) reachable=1 ;;
  esac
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
[ "$fail" -eq 0 ] && exit 0

if [ "$reachable" -eq 1 ]; then
  printf '\nthe origin answers, so the host is up and running an older build than this commit:\n'
  printf '  /privacy returned HTTP %s and /api/config HTTP %s\n' "${privacy_code:-?}" "${config_code:-?}"
  printf '  the image there predates the /privacy route and the App Store origin\n'
  printf 'deploy the current build on the app host:\n'
  printf '  bash deploy/redeploy.sh --origin %s\n' "$ORIGIN"
  exit 1
fi

printf '\nthe origin never answered, so this is not a stale image:\n'
printf '  /privacy and /healthz both failed to connect (no HTTP status at all)\n'
printf 'check DNS and the proxy host in front of it before pulling anything\n'
exit 2
