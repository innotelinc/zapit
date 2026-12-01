# Deploy topology (verified 2026-12-01)

The rest of this directory describes the Docker Compose stack. What actually
runs today is a **Coolify project on `192.168.1.85`**. `zapp.innotel.tech` was cut
over to it on 2026-11-30 and `zapit.innotel.tech` on 2026-12-01, so both public
names are now answered by the `zapit` and `zapit-landing` applications on `.85`.
This page records what is where, because `deploy/README.md` alone will lead you
to the wrong host.

## Where each piece runs

| Piece | Host | Notes |
| --- | --- | --- |
| Coolify | `192.168.1.85` | its built-in `localhost` server; project `zapit`, environment `production` |
| `zapit` application | `192.168.1.85:5150` | image `ghcr.io/innotelinc/zapit:main`, volume `zapit-data` on `/data` |
| `zapit-landing` application | `192.168.1.85:18081` | Dockerfile `web/landing/Dockerfile`; host ports 8080 and 8081 on `.85` belong to services Coolify does not manage |
| Old compose stack | `192.168.1.22` | **removed 2026-12-01**: `docker compose down` deleted `zapit` and `zapit-landing` and the `deploy_default` network, and `8081`/`5150` on that box answer nothing. The compose file, `.env` and the empty `deploy_zapit-data` volume remain; both images are gone — see step 3 |
| Termix + guacd | `192.168.1.22` | that box's other compose project, untouched by the cutover: `termix` on **8080** (3,498 bytes) and `guacd` on **4822**. `8080` there is a web terminal, not zapit; `terminal.innotel.us` is served from it |
| NPM | `192.168.1.71` | admin UI `http://192.168.1.71:81`; `zapp.innotel.tech` forwards to `.85:5150`, `zapit.innotel.tech` to `.85:18081`. This box held `192.168.1.46` until 2026-12-01; that address answers nothing now, so an old bookmark or runbook entry just times out |

## What NPM forwards today

| Domain | Forward host | Port | State |
| --- | --- | ---: | --- |
| `zapp.innotel.tech` | `192.168.1.85` | `5150` | cut over 2026-11-30 |
| `zapit.innotel.tech` | `192.168.1.85` | `18081` | cut over 2026-12-01 |

## Consequences

