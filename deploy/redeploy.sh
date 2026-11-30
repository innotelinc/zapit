#!/usr/bin/env bash
# Redeploy ZapIt from the published image, on the host that owns the container.
#
# The app runs from ghcr.io/innotelinc/zapit:${ZAPIT_TAG:-latest}, so a deploy is
# a pull and a recreate: no repository checkout is needed on the host. The
# zapit-data volume is never removed, so pairing state survives the redeploy.
#
#   bash deploy/redeploy.sh                # deploy :main (the newest published build)
#   bash deploy/redeploy.sh --tag 1.5.0    # deploy a release instead
#   bash deploy/redeploy.sh --dir /srv/zapit/deploy   # compose file lives elsewhere
#   bash deploy/redeploy.sh --check-only   # change nothing; just run the checks
#   bash deploy/redeploy.sh --check-only --origin https://zapp.innotel.tech
#
# Run it from the repository root, or copy the file beside docker-compose.prod.yml
# on the app host and run `bash redeploy.sh`. It is not given an executable bit
# here, so invoke it through bash rather than `./`.
#
# Why :main and not the default `latest`: `.github/workflows/docker.yml` tags a
# push to main as :main and :sha-<short>, and only moves :latest when a v*.*.*
# release tag is pushed. So `latest` is the newest *release*, which can be well
# behind main — a bare `docker compose pull` before this script existed would
# pull that older image and call it a deploy.
#
# In this repository it lives at deploy/redeploy.sh, beside the compose file it
# deploys and beside deploy/check-live.sh, whose two assertions its last step
# repeats against the container, and against a public URL given with --origin.
#
# Needs docker with the compose plugin, and the stack's docker-compose.prod.yml
# (with its .env beside it). Run it on the app host.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE="docker-compose.prod.yml"
SERVICE="zapit"
TAG="main"
WANT=60   # health polls, two seconds apart
ORIGIN=""
CHECK_ONLY=0
APP_ORIGIN='capacitor://localhost'

usage() {
  cat >&2 <<'USAGE'
usage: redeploy.sh [--tag <release>] [--dir <compose-dir>] [--timeout <polls>]
                   [--origin <url>] [--check-only]

  --tag         value for ZAPIT_TAG (default: main — the newest published build)
  --dir         directory holding docker-compose.prod.yml (default: this script's)
  --timeout     health polls before giving up, two seconds each (default: 60)
  --origin      also check this public URL, not just the container's own port
  --check-only  run the checks and exit; pull and recreate nothing
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:?--tag needs a value}"; shift 2 ;;
    --dir) DIR="${2:?--dir needs a value}"; shift 2 ;;
    --timeout) WANT="${2:?--timeout needs a value}"; shift 2 ;;
    --origin) ORIGIN="${2:?--origin needs a value}"; shift 2 ;;
    --check-only) CHECK_ONLY=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

# The two things the App Store build needs from a *running* deployment, the same
# assertions as deploy/check-live.sh in the repository. A green image build says
# nothing about either, which is why docker.yml runs them after it publishes.
check() {
  local origin="$1" fail=0 body headers
  echo "▶ $origin"

  body="$(curl -fsS --max-time 20 "$origin/privacy" 2>/dev/null || true)"
  if grep -q 'Privacy Policy' <<<"$body" && ! grep -q 'id="modeTag"' <<<"$body"; then
    echo "  ok   /privacy serves the policy"
  else
    echo "  FAIL /privacy does not serve the policy — the app shell or an error came back" >&2
    echo "       (the running image predates the /privacy route: pull a newer tag)" >&2
    fail=1
  fi

  headers="$(curl -fsS --max-time 20 -D- -o /dev/null -H "Origin: $APP_ORIGIN" "$origin/api/config" 2>/dev/null || true)"
  if grep -qi "^access-control-allow-origin: *$APP_ORIGIN" <<<"$headers"; then
    echo "  ok   /api/config allows $APP_ORIGIN"
  else
    echo "  FAIL /api/config does not allow $APP_ORIGIN" >&2
    echo "       (the container's ZAPIT_CORS_ORIGINS lacks that origin: set" >&2
    echo "        ZAPIT_CORS_ORIGINS=capacitor://localhost in .env beside the" >&2
    echo "        compose file, and make sure this compose file still passes it" >&2
    echo "        to the service, then re-run this script)" >&2
    fail=1
  fi

  return "$fail"
}

