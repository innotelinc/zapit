# Deploying ZapIt and its landing page

> **Deploying or debugging a deployment?** Read [`TOPOLOGY.md`](TOPOLOGY.md) first.
> The live deployment is the Coolify project on `192.168.1.85`, not the compose
> stack described below. That page maps which host and port each piece runs on,
> how to check what a public domain actually answers, the NPM cutover order and
> the `.22` decommission steps. The compose steps below describe the legacy stack.

Public domains:

- Landing page: `https://zapit.innotel.tech`
- Transfer app: `https://zapp.innotel.tech`

Reverse proxy: **Nginx Proxy Manager (NPM)**, running on its **own host** (e.g.
`192.168.1.46`, admin UI at `http://192.168.1.46:81`). NPM owns public ports 80/443
and TLS. The unified Docker Compose stack runs on the app host (e.g. the NAS at
`192.168.1.10`) and publishes two internal ports on that host:

- `8080` -> static landing page
- `5150` -> ZapIt WebSocket app

The boxes are not on a shared Docker network, so NPM forwards over the LAN by IP,
not by container name.

The **ZapIt app runs from the published image** `ghcr.io/innotelinc/zapit` (built by
the `docker.yml` workflow on every release tag: `1.4.1`, `1.4`, `1`, and rolling
`latest`). Deploying a release is a single `docker compose pull zapit` — the app
host does **not** need a repo checkout to update the app. Pin a specific version
with `ZAPIT_TAG` in `.env` for reproducible deploys.

The **landing page still builds from this checkout** (static HTML; no landing image
is published to GHCR — the `pages.yml` workflow also deploys it to GitHub Pages).
It only needs a rebuild when the landing page itself changes.

Files in this directory:

- `docker-compose.prod.yml` — landing + ZapIt services (app pulled from GHCR)
- `.env.example` — environment template (`ZAPIT_TAG` pins the app release)
- [`../web/landing/Dockerfile`](../web/landing/Dockerfile) — landing image definition
- [`../zapit/authentik/blueprint.yaml`](../zapit/authentik/blueprint.yaml) — Authentik provider/application blueprint

## Steps

1. **App host env** — copy `.env.example` to `.env` next to `docker-compose.prod.yml`:

   ```bash
   ZAPIT_TAG=latest                          # optional: pin a release, e.g. 1.4.1
   ADMIN_PASSWORD=<your-admin-secret>
   PUBLIC_URL=https://zapp.innotel.tech        # optional: canonical origin (the compose default)
   ZAPIT_CORS_ORIGINS=capacitor://localhost  # required for the App Store build
   AUTHENTIK_BASE_URL=https://<your-authentik-host>   # only if you use SSO
   AUTHENTIK_CLIENT_ID=zapit
   ```

   No `NPM_NETWORK` is needed — zapit is reached over the LAN, not a shared
   docker network.

2. **DNS** — both `zapit.innotel.tech` and `zapp.innotel.tech` must resolve to the
   **NPM host** (in the innotel setup the wildcard `*.innotel.tech` record already
   covers every subdomain, so there is nothing to add).

3. **Up** (on the app host):

   ```bash
   docker compose -f docker-compose.prod.yml up -d    # pulls the app image; builds landing only if missing
   docker compose -f docker-compose.prod.yml ps       # wait for (healthy)
   ```

   First deploy only: if the app image is not yet present locally, `up -d` pulls
   it automatically. To force a fresh pull of the configured tag:

   ```bash
   docker compose -f docker-compose.prod.yml pull zapit
   docker compose -f docker-compose.prod.yml up -d zapit
   ```

   Verify both services from the NPM host:

   ```bash
   curl http://192.168.1.10:8080/
   curl http://192.168.1.10:5150/healthz
   ```

4. **NPM proxy hosts** — on the NPM host, Hosts → Proxy Hosts → **Add Proxy Host**
   twice (or use `POST /api/nginx/proxy-hosts` via the API):

   | Domain | Scheme | Forward host | Port | WebSockets |
   | --- | --- | --- | ---: | --- |
   | `zapit.innotel.tech` | `http` | `<app-host LAN IP>` | `8080` | Off |
   | `zapp.innotel.tech` | `http` | `<app-host LAN IP>` | `5150` | **On** |

   Enable **Block Common Exploits** on both. Request separate Let's Encrypt
   certificates for both domains and enable Force SSL / HTTP/2.

   Notes from the live deployment:
   - HTTP-01 issuance works because the domain already routes through NPM —
     no DNS-01/TSIG needed for a single-name cert.
   - The current NPM build rejects `letsencrypt_email` inside `meta` on
     `POST /api/nginx/certificates` (schema allows only `letsencrypt_agree`
     and `dns_challenge`) — the account default email is used.

   Both domains should now be live. The QR code on the app advertises `zapp.innotel.tech`
   by default through `PUBLIC_URL` and `QR_URL`.