- `https://zapp.innotel.tech` is served by `.85` as of 2026-11-30. Until then it
  was answered by `.22` even though `.85` was deployed and healthy, because a
  duplicate proxy host shadowed the correct one — see
  [the 174/436 case](#the-case-that-bit-us-174-shadowing-436). That is the failure
  mode to rule out first when a deploy changes nothing publicly.
- `localhost` in the Coolify UI means the Docker host Coolify runs on, which is
  `.85`. Coolify's server list has no entry for `.22`, so nothing deployed
  through Coolify lands on the box that serves the public domains.
- Freeing a port on `.22` frees nothing on `.85`, and vice versa. The landing
  app needed `18081` because `8080` and `8081` were already taken on `.85`.

## Cutover runbook: make the Coolify deployment the public one

Order matters, and this is the record of how both names were moved. Until
2026-12-01 `zapit.innotel.tech` was still answered by `.22`, so stopping that
stack **before** the landing was repointed would have taken the landing down.
Repoint the proxy, verify, then decommission. All three steps have since been
carried out, the last on 2026-12-01.

### 0. Pre-flight

```bash
curl -s https://zapp.innotel.tech/api/config    # a "version" field means the old box is still answering
```

In Coolify (project `zapit`, environment `production`) both `zapit` and
`zapit-landing` should read `running:healthy`, and `zapit` should be on image tag
`main`.

### 1. Repoint NPM (`192.168.1.71:81` -> Hosts -> Proxy Hosts)

| Domain | Scheme | Forward host | Port | WebSockets |
| --- | --- | --- | ---: | --- |
| `zapp.innotel.tech` | `http` | `192.168.1.85` | `5150` | **on** |
| `zapit.innotel.tech` | `http` | `192.168.1.85` | `18081` | off |

Change the forward host and port only. Domains, certificates, Block Common
Exploits and Force SSL stay as they are; TLS does not change. WebSockets must
stay on for `zapp` (the transfer is a WebSocket upgrade) and off for the static
landing page.

### 2. Verify before touching `.22`

```bash
curl -s https://zapp.innotel.tech/api/config          # no "version" field = new build
curl -s https://zapp.innotel.tech/privacy | grep -c 'Privacy Policy'        # 1
curl -s https://zapit.innotel.tech/ | grep -o '<title>[^<]*'                # zapit — Zap Files Between Devices
curl -s -D- -o /dev/null -H 'Origin: capacitor://localhost' \
  https://zapp.innotel.tech/api/config | grep -i access-control-allow-origin  # capacitor://localhost
bash deploy/check-live.sh https://zapp.innotel.tech      # both checks green, exit 0
bash deploy/check-landing.sh https://zapit.innotel.tech # fails unless it is this commit's build
```

If anything still shows the old build, NPM is not pointing where you think it
is. Fix that before decommissioning anything.

### 3. Decommission the old stack on `192.168.1.22`

Done on 2026-12-01, only after step 2 passed. That machine runs two compose
projects, and only the first one is this app:

| Project | Config file | Services | Ports |
| --- | --- | --- | --- |
| `deploy` | `/usr/src/prod/zapit/deploy/docker-compose.prod.yml` | `zapit`, `zapit-landing` | `5150`, `8081` |
| `src` | `/usr/src/docker-compose.yaml` | `termix`, `guacd` | `8080`, `4822` |

`src` is the web terminal published as `terminal.innotel.us`. It is a different
deployment on the same box and has to keep running; running `down` from the wrong
directory is how it would be stopped by accident.

```bash
ssh root@192.168.1.22

# what is there: names, images, published ports
docker ps -a --format '{{.Names}}\t{{.Image}}\t{{.Ports}}' | grep -i zapit

# stop and remove the containers; the named volume and its data survive
cd /usr/src/prod/zapit/deploy              # where docker-compose.prod.yml lives
docker compose -f docker-compose.prod.yml down

# no compose file to hand? stop and remove by container name instead
docker stop zapit zapit-landing && docker rm zapit zapit-landing

# optional: drop the images too
docker images --format '{{.Repository}}:{{.Tag}}' | grep -i zapit | xargs -r docker rmi

# only if the admin state should go as well — this is the destructive one
# docker volume rm deploy_zapit-data
```

The `down` ran from `/usr/src/prod/zapit/deploy` and exited 0. It stopped and
removed `zapit` and `zapit-landing` and the `deploy_default` network; `8081` and
`5150` on that box answer nothing now, and `docker compose ls` there lists only
`src`. The two images were dropped as well, so `zapit:local` and
`zapit-landing:local` are no longer on disk. `termix` and `guacd` were not
touched.

`docker compose down` removes containers and the default network but **keeps
named volumes**, so `zapit-data` stays on disk for a rollback or a move. Adding
`-v`, or running the `docker volume rm` line, deletes it. One zapit volume is
left: `deploy_zapit-data`, created 2026-11-28, and it is **empty** (4 KB, no
files). Nothing is persisted in it, so keeping it preserves nothing and the admin
state comes back from `ADMIN_PASSWORD` in `.env` rather than from the volume. A
stale `zapit_zapit-data` volume and a `zapit_default` network from an earlier
project directory were removed on 2026-12-01.

### 4. After the switch

- Both public domains are served by Coolify on `.85`; `.22` has no role for this
  app any more, and its zapit stack is gone (step 3). The box itself still serves
  `terminal.innotel.us` from the unrelated `src` project.
- Future deploys are Coolify deploys. `deploy/redeploy.sh` targets the compose
  stack and is no longer the deploy path for the public site.
- Rotate the `.22` root password if it has ever been shared in chat or shell
  history.

### Rollback

While the containers still existed, rollback was pure NPM: point the two proxy
hosts back at `.22:5150` and `.22:8081`. Since step 3 the stack is gone, so the
only way back to `.22` is to rebuild it. The compose file, its `.env` and the
`.bak` copies are still on that box, but both images have been removed, so the
rebuild pulls the app image and rebuilds the landing from `web/landing`:

```bash
cd /usr/src/prod/zapit/deploy && docker compose -f docker-compose.prod.yml up -d
```

plus the NPM flip. Nothing is recovered from `zapit-data`, which is empty; admin
state comes from `ADMIN_PASSWORD` in `.env`. Otherwise fix forward on `.85`.

## When an NPM change does not take effect

Symptom: a proxy host was edited to point at `192.168.1.85`, saved, and the public
origin still answers from `.22`. Establish that first — this needs no LAN access:

```bash
curl -s -o /dev/null -w '%{size_download}\n' https://zapp.innotel.tech/api/config
#  96 -> .22, the old build (body carries "version":"2.0.0")
# 127 -> .85, the current build (no version field)
```

Then read what nginx actually loaded, not what the UI shows. On the NPM host
(`192.168.1.71`), `sh deploy/npm-who.sh <domain>` does this pass for you — it lists
every proxy host claiming the domain in the order nginx loads them, marks which
one answers, and exits `3` when more than one is loaded. For the landing page,
`sh deploy/check-landing.sh https://zapit.innotel.tech` turns the same question
into a pass/fail: it compares the public bytes with `web/landing` at HEAD and
fails while the origin serves any other build, exiting `2` when nothing answers
at all. The command behind `npm-who`:

```bash
docker exec <npm-container> sh -c "grep -rn 'zapp.innotel.tech' -A4 /data/nginx/proxy_host/*.conf"
```

Each server block prints with its `proxy_pass`, so a duplicate host or an
override shows up immediately. Check in this order:

1. **How many hosts answer for the domain.** Two proxy hosts with the same
   `Domain Names` is legal; nginx serves the first matching `server_name`, so an
   edit to the second one changes nothing.
2. **Custom locations.** A location for `/` carries its own forward host and port
   and overrides the Details tab.
3. **Advanced.** A hard-coded `proxy_pass` wins over Forward Hostname/Port. One
   still aimed at `http://192.168.1.22:5150;` now answers 502, because that stack
   was removed on 2026-12-01: delete the location instead of repointing it. A
   custom `add_header X-Served-By $host;` is a sign the tab is in use: that header
   appears on the public response and on nothing `.22` or `.85` serve directly.
4. **The save landed.** Reopen the entry. NPM tests and reloads on save, and a
   failed `nginx -t` leaves the previous config running.
5. **The right NPM.** A second proxy publishing 80/443 answers for the same names;
   `docker ps` on the proxy host should show a single container holding those ports.

The UI is not evidence. The loaded `proxy_pass` and the response size are.

### The case that bit us: `174` shadowing `436`

Two proxy hosts carried `server_name zapp.innotel.tech`:

| File | Forwarded to | Effect |
| --- | --- | --- |
| `/data/nginx/proxy_host/174.conf` | `192.168.1.22:5150` | answered the public domain — nginx includes the lowest number first |
| `/data/nginx/proxy_host/436.conf` | `192.168.1.85:5150` | correct, and never reached |

Editing the forward host on `436` saved and reloaded cleanly and changed nothing,
because the first matching `server_name` wins. Both hosts used the same
certificate (`/data/custom_ssl/npm-110/`), so removing the stale one cost no TLS
work: delete proxy host `174`, keep `436`. After the delete, `GET /api/config`
went from 96 bytes carrying `"version":"2.0.0"` to 127 bytes with `adminViaSso`,
and `bash deploy/check-live.sh https://zapp.innotel.tech` went green (2 passed).

`zapit.innotel.tech` had the same shape until 2026-12-01: proxy host `173` still
pointed at `.22:8081` while the `zapit-landing` app on `.85:18081` was healthy, so
the fix was the same delete-the-lower-numbered-duplicate. With `173` deleted, `435`
is the only host claiming the domain. Measured on 2026-12-01 after the delete:

| Where | Body | `ETag` | `Last-Modified` |
| --- | ---: | --- | --- |
| `https://zapit.innotel.tech/` | 24,099 B | `"6b0dcc63-5e23"` | `Mon, 30 Nov 2026 19:20:03 GMT` |
| `http://192.168.1.85:18081/` | 24,099 B | `"6b0dcc63-5e23"` | `Mon, 30 Nov 2026 19:20:03 GMT` |

The public body matching `.85:18081` byte for byte is what identifies the upstream:
`bash deploy/check-landing.sh https://zapit.innotel.tech` passes on the same build,
and `sh deploy/npm-who.sh zapit.innotel.tech` lists a single claimant.

## Rotating the admin password

`zapit` resolves the admin password at boot in this order — the first one that is
set wins:

1. `data/config.json` → `adminPasswordHash` (a sha256 hex string). An operator
   override, and the only thing that beats the environment.
2. `ADMIN_PASSWORD` from the environment, hashed at boot.
3. `state.json` → `adminPasswordHash`, consulted **only** when neither of the
   above produced a hash.

`state.json` never overrides the environment, so replacing `ADMIN_PASSWORD` and
recreating the container rotates the password without touching the `zapit-data`
volume. The old password cannot be read back out of the app: only its sha256 is
stored.

On the Coolify deployment:

1. Set `ADMIN_PASSWORD` on the application — the production **and** preview
   entries, so they cannot drift apart — then redeploy. The container has to be
   recreated; a plain restart keeps the environment it booted with.
2. Check that nothing overrides it:

   ```bash
   docker exec <zapit-container> sh -c 'ls -la /data; cat /data/config.json 2>/dev/null'
   ```

   A `config.json` there wins over the environment, so delete it before
   expecting the env value to take effect.
3. Confirm the running container accepts the configured password, without ever
   printing it — this asks the app with its own environment value:

   ```bash
   docker exec <zapit-container> node -e '
     const pw = process.env.ADMIN_PASSWORD || "";
     require("http").request({ host: "127.0.0.1", port: 5150, path: "/api/admin/login",
       method: "POST", headers: { "Content-Type": "application/json" } },
       (r) => console.log("login with configured password:", r.statusCode))
       .end(JSON.stringify({ password: pw }));'
   ```

   `200` means the app accepts it, `403` means a different hash is in force (go
   back to step 2), `409` means no password is configured at all.
4. Store the new value where a human can retrieve it — the app keeps only the
   hash — and update anything else that referenced the old one.

The same password is what `/admin` accepts in its login form and what
`Authorization: Bearer <password>` accepts on the admin API, so rotating it
invalidates neither sessions already issued through Authentik nor the kill-switch
state.

## How the hosts were identified

From a container running on the Coolify host, `GET /api/config` was requested on
port 5150 for every address in `192.168.1.0/24`. Exactly two answered:

- `192.168.1.22` with `{"version":"2.0.0","authEnabled":false,...}`
- `192.168.1.85` with the current build, whose `/api/config` carries no
  `version` field at all

Stopping the Coolify `zapit` container and re-requesting
`https://zapp.innotel.tech/api/config` did not change the public response, which
is what ruled out the public origin ever reaching `.85`.

The proxy host itself was found the same way, without logging in: point the public
name at a LAN address and see who answers with the public body.

```bash
curl -sk --resolve zapit.innotel.tech:443:192.168.1.71 -o /dev/null \
  -w '%{http_code} %{size_download}\n' https://zapit.innotel.tech/   # 200 24099
```

`.71` answered `Server: openresty` plus the `X-Served-By` header NPM adds, so it is
the proxy; `.46` had stopped answering altogether, which is how a runbook entry and
a bookmark went stale at once. The stale upstream was then found by asking the
likely ports on `.22` for the same page and comparing bodies — which is how
`.22:8081`, and not the `.22:8080` the earlier notes named, came out. `8080` on
that box is Termix, the web terminal, and never answered with the landing page.
