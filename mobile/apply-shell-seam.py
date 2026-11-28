#!/usr/bin/env python3
"""Applies the App Store build's two seams to the web app.

The iOS shell ships zapit/public inside the app, so the page's own origin is
capacitor://localhost — not the server. Two small, anchored edits make that work
without changing anything for the web:

  * zapit/public/index.html resolves everything that needs the server (config,
    QR/LAN info, sign-in, the signaling socket, shared room links) through
    API_ORIGIN, which the shell injects and the web leaves as its own origin.
    It also skips the install prompt, the service worker and the admin link,
    none of which belong in an installed app.
  * zapit/server.js gains ZAPIT_CORS_ORIGINS, an opt-in list of origins allowed
    to call the API. Empty by default, so the web page stays same-origin and
    nothing else gains access.

Every anchor is asserted, so a refactor that moves one fails here rather than
shipping an app that pairs but shows no QR.

This is a bootstrap step for the commit that adds the iOS app; once it has run,
the edits live in the files themselves and this file is history.
"""

from __future__ import annotations

import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
INDEX = ROOT / "zapit" / "public" / "index.html"
SERVER = ROOT / "zapit" / "server.js"


def patch(path: pathlib.Path, pairs: list[tuple[str, str]]) -> None:
    source = path.read_text()
    for old, new in pairs:
        found = source.count(old)
        if found != 1:
            sys.exit(f"{path.name}: expected exactly one match for {old[:70]!r}, found {found}")
        source = source.replace(old, new)
    path.write_text(source)
    print(f"seam ● {path.relative_to(ROOT)} ({len(pairs)} edits)")


patch(
    INDEX,
    [
        (
            "  const IS_SIM = typeof window !== 'undefined' && window.zapitSim === true;",
            """  const IS_SIM = typeof window !== 'undefined' && window.zapitSim === true;
  /* The App Store build ships this page inside the app, so the page's own origin
     is capacitor://localhost — not the server. Everything that needs the server
     (config, QR/LAN info, sign-in, and the signaling socket) goes through
     API_ORIGIN: the shell injects window.ZAPIT_API_ORIGIN, and on the web it is
     just the page's own origin, so nothing changes there. */
  const API_ORIGIN = (typeof window !== 'undefined' && window.ZAPIT_API_ORIGIN
    ? String(window.ZAPIT_API_ORIGIN)
    : location.origin).replace(/\\/+$/, '');
  const IS_NATIVE_SHELL = typeof window !== 'undefined' && !!window.ZAPIT_API_ORIGIN;""",
        ),
        (
            """    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws`);""",
            """    const api = new URL(API_ORIGIN);
    const proto = api.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${api.host}/ws`);""",
        ),
        (
            """      const res = await fetch(`/api/lan${r ? `?room=${encodeURIComponent(r)}` : ''}`);""",
            """      const res = await fetch(`${API_ORIGIN}/api/lan${r ? `?room=${encodeURIComponent(r)}` : ''}`);""",
        ),
        (
            "    const shareUrl = new URL(location.href);",
            "    const shareUrl = new URL(`${API_ORIGIN}/`);",
        ),
        (
            "  if (isIOS && !inStandaloneApp) {",
            "  if (isIOS && !inStandaloneApp && !IS_NATIVE_SHELL) {",
        ),
        (
            "  if ('serviceWorker' in navigator && !IS_SIM) navigator.serviceWorker.register('/sw.js').catch(() => {});",
            "  if ('serviceWorker' in navigator && !IS_SIM && !IS_NATIVE_SHELL) navigator.serviceWorker.register('/sw.js').catch(() => {});",
        ),
        (
            "      const cfg = await fetch('/api/config').then((r) => r.json());",
            "      const cfg = await fetch(`${API_ORIGIN}/api/config`).then((r) => r.json());",
        ),
        (
            "        $('logout').onclick = async (e) => { e.preventDefault(); await fetch('/api/auth/logout', { method: 'POST' }); location.reload(); };",
            "        $('logout').onclick = async (e) => { e.preventDefault(); await fetch(`${API_ORIGIN}/api/auth/logout`, { method: 'POST', credentials: 'include' }); location.reload(); };",
        ),
        (
            '        b.innerHTML = `<a href="/api/auth/start">Sign in with Authentik</a>`;',
            '        b.innerHTML = `<a href="${API_ORIGIN}/api/auth/start">Sign in with Authentik</a>`;',
        ),
        (
            """  async function boot() {
    try {""",
            """  async function boot() {
    // The store build has no admin panel: /admin is the operator's surface in a
    // browser, not something to hand a phone. Drop the footer link with its
    // separator so the app shows no dead entry.
    if (IS_NATIVE_SHELL) {
      const link = $('adminLink');
      if (link) {
        if (link.previousSibling) link.previousSibling.remove();
        link.remove();
      }
    }
    try {""",
        ),
    ],
)

patch(
    ROOT / "zapit" / "package.json",
    [
        (
            '"test": "node --test test/vault.test.js && node test/smoke.js && node test/browser-sim.js",',
            '"test": "node --test test/vault.test.js && node test/smoke.js && node test/browser-sim.js && node test/mobile-shell.js",',
        )
    ],
)

patch(
    ROOT / "zapit" / ".env.example",
    [
        (
            '# Initial state of the "require Authentik login" switch (persisted in data/state.json)',
            """# Cross-origin callers allowed to read the API (comma-separated, exact match).
# The iOS build ships the UI inside the app, so it calls this server from
# capacitor://localhost — production must name that origin for the App Store
# build's config/QR/signaling calls to be accepted. Leave empty for web-only.
ZAPIT_CORS_ORIGINS=

# Initial state of the "require Authentik login" switch (persisted in data/state.json)""",
        )
    ],
)

patch(
    SERVER,
    [
        (
            "const QR_URL = envStr(process.env.QR_URL) || null;",
            """const QR_URL = envStr(process.env.QR_URL) || null;
// Cross-origin callers allowed to read this API (comma-separated, exact match).
// The iOS build ships the UI inside the app, so its requests arrive from
// capacitor://localhost instead of the server's own origin; naming that origin
// here is what lets the App Store build reach /api/config and /api/lan. Empty by
// default: on the web the page is same-origin and nothing else gains access.
const CORS_ORIGINS = (envStr(process.env.ZAPIT_CORS_ORIGINS) || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);""",
        ),
        (
            """    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    /* ---- health & config ---- */""",
            """    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    // Named cross-origin callers (the iOS shell) get CORS headers before any route
    // runs, so every JSON response carries them. An unlisted origin gets nothing
    // and the browser's same-origin policy stays in force for everyone else.
    const origin = req.headers.origin;
    if (origin && CORS_ORIGINS.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') return send(res, 204, '');
    }

    /* ---- health & config ---- */""",
        ),
    ],
)
