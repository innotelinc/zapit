#!/bin/sh
# npm-who.sh — which NPM proxy host actually answers for a domain?
#
# NPM will happily keep two proxy hosts with the same Domain Names entry. nginx
# includes /data/nginx/proxy_host/*.conf in filename order and serves the first
# matching server_name, so editing the higher-numbered host saves, reloads
# cleanly, and changes nothing publicly. This lists every host claiming the
# domain, in the order nginx really loads them, and says which one wins.
#
#   sh deploy/npm-who.sh zapp.innotel.tech             # on the NPM host
#   sh deploy/npm-who.sh zapp.innotel.tech npm-app     # name the container
#   sh deploy/npm-who.sh zapp.innotel.tech             # inside the container
#
# Read-only: it never edits, disables or deletes a proxy host.
#
# Exit: 0 one host claims the domain, 3 duplicates (one is shadowed),
#       1 nothing claims it, 2 usage or environment problem.
set -u

DOMAIN=${1:-}
case "$DOMAIN" in
  '') echo "usage: sh deploy/npm-who.sh <domain> [container]" >&2; exit 2 ;;
  *[!A-Za-z0-9.-]*) echo "not a domain: $DOMAIN" >&2; exit 2 ;;
esac

DATA=${NPM_DATA:-/data/nginx}
HOSTS="$DATA/proxy_host"

# Inside the container the files are local; on the host they are one docker exec
# away. NPM_DATA points the script at a copy, which is how it is tested.
if [ -d "$HOSTS" ]; then
  CONTAINER=
else
  CONTAINER=${2:-${NPM_CONTAINER:-}}
  if [ -z "$CONTAINER" ]; then
    CONTAINER=$(docker ps --format '{{.Names}} {{.Image}}' 2>/dev/null |
      awk 'tolower($0) ~ /nginx-proxy-manager/ { print $1; exit }')
  fi
  if [ -z "$CONTAINER" ]; then
    echo "cannot find the nginx-proxy-manager container; name it:" >&2
    echo "  sh deploy/npm-who.sh $DOMAIN <container>" >&2
    exit 2
  fi
fi

in_c() {
  if [ -n "$CONTAINER" ]; then docker exec "$CONTAINER" sh -c "$1"; else sh -c "$1"; fi
}

# Hosts whose server_name claims the domain. *.conf.disabled is included on
# purpose: a disabled duplicate still explains why the live one is overridden.
candidates=$(in_c "grep -lE 'server_name[^;]*[[:space:]]$DOMAIN([[:space:]]|;)' $HOSTS/*.conf* 2>/dev/null | sort -u" || true)
if [ -z "$candidates" ]; then
  echo "$DOMAIN: no proxy host claims it in $HOSTS" >&2
  exit 1
fi

# Include order as nginx loaded it, not as it looks on disk.
loaded=$(in_c "nginx -T 2>/dev/null | grep -oE 'proxy_host/[0-9]+\.conf[a-z.]*'" | awk '!seen[$0]++' || true)

live_md5=$(in_c "curl -s -m 5 -H 'Host: $DOMAIN' http://127.0.0.1/ | md5sum | cut -d' ' -f1" 2>/dev/null || true)
live_len=$(in_c "curl -s -m 5 -o /dev/null -w '%{size_download}' -H 'Host: $DOMAIN' http://127.0.0.1/" 2>/dev/null || true)

printf 'domain: %s\n' "$DOMAIN"
printf 'live through nginx (Host -> 127.0.0.1): %s bytes, md5 %s\n' "${live_len:-?}" "${live_md5:-?}"
echo

printf '%-2s %-24s %-7s %-24s %-8s %-15s %s\n' \
  '#' 'host file' 'loaded' 'forwards to' 'cert' 'body' 'verdict'

rank=0
winner=
for f in $candidates; do
  base=$(basename "$f")
  conf=$(in_c "cat $f" 2>/dev/null || true)

  srv=$(printf '%s\n' "$conf" | sed -n 's/^[[:space:]]*set[[:space:]][[:space:]]*\$server[[:space:]][[:space:]]*"\([^"]*\)".*/\1/p' | head -1)
  prt=$(printf '%s\n' "$conf" | sed -n 's/^[[:space:]]*set[[:space:]][[:space:]]*\$port[[:space:]][[:space:]]*"\?\([0-9][0-9]*\)"\?.*/\1/p' | head -1)
  if [ -z "$srv" ]; then
    # hand-written hosts carry a literal proxy_pass instead of the variables
    pp=$(printf '%s\n' "$conf" | sed -n 's/.*proxy_pass[[:space:]][[:space:]]*http[s]*:\/\/\([^;/]*\).*/\1/p' | head -1)
    case "$pp" in
      *:*) srv=${pp%:*}; prt=${pp##*:} ;;
      *) srv=$pp ;;
    esac
  fi
  cert=$(printf '%s\n' "$conf" | grep -m1 'ssl_certificate ' | grep -oE 'npm-[0-9]+' | head -1)

  is_loaded=no
  printf '%s\n' "$loaded" | grep -qx "proxy_host/$base" && is_loaded=yes

  if [ "$is_loaded" = yes ]; then
    rank=$((rank + 1))
    num=$rank
    if [ "$rank" -eq 1 ]; then
      verdict='SERVES (first match)'
      winner="$base -> ${srv:-?}:${prt:-?}"
    else
      verdict='shadowed'
    fi
    body_len=$(in_c "curl -s -m 5 -o /dev/null -w '%{size_download}' -H 'Host: $DOMAIN' http://${srv:-127.0.0.1}:${prt:-80}/" 2>/dev/null || true)
    body_md5=$(in_c "curl -s -m 5 -H 'Host: $DOMAIN' http://${srv:-127.0.0.1}:${prt:-80}/ | md5sum | cut -d' ' -f1" 2>/dev/null || true)
    if [ -n "$body_md5" ] && [ "$body_md5" = "$live_md5" ]; then
      body="${body_len:-?}B same"
    else
      body="${body_len:-?}B differs"
    fi
  else
    verdict='not loaded'
    num=-
    body='-'
  fi

  printf '%-2s %-24s %-7s %-24s %-8s %-15s %s\n' \
    "$num" "$base" "$is_loaded" "${srv:-?}:${prt:-?}" "${cert:--}" "$body" "$verdict"
done

echo
[ -n "$winner" ] && echo "answering: $winner"
if [ "$rank" -gt 1 ]; then
  echo
  echo "$rank hosts are loaded for $DOMAIN; nginx serves the first and ignores the rest."
  echo "Keep the one pointing at the host you want, delete the others (the id is the"
  echo "number in the host file name):"
  echo "  curl -s -X DELETE \"\$NPM/api/nginx/proxy-hosts/<id>\" -H \"Authorization: Bearer \$TOKEN\""
  exit 3
fi
exit 0
