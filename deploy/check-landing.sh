#!/bin/sh
# check-landing.sh — fails while the public landing page is still the 2026-09-04
# build served by the old compose stack on 192.168.1.22.
#
#   sh deploy/check-landing.sh [origin]
#
#   origin   default https://zapit.innotel.tech
#
# The landing page carries no version marker, so the body is the only evidence of
# which build is public. NPM forwards the domain to the old stack on `.22:8081`
# while the current landing runs in Coolify on `.85:18081`, and both serve the same
# <title> — a byte comparison is the whole check. The build cannot be identified
# from its headers, so the stale fingerprint is recorded here.
#
#   0  the public page is not the stale build
#   1  still the 2026-09-04 build, or not the landing page at all
#   2  the origin never answered (DNS or proxy, not a stale build)
#
# LANDING_EXPECT_MD5=<md5> also requires that exact body, for pinning a release:
#
#   LANDING_EXPECT_MD5="$(curl -s http://192.168.1.85:18081/ | md5sum | cut -d' ' -f1)" \
#     sh deploy/check-landing.sh
set -u

ORIGIN="${1:-https://zapit.innotel.tech}"
ORIGIN="${ORIGIN%/}"
STALE_MD5='5aa13930d59249b1eaa587bd14bc4ee7'
STALE_ETAG='6a9a1a31-5347'
STALE_SIZE=21319
EXPECT_MD5="${LANDING_EXPECT_MD5:-}"

fail=0
ok()  { printf '  \033[32m✔\033[0m %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  \033[31m✘\033[0m %s\n' "$1"; }

tmp=$(mktemp 2>/dev/null) || tmp="/tmp/check-landing.$$"
trap 'rm -f "$tmp" "$tmp.h"' EXIT INT TERM HUP

# curl's own status is kept: 000 has to stay distinguishable from "answered 404".
code=$(curl -sS -L --max-time 20 -D "$tmp.h" -o "$tmp" -w '%{http_code}' "$ORIGIN/" 2>/dev/null) || code=000
code=${code:-000}

if [ "$code" = 000 ]; then
  printf '▶ %s/\n' "$ORIGIN"
  printf '  no answer at all — check DNS and the proxy host in front of it\n' >&2
  exit 2
fi

size=$(wc -c <"$tmp" 2>/dev/null | tr -d ' ')
md5=$(md5sum "$tmp" 2>/dev/null | cut -d' ' -f1)
etag=$(sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' "$tmp.h" 2>/dev/null | tr -d '"\r' | tail -1)
modified=$(sed -n 's/^[Ll]ast-[Mm]odified: *//p' "$tmp.h" 2>/dev/null | tr -d '\r' | tail -1)

printf '▶ %s/\n' "$ORIGIN"
printf '  %s bytes, md5 %s\n' "${size:-?}" "${md5:-?}"
[ -n "$etag" ] && printf '  etag "%s"\n' "$etag"
[ -n "$modified" ] && printf '  last-modified %s\n' "$modified"

[ "$code" = 200 ] && ok "GET / answered 200" || bad "GET / answered $code"

# An upstream that answers with something else entirely (an error page, the app
# shell) is a different failure from a stale landing and is worth naming.
if grep -q '<title>[^<]*zapit' "$tmp" 2>/dev/null; then
  ok "the body is the landing page"
else
  bad "the body is not the landing page (no zapit <title>)"
fi

stale=0
[ "$md5" = "$STALE_MD5" ] && stale=1
[ "$etag" = "$STALE_ETAG" ] && stale=1
if [ "$stale" -eq 1 ]; then
  bad "still the 2026-09-04 build (etag \"$STALE_ETAG\", $STALE_SIZE bytes)"
else
  ok "not the 2026-09-04 build"
fi

if [ -n "$EXPECT_MD5" ]; then
  if [ "$md5" = "$EXPECT_MD5" ]; then
    ok "body matches LANDING_EXPECT_MD5"
  else
    bad "body does not match LANDING_EXPECT_MD5=$EXPECT_MD5"
  fi
fi

[ "$fail" -eq 0 ] && exit 0

printf '\n%s failed\n' "$fail"
if [ "$stale" -eq 1 ]; then
  cat <<'EOF'

the public origin is still answered by the old compose stack, not by Coolify:

  stale   192.168.1.22:8081   21,319 B   etag "6a9a1a31-5347"   2026-09-04
  wanted  192.168.1.85:18081  24,099 B   etag "6b0dcc63-5e23"   2026-11-30

on the NPM host (192.168.1.71):

  sh deploy/npm-who.sh zapit.innotel.tech      # exit 3 while two hosts claim the name
  # delete the duplicate forwarding to 192.168.1.22:8081, keep the .85:18081 one

DOMAINS, certificates and TLS do not change with that delete.
EOF
else
  printf '\nthe origin answers, but not with the landing page.\n'
  printf 'check the forward host and port in NPM before trusting the response:\n'
  printf '  sh deploy/npm-who.sh zapit.innotel.tech\n'
fi
exit 1
