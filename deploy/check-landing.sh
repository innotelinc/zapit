#!/bin/sh
# check-landing.sh — the public landing page has to be the build in this commit.
#
#   sh deploy/check-landing.sh [origin]
#
#   origin   default https://zapit.innotel.tech
#
# The landing is static: web/landing/Dockerfile copies index.html, unity-theme.css
# and unity-theme.js into nginx verbatim, so the expected bytes are the committed
# ones. This compares the served bytes with the file at HEAD, which is the only
# identity the landing has — it carries no version marker, and its ETag and
# Last-Modified change on every rebuild.
#
# Checking for one known-bad build only catches that build; this asserts the
# wanted one, so a landing from any other commit, a partial deploy, or a page
# that is not the landing at all fails.
#
#   0  the public landing is this commit's build
#   1  it is a different build, a partial one, or not the landing page
#   2  the origin never answered, or this checkout has no landing source
#
# The expectation is read from the git object rather than the working tree, so a
# CRLF checkout on Windows is compared with what the Linux build actually serves.
set -u

ORIGIN="${1:-https://zapit.innotel.tech}"
ORIGIN="${ORIGIN%/}"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_DIR=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

# The build the old compose stack on 192.168.1.22 still serves. Named only in the
# failure report, to send the reader to the right place; never an assertion.
OLD_MD5='5aa13930d59249b1eaa587bd14bc4ee7'

fail=0
ok()  { printf '  \033[32m✔\033[0m %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf '  \033[31m✘\033[0m %s\n' "$1"; }
sz()  { wc -c <"$1" 2>/dev/null | tr -d ' '; }
md5() { md5sum "$1" 2>/dev/null | cut -d' ' -f1; }

tmpd=$(mktemp -d 2>/dev/null) || tmpd="/tmp/check-landing.$$"
mkdir -p "$tmpd" 2>/dev/null || exit 2
trap 'rm -rf "$tmpd"' EXIT INT TERM HUP

# want <file> — the committed bytes of web/landing/<file> into $tmpd/want-<file>.
want() {
  _f=$1
  _out="$tmpd/want-$_f"
  if git -C "$REPO_DIR" rev-parse -q --verify HEAD >/dev/null 2>&1 &&
     git -C "$REPO_DIR" cat-file -e "HEAD:web/landing/$_f" 2>/dev/null; then
    git -C "$REPO_DIR" cat-file blob "HEAD:web/landing/$_f" >"$_out" 2>/dev/null
  else
    cat "$REPO_DIR/web/landing/$_f" >"$_out" 2>/dev/null
  fi
  [ -s "$_out" ]
}

# get <url> <file> — status on stdout, 000 when nothing answered; headers in <file>.h
get() {
  _code=$(curl -sS -L --max-time 20 -D "$2.h" -o "$2" -w '%{http_code}' "$1" 2>/dev/null) || _code=000
  printf '%s' "${_code:-000}"
}
hdr() { sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' "$1" 2>/dev/null | tr -d '"\r' | tail -1; }
lm()  { sed -n 's/^[Ll]ast-[Mm]odified: *//p' "$1" 2>/dev/null | tr -d '\r' | tail -1; }

for f in index.html unity-theme.css unity-theme.js; do
  if ! want "$f"; then
    printf '▶ %s/\n' "$ORIGIN" >&2
    printf '  no landing source at web/landing/%s in this checkout\n' "$f" >&2
    printf '  run it from a clone of the repo, at the commit being deployed\n' >&2
    exit 2
  fi
done

page="$tmpd/got-index.html"
code=$(get "$ORIGIN/" "$page")
printf '▶ %s/\n' "$ORIGIN"
if [ "$code" = 000 ]; then
  printf '  no answer at all — check DNS and the proxy host in front of it\n' >&2
  exit 2
fi
printf '  served   %s B  md5 %s\n' "$(sz "$page")" "$(md5 "$page")"
printf '  this commit %s B  md5 %s  (web/landing/index.html at HEAD)\n' \
  "$(sz "$tmpd/want-index.html")" "$(md5 "$tmpd/want-index.html")"
if [ -n "$(hdr "$page")" ]; then
  printf '  etag "%s"  last-modified %s\n' "$(hdr "$page")" "$(lm "$page")"
fi

[ "$code" = 200 ] && ok "GET / answered 200" || bad "GET / answered $code"

if grep -q '<title>[^<]*zapit' "$page" 2>/dev/null; then
  ok "the body is the landing page"
else
  bad "the body is not the landing page (no zapit <title>)"
fi

if cmp -s "$page" "$tmpd/want-index.html"; then
  ok "index.html is this commit's build"
else
  bad "index.html is a different build ($(sz "$page") B, md5 $(md5 "$page") ≠ $(sz "$tmpd/want-index.html") B, md5 $(md5 "$tmpd/want-index.html"))"
fi

for f in unity-theme.css unity-theme.js; do
  got="$tmpd/got-$f"
  acode=$(get "$ORIGIN/$f" "$got")
  if [ "$acode" = 200 ] && cmp -s "$got" "$tmpd/want-$f"; then
    ok "$f is this commit's build"
  else
    if [ "$acode" = 000 ]; then
      why="no answer"
    elif [ "$acode" != 200 ]; then
      why="HTTP $acode"
    else
      why="$(sz "$got") B, md5 $(md5 "$got") ≠ $(sz "$tmpd/want-$f") B, md5 $(md5 "$tmpd/want-$f")"
    fi
    bad "$f is not this commit's build ($why)"
  fi
done

[ "$fail" -eq 0 ] && { printf '\nthe public landing is the build in this commit\n'; exit 0; }
printf '\n%s failed\n' "$fail"

if [ "$(md5 "$page")" = "$OLD_MD5" ]; then
  cat <<'EOF'

the public origin is still answered by the old compose stack, not by Coolify:

  stale   192.168.1.22:8081   21,319 B   etag "6a9a1a31-5347"   2026-09-04
  wanted  192.168.1.85:18081  this commit's web/landing

on the NPM host (192.168.1.71):

  sh deploy/npm-who.sh zapit.innotel.tech      # exit 3 while two hosts claim the name
  # delete the duplicate forwarding to 192.168.1.22:8081, keep the .85:18081 one

DOMAINS, certificates and TLS do not change with that delete.
EOF
else
  cat <<'EOF'

the origin answers, but not with the landing in this commit. That is one of:

  - a deployment that has not picked up this commit yet (redeploy the landing
    in Coolify), or
  - a partial deploy, where index.html moved and an asset did not, or
  - another host answering the name; NPM decides that, and it lists the
    claimants:  sh deploy/npm-who.sh zapit.innotel.tech

the wanted bytes are web/landing/index.html, unity-theme.css and
unity-theme.js at HEAD, served verbatim by web/landing/Dockerfile.
EOF
fi
exit 1