if [ "$CHECK_ONLY" -eq 1 ]; then
  [ -n "$ORIGIN" ] || ORIGIN="http://127.0.0.1:5150"
  check "$ORIGIN"
  exit $?
fi

cd "$DIR"
[ -f "$COMPOSE" ] || { echo "no $COMPOSE in $DIR" >&2; exit 2; }
command -v docker >/dev/null || { echo "docker is not on PATH" >&2; exit 2; }

# Fail before touching a running container if the file and its .env disagree.
docker compose -f "$COMPOSE" config -q || { echo "compose file does not validate" >&2; exit 2; }

# A compose file older than the App Store support in the repository has no
# ZAPIT_CORS_ORIGINS line for the service, and no tag will add one.
if ! docker compose -f "$COMPOSE" config | grep -q 'ZAPIT_CORS_ORIGINS'; then
  echo "warning: $COMPOSE passes no ZAPIT_CORS_ORIGINS to $SERVICE." >&2
  echo "         The iOS build's API calls will be refused after this deploy." >&2
  echo "         Update the compose file (deploy/docker-compose.prod.yml in the repo)." >&2
fi

PREVIOUS_ID="$(docker inspect -f '{{.Image}}' "$SERVICE" 2>/dev/null || true)"
ROLLBACK_TAG="rollback-$(date +%Y%m%d%H%M%S)"
echo "running image: ${PREVIOUS_ID:-none (first deploy)}"

export ZAPIT_TAG="$TAG"
echo "deploying ghcr.io/innotelinc/zapit:$TAG"

docker compose -f "$COMPOSE" pull "$SERVICE"
docker compose -f "$COMPOSE" up -d "$SERVICE"

echo "waiting for the container's health check"
for _ in $(seq 1 "$WANT"); do
  STATUS="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$SERVICE" 2>/dev/null || echo missing)"
  case "$STATUS" in
    healthy)
      echo "healthy: $(docker inspect -f '{{.Config.Image}} since {{.State.StartedAt}}' "$SERVICE")"
      break
      ;;
    unhealthy|exited|dead)
      echo "$SERVICE is $STATUS" >&2
      break
      ;;
  esac
  sleep 2
done

if [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$SERVICE" 2>/dev/null || echo missing)" != healthy ]; then
  echo "::error::$SERVICE did not become healthy" >&2
  docker compose -f "$COMPOSE" logs --tail 40 "$SERVICE" >&2 || true
  if [ -n "$PREVIOUS_ID" ]; then
    cat >&2 <<ROLLBACK
rollback to the image that was running before this deploy:
  docker tag $PREVIOUS_ID ghcr.io/innotelinc/zapit:$ROLLBACK_TAG
  ZAPIT_TAG=$ROLLBACK_TAG docker compose -f $COMPOSE up -d $SERVICE
ROLLBACK
  fi
  exit 1
fi

# The container is up. Now say whether the deployment is actually good: health
# only means the process answers, and both of these have failed on a running
# deployment before.
echo
RC=0
check "http://127.0.0.1:5150" || RC=1
if [ -n "$ORIGIN" ]; then
  echo
  check "$ORIGIN" || RC=1
fi

if [ "$RC" -ne 0 ]; then
  if [ -n "$PREVIOUS_ID" ]; then
    cat >&2 <<ROLLBACK

the container is healthy but the deployment does not pass the App Store checks.
to go back to the image that was running before:
  docker tag $PREVIOUS_ID ghcr.io/innotelinc/zapit:$ROLLBACK_TAG
  ZAPIT_TAG=$ROLLBACK_TAG docker compose -f $COMPOSE up -d $SERVICE
ROLLBACK
  fi
  exit 1
fi

echo
echo "deployed ghcr.io/innotelinc/zapit:$TAG and both App Store checks pass"
