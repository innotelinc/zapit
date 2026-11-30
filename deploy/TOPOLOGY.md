# Deploy topology (verified 2026-11-30)

The rest of this directory describes the Docker Compose stack. What actually
runs today is a **Coolify project on a different machine**, and the public
domains still point at the old one. This page records what is where, because
`deploy/README.md` alone will lead you to the wrong host.

## Where each piece runs

| Piece | Host | Notes |
| --- | --- | --- |
| Coolify | `192.168.1.85` | its built-in `localhost` server; project `zapit`, environment `production` |
| `zapit` application | `192.168.1.85:5150` | image `ghcr.io/innotelinc/zapit:main`, volume `zapit-data` on `/data` |
| `zapit-landing` application | `192.168.1.85:18081` | Dockerfile `web/landing/Dockerfile`; host ports 8080 and 8081 on `.85` belong to services Coolify does not manage |
| Old compose stack | `192.168.1.22` | still answers `GET /api/config` with `{"version":"2.0.0"}` on 5150, and serves the old landing page on 8080 |
| NPM | `192.168.1.46` | admin UI `http://192.168.1.46:81`; forwards to `.22`, not `.85` |

## What NPM forwards today

| Domain | Forward host | Port |
| --- | --- | ---: |
| `zapp.innotel.tech` | `192.168.1.22` | `5150` |
| `zapit.innotel.tech` | `192.168.1.22` | `8080` |

## Consequences

- `https://zapp.innotel.tech` is answered by `.22`, so deploying on `.85`
  changes nothing publicly and `deploy/check-live.sh` keeps failing even
  while the Coolify container reports `running:healthy`.
- `localhost` in the Coolify UI means the Docker host Coolify runs on, which is
  `.85`. Coolify's server list has no entry for `.22`, so nothing deployed
  through Coolify lands on the box that serves the public domains.
- Freeing a port on `.22` frees nothing on `.85`, and vice versa. The landing
  app needed `18081` because `8080` and `8081` were already taken on `.85`.

## To serve the Coolify deployment

Repoint both NPM proxy hosts (scheme `http`), then retire the compose stack on
`.22`:

| Domain | Forward host | Port | WebSockets |
| --- | --- | ---: | --- |
| `zapp.innotel.tech` | `192.168.1.85` | `5150` | on |
| `zapit.innotel.tech` | `192.168.1.85` | `18081` | off |

Until that switch is made, treat `.85` as where the app is deployed and `.22`
as what visitors actually get.

## How the hosts were identified

From a container running on the Coolify host, `GET /api/config` was requested on
port 5150 for every address in `192.168.1.0/24`. Exactly two answered:

- `192.168.1.22` with `{"version":"2.0.0","authEnabled":false,...}`
- `192.168.1.85` with the current build, whose `/api/config` carries no
  `version` field at all

Stopping the Coolify `zapit` container and re-requesting
`https://zapp.innotel.tech/api/config` did not change the public response, which
is what ruled out the public origin ever reaching `.85`.