5. **Authentik** (only if you use SSO) — apply the blueprint once (either way):
   - `https://zapp.innotel.tech/admin` → *Download blueprint YAML* → paste into
     Authentik under **Customize → Blueprints → Create**, or
   - mount `zapit/authentik/blueprint.yaml` into the authentik worker as `/blueprints/zapit.yaml`.

   Ensure zapit's `AUTHENTIK_CLIENT_ID` matches the blueprint's `client_id`
   (`ZAPIT_CLIENT_ID` on authentik; default `zapit`).

6. **Lock it down (optional)** — flip **Require Authentik login** at
   `https://zapp.innotel.tech/admin`. The state persists on the `zapit-data` volume.

## App Store privacy policy

The app answers `/privacy` from `zapit/public/privacy.html` — `/privacy/` and
`/privacy.html` reach the same file. That URL is the App Store listing's
privacy-policy field, so it has to keep working across image bumps;
`zapit/test/smoke.js` fails if the route falls back to the app shell, and
`bash deploy/check-live.sh <origin>` fails if the deployed host still answers it
with that shell. A policy edit is a change to that file, and it only reaches the
store after a new release tag is cut and pulled here.

## The App Store build's origin

The iOS build ships the UI instead of loading the site, so its page origin is
`capacitor://localhost`, not this domain — every `/api/*` call it makes is
cross-origin. `zapit/server.js` answers only an origin named in
`ZAPIT_CORS_ORIGINS`, so without that entry the app still pairs (the WebSocket
upgrade is not origin-checked) but `/api/config` and `/api/lan` are refused: no
QR to scan, no auth state, nothing on screen to say why.

`docker-compose.prod.yml` defaults the variable to `capacitor://localhost`.
Set `ZAPIT_CORS_ORIGINS` in `.env` to add origins (comma-separated) or to an
empty value for a web-only deployment, where the allowance should stay off.

`/privacy` and this origin are properties of the **running deployment**, not of
the image, so nothing in a green build proves them:

```bash
bash deploy/check-live.sh https://zapp.innotel.tech
```

It fails if `/privacy` serves the app shell instead of the policy, or if
`/api/config` does not echo `capacitor://localhost` back for the app's origin.
`docker.yml` runs the same script after it publishes, against
`https://zapp.innotel.tech` or the repository variable `ZAPIT_LIVE_ORIGIN` — so a
red check there means the app host has not pulled the new image yet, or its
`.env` is missing the origin. Both are fixed on the host, not with a re-tag.

## QR code customization

Set `QR_URL` in `.env` to change the link address the QR code on the page encodes —
handy when you want the QR to point at a different join URL (a vanity domain, a
reverse-proxy entry, a specific room) than the canonical `PUBLIC_URL`:

```bash
QR_URL=https://zapp.innotel.tech/?room=zap-421
```

When unset, the QR encodes `PUBLIC_URL` (or the LAN URL on plain local runs).
`PUBLIC_URL` itself defaults to `https://zapp.innotel.tech` in
`docker-compose.prod.yml` and is overridable from `.env` the same way — it moves the
QR target and the OIDC redirect URI together, so only set it if the app lives
somewhere else.

## Updates

**App releases** (no repo checkout on the app host needed):

```bash
docker compose -f docker-compose.prod.yml pull zapit   # grabs the newest tag / ZAPIT_TAG pin
sudo docker compose -f docker-compose.prod.yml up -d zapit
```

- Default (`ZAPIT_TAG=latest`) tracks the newest tagged release on GHCR.
- Set `ZAPIT_TAG=1.4.1` in `.env` to stay on a known-good release; bump it when
  you're ready to move.
- The container keeps its `zapit-data` volume, so admin state (kill-switch,
  saved rooms are client-side) survives the swap.

**Landing page** changes still need the checkout on the app host:

```bash
git pull   # on the app host checkout
sudo docker compose -f docker-compose.prod.yml up -d --build landing
```
