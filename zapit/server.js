#!/usr/bin/env node
/**
 * ZapIt — drag & drop file transfer between devices (web / LAN).
 *
 * No accounts: open the URL, type or scan the room code, drop files.
 * Optional Authentik SSO (OIDC, PKCE) and an admin kill-switch.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');

/* ---------------------------------------------------------------- config */

const args = process.argv.slice(2);
function argValue(name) {
  const i = args.indexOf(name);
  if (i !== -1 && i + 1 < args.length) return args[i + 1];
  const prefix = `--${name}=`;
  const withEq = args.find((a) => a.startsWith(prefix));
  return withEq ? withEq.slice(prefix.length) : undefined;
}

const PORT = parseInt(argValue('port') || process.env.PORT || '5150', 10);
const HOST = argValue('host') || process.env.HOST || '0.0.0.0';

// env-parse helper: "1"/"true"/"yes"/"on" -> true, "0"/"false"/"no"/"off"/"" -> false
const envBool = (v, dflt) => (v === undefined || v === '' ? dflt : /^(1|true|yes|on)$/i.test(v.trim()));
const envStr = (v) => (v === undefined || String(v).trim() === '' ? undefined : String(v).trim());

const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.ZAPIT_DATA_DIR || path.join(__dirname, 'data');
const STATE_PATH = path.join(DATA_DIR, 'state.json');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

// Turn Authentik on with a flip of a switch (persisted), or via env for first boot.
const AUTHENTIK_BASE_URL = envStr(process.env.AUTHENTIK_BASE_URL); // e.g. https://authentik.example.com (or http://host:9000)
const AUTHENTIK_SLUG = envStr(process.env.AUTHENTIK_SLUG) || 'zapit';
const AUTHENTIK_CLIENT_ID = envStr(process.env.AUTHENTIK_CLIENT_ID);
const AUTHENTIK_SCOPES = envStr(process.env.AUTHENTIK_SCOPES) || 'openid profile email';
// Who may reach the /admin panel through Cerulean Authentik. Authentik delivers
// group membership as a claim, and membership here is what turns an SSO session
// into an admin one. The bearer password (ADMIN_PASSWORD) stays as break-glass,
// for when Authentik itself is the thing that is broken.
const ZAPIT_ADMIN_GROUPS = envStr(process.env.ZAPIT_ADMIN_GROUPS) || 'cerulean-platform';
const ADMIN_GROUPS = ZAPIT_ADMIN_GROUPS.split(',').map((s) => s.trim()).filter(Boolean);
// Canonical public origin (e.g. https://zapp.innotel.tech). When set it overrides the
// per-request Host for QR/LAN URLs, OIDC redirect URIs and blueprint generation.
const PUBLIC_URL = envStr(process.env.PUBLIC_URL) ? envStr(process.env.PUBLIC_URL).replace(/\/+$/, '') : null;
// QR code customization: QR_URL overrides the address the QR code encodes (and the
// caption link) without touching LAN/PUBLIC_URL behavior. Defaults to the LAN/self URL.
const QR_URL = envStr(process.env.QR_URL) || null;
// Cross-origin callers allowed to read this API (comma-separated, exact match).
// The iOS build ships the UI inside the app, so its requests arrive from
// capacitor://localhost instead of the server's own origin; naming that origin
// here is what lets the App Store build reach /api/config and /api/lan. Empty by
// default: on the web the page is same-origin and nothing else gains access.
const CORS_ORIGINS = (envStr(process.env.ZAPIT_CORS_ORIGINS) || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
/* -------- SecretOps (Cerulean Vault) ------------------------------------
 * ADMIN_PASSWORD / AUTHENTIK_CLIENT_SECRET may be
 * `vault://<mount>/<path>#<key>` references (docs/stack.md). Resolution is
 * synchronous (boot-time, in a child node process) so the admin-password hash
 * below is computed from the resolved value. Plain values pass through
 * untouched; a reference that cannot be resolved refuses to boot rather than
 * starting with a literal reference where a credential belongs.
 */
const vault = require('./vault');
const vaultCfg = vault.configFromEnv();
const ADMIN_PASSWORD = vault.resolveRefSync(vaultCfg, envStr(process.env.ADMIN_PASSWORD));
const AUTHENTIK_CLIENT_SECRET =
  vault.resolveRefSync(vaultCfg, envStr(process.env.AUTHENTIK_CLIENT_SECRET) || '') || '';

const SESSION_TTL_MS = 1000 * 60 * 60 * 12; // 12 h
const COOKIE_NAME = 'zapit_sid';

/* ----------------------------------------------------------------- state */

const state = {
  authEnabled: envBool(process.env.AUTH_ENABLED, false), // kill-switch (persisted)
  adminPasswordHash: ADMIN_PASSWORD ? sha256(ADMIN_PASSWORD) : null,
  sessionTtlMs: SESSION_TTL_MS,
  oidc: AUTHENTIK_BASE_URL && AUTHENTIK_CLIENT_ID
    ? {
        baseUrl: AUTHENTIK_BASE_URL.replace(/\/+$/, ''),
        slug: AUTHENTIK_SLUG,
        clientId: AUTHENTIK_CLIENT_ID,
        clientSecret: AUTHENTIK_CLIENT_SECRET,
        scopes: AUTHENTIK_SCOPES,
      }
    : null,
};

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}
function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}
function randomId(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64url');
}
function timingSafeEqualStr(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (typeof s.authEnabled === 'boolean') state.authEnabled = s.authEnabled;
    if (typeof s.adminPasswordHash === 'string' && !state.adminPasswordHash) state.adminPasswordHash = s.adminPasswordHash;
    if (state.oidc && typeof s.oidc === 'object') Object.assign(state.oidc, s.oidc);
  } catch {}
}
function saveState() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const { authEnabled, adminPasswordHash, oidc } = state;
    fs.writeFileSync(STATE_PATH, JSON.stringify({ authEnabled, adminPasswordHash, oidc }, null, 2));
    return true;
  } catch (e) {
    console.error('[zapit] failed to persist state:', e.message);
    return false;
  }
}

// Optional operator config (e.g. set/rotate admin password out-of-band).
// { "adminPasswordHash": "<sha256 hex>" }
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (typeof c.adminPasswordHash === 'string' && c.adminPasswordHash) {
      state.adminPasswordHash = c.adminPasswordHash;
    }
  } catch {}
}

loadConfig();
loadState();

/* --------------------------------------------------------------- helpers */

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

const sessions = new Map(); // sid -> { email, name, groups, exp }

/**
 * Normalize an Authentik `groups` claim to a list.
 *
 * Authentik sends a JSON array from the `profile` scope mapping and a
 * space-delimited string from its dedicated `groups` mapping, so both shapes are
 * accepted rather than assuming one.
 */
function normalizeGroups(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);
  return [];
}

function createSession(userinfo) {
  const sid = randomId(32);
  sessions.set(sid, {
    email: userinfo.email || userinfo.preferred_username || 'user',
    name: userinfo.name || userinfo.given_name || userinfo.email || 'user',
    // Carried in the session so the admin gate can re-check membership on every
    // request. None of this is a password: an SSO session that is not in an
    // admin group authenticates but is not authorized.
    groups: normalizeGroups(userinfo.groups),
    exp: Date.now() + SESSION_TTL_MS,
  });
  return sid;
}

function getSession(req) {
  const sid = parseCookies(req)[COOKIE_NAME];
  if (!sid) return null;
  const s = sessions.get(sid);
  if (!s) return null;
  if (s.exp < Date.now()) {
    sessions.set(sid, undefined); // avoid unbounded map growth
    sessions.delete(sid);
    return null;
  }
  return s;
}

function destroySession(req) {
  const sid = parseCookies(req)[COOKIE_NAME];
  if (sid) sessions.delete(sid);
}

function send(res, code, body, headers = {}) {
  const h = { 'X-Content-Type-Options': 'nosniff', ...headers };
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    if (!h['Content-Type']) h['Content-Type'] = 'text/plain; charset=utf-8';
    h['Content-Length'] = Buffer.byteLength(body);
    res.writeHead(code, h);
    res.end(body);
  } else {
    const json = JSON.stringify(body);
    h['Content-Type'] = 'application/json; charset=utf-8';
    h['Content-Length'] = Buffer.byteLength(json);
    res.writeHead(code, h);
    res.end(json);
  }
}

function redirect(res, location, extraHeaders = {}) {
  send(res, 302, '', { Location: location, ...extraHeaders });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, urlPath) {
  let rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel === 'admin' || rel === 'admin/') rel = 'admin.html';
  // The privacy policy has a fixed address because the App Store listing points
  // at /privacy; the file itself is an ordinary page in public/.
  if (rel === 'privacy' || rel === 'privacy/') rel = 'privacy.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, buf) => {
    if (err) {
      // SPA-ish: unknown non-asset paths get index.html
      if (!path.extname(rel)) {
        return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, b2) => {
          if (e2) return send(res, 404, 'Not found');
          send(res, 200, b2, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        });
      }
      return send(res, 404, 'Not found');
    }
    const ext = path.extname(file).toLowerCase();
    const cache = ext === '.html' || ext === '.webmanifest' ? 'no-cache' : 'public, max-age=3600';
    send(res, 200, buf, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  });
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function lanAddresses(port) {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name] || []) {
      if (it.family === 'IPv4' && !it.internal) out.push({ name, address: it.address, url: `http://${it.address}:${port}` });
    }
  }
  return out;
}

/* ---------------------------------------------------------- OIDC (PKCE) */

const oidcAuthRequests = new Map(); // state -> { verifier, next, exp }

// Endpoints come from the provider's discovery document. Authentik serves
// authorize/token/userinfo only at the shared /application/o/... paths and
// keeps end-session per application, so hard-coding a per-slug layout breaks
// every request with a 404. The function stays async-safe for callers and falls
// back to the old per-slug shape if discovery is unavailable at boot.
const oidcDiscoveryCache = new Map(); // `${base}|${slug}` -> { urls, exp }

async function oidcUrls(base, slug) {
  const key = `${base}|${slug}`;
  const hit = oidcDiscoveryCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.urls;
  const fallback = {
    auth: `${base}/application/o/${encodeURIComponent(slug)}/authorize`,
    token: `${base}/application/o/${encodeURIComponent(slug)}/token`,
    userinfo: `${base}/application/o/${encodeURIComponent(slug)}/userinfo`,
    logout: `${base}/application/o/${encodeURIComponent(slug)}/end-session`,
  };
  try {
    const res = await fetch(`${base}/application/o/${encodeURIComponent(slug)}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`discovery HTTP ${res.status}`);
    const d = await res.json();
    const urls = {
      auth: d.authorization_endpoint || fallback.auth,
      token: d.token_endpoint || fallback.token,
      userinfo: d.userinfo_endpoint || fallback.userinfo,
      logout: d.end_session_endpoint || fallback.logout,
    };
    oidcDiscoveryCache.set(key, { urls, exp: Date.now() + 60 * 60 * 1000 });
    return urls;
  } catch (e) {
    console.error('[zapit] OIDC discovery failed, using per-app fallback:', e.message);
    return fallback;
  }
}

async function oidcToken(tokenUrl, body) {
  const res = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`token endpoint ${res.status}: ${t.slice(0, 300)}`);
  }
  return res.json();
}

/* ------------------------------------------------- authentik blueprint */

// Generates an authentik blueprint that creates the OAuth2 provider (public/PKCE client)
// and application for zapit in one shot. Structure mirrors authentik's own blueprints
// (blueprints/testing/oidc-conformance.yaml): !Find flow lookups, !KeyOf app→provider link,
// object-form redirect_uris (authentik 2024.2+).
function blueprintYaml({ slug, clientId, redirectUri }) {
  return `# Authentik blueprint for zapit — creates the provider + application in one click.
#
# Apply it either way:
#   * mount into the authentik container as /blueprints/zapit.yaml (auto-applied), or
#   * paste the YAML under Customize → Blueprints → Create.
#
# Then configure zapit:
#   AUTHENTIK_BASE_URL=<your authentik URL>
#   AUTHENTIK_CLIENT_ID=${clientId}
#   PUBLIC_URL=${redirectUri.replace('/api/auth/callback', '')}
version: 1
metadata:
  name: zapit
entries:
  - identifiers:
      slug: ${slug}
    model: authentik_providers_oauth2.oauth2provider
    id: zapit-provider
    attrs:
      name: zapit
      authorization_flow: !Find [authentik_flows.flow, [slug, default-provider-authorization-implicit-consent]]
      invalidation_flow: !Find [authentik_flows.flow, [slug, default-provider-invalidation-flow]]
      client_type: public
      client_id: ${clientId}
      redirect_uris:
        - matching_mode: strict
          url: ${redirectUri}
          redirect_uri_type: authorization
      property_mappings:
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-openid]]
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-email]]
        - !Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-profile]]
  - identifiers:
      slug: ${slug}
    model: authentik_core.application
    id: zapit-application
    attrs:
      name: zapit
      slug: ${slug}
      provider: !KeyOf zapit-provider
`;
}

/* ------------------------------------------------------------ admin auth */

/**
 * The admin session for this request, when it is a Cerulean Authentik one.
 *
 * Returns null when there is no session, when the session carries no group
 * claim, or when none of its groups is an allowed admin group — so "authenticated"
 * alone is never enough to reach the panel.
 */
function adminSession(req) {
  const session = getSession(req);
  if (!session) return null;
  if (ADMIN_GROUPS.length === 0) return null;
  const groups = Array.isArray(session.groups) ? session.groups : [];
  return groups.some((g) => ADMIN_GROUPS.includes(g)) ? session : null;
}

/**
 * Authorize an admin API call. Returns the method used ('sso' | 'password') or
 * null after writing the response.
 *
 * Cerulean Authentik is the primary identity, so an SSO session in an admin
 * group is checked first. The bearer password remains as break-glass — the one
 * way back in when Authentik cannot issue a session at all.
 */
function requireAdmin(req, res) {
  if (adminSession(req)) return 'sso';

  const auth = req.headers.authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  if (!m) {
    send(
      res,
      401,
      { error: 'admin authentication required (sign in with Cerulean, or send a Bearer admin password)' },
      { 'WWW-Authenticate': 'Bearer realm="zapit-admin"' },
    );
    return null;
  }
  if (!state.adminPasswordHash) {
    send(res, 409, { error: 'no admin password configured (set ADMIN_PASSWORD env or data/config.json)' });
    return null;
  }
  if (!timingSafeEqualStr(sha256(m[1]), state.adminPasswordHash)) {
    send(res, 403, { error: 'invalid admin password' });
    return null;
  }
  return 'password';
}

/* ------------------------------------------------------------ HTTP router */

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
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

    /* ---- health & config ---- */
    if (p === '/healthz') return send(res, 200, { ok: true });

    if (p === '/api/config') {
      const sess = getSession(req);
      return send(res, 200, {
        authEnabled: state.authEnabled,
        oidcConfigured: !!state.oidc,
        authenticated: !!sess,
        user: sess ? { email: sess.email, name: sess.name } : null,
        // Whether this session may reach /admin through Authentik alone.
        adminViaSso: !!adminSession(req),
        adminGroupsConfigured: ADMIN_GROUPS.length > 0,
      });
    }

    /* ---- OIDC flow ---- */
    if (p === '/api/auth/start' && req.method === 'GET') {
      if (!state.oidc) return send(res, 400, { error: 'Authentik is not configured' });
      const u = await oidcUrls(state.oidc.baseUrl, state.oidc.slug);
      const verifier = b64url(crypto.randomBytes(48));
      const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
      const st = randomId(24);
      oidcAuthRequests.set(st, { verifier, next: url.searchParams.get('next') || '/', exp: Date.now() + 10 * 60 * 1000 });
      if (oidcAuthRequests.size > 200) {
        for (const [k, v] of oidcAuthRequests) if (v.exp < Date.now()) oidcAuthRequests.delete(k);
      }
      // PUBLIC_URL (when set) wins over the request Host so the redirect matches the
      // origin whitelisted on the Authentik provider, even behind different proxies.
      const redirectUri = `${PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`}/api/auth/callback`;
      const authUrl = new URL(u.auth);
      authUrl.searchParams.set('client_id', state.oidc.clientId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', state.oidc.scopes);
      authUrl.searchParams.set('state', st);
      authUrl.searchParams.set('code_challenge', challenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
      return redirect(res, authUrl.toString());
      // redirect_uri must also be whitelisted on the Authentik provider
    }

    if (p === '/api/auth/callback' && req.method === 'GET') {
      if (!state.oidc) return send(res, 400, 'Authentik is not configured');
      const code = url.searchParams.get('code');
      const st = url.searchParams.get('state');
      const entry = st && oidcAuthRequests.get(st);
      if (!code || !entry) return send(res, 400, 'Missing code/state');
      oidcAuthRequests.delete(st);
      if (entry.exp < Date.now()) return send(res, 400, 'Login expired, try again');
      const u = await oidcUrls(state.oidc.baseUrl, state.oidc.slug);
      const body = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: `${PUBLIC_URL || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host}`}/api/auth/callback`,
        client_id: state.oidc.clientId,
        code_verifier: entry.verifier,
      };
      if (state.oidc.clientSecret) body.client_secret = state.oidc.clientSecret;
      const tokens = await oidcToken(u.token, body);
      const uiRes = await fetch(u.userinfo, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      if (!uiRes.ok) return send(res, 502, 'Userinfo failed');
      const userinfo = await uiRes.json();
      const sid = createSession(userinfo);
      const next = entry.next.startsWith('/') ? entry.next : '/';
      return redirect(res, next, {
        'Set-Cookie': `${COOKIE_NAME}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`,
      });
    }

    if (p === '/api/auth/logout' && req.method === 'POST') {
      destroySession(req);
      return send(res, 200, { ok: true });
    }

    /* ---- admin API (Bearer password) ---- */
    if (p === '/api/admin/login' && req.method === 'POST') {
      const body = await readBody(req, 64 * 1024);
      let pw = '';
      try { pw = String(JSON.parse(body.toString('utf8')).password || ''); } catch {}
      if (!state.adminPasswordHash) return send(res, 409, { error: 'No admin password configured. Restart with ADMIN_PASSWORD env set, or put adminPasswordHash in zapit/data/config.json.' });
      if (!pw || !timingSafeEqualStr(sha256(pw), state.adminPasswordHash)) {
        return send(res, 403, { error: 'Wrong admin password' });
      }
      return send(res, 200, { token: pw });
    }

    if (p === '/api/admin/state' && req.method === 'GET') {
      const via = requireAdmin(req, res);
      if (!via) return;
      return send(res, 200, {
        authEnabled: state.authEnabled,
        adminVia: via,
        adminGroups: ADMIN_GROUPS,
        oidc: state.oidc
          ? { baseUrl: state.oidc.baseUrl, slug: state.oidc.slug, clientId: state.oidc.clientId, hasSecret: !!state.oidc.clientSecret }
          : null,
      });
    }

    if (p === '/api/admin/auth-toggle' && req.method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req, 64 * 1024);
      let enabled;
      try { enabled = !!JSON.parse(body.toString('utf8')).authEnabled; } catch { enabled = false; }
      if (enabled && !state.oidc) {
        return send(res, 409, { error: 'Authentik is not configured — set AUTHENTIK_BASE_URL and AUTHENTIK_CLIENT_ID first (enabling auth now would lock everyone out).' });
      }
      state.authEnabled = enabled;
      if (!saveState()) {
        // e.g. unwritable data dir: revert in memory and tell the operator,
        // otherwise the kill-switch looks flipped but silently resets on restart
        state.authEnabled = !enabled;
        return send(res, 500, { error: `Could not persist state (check that the data dir is writable by uid ${process.getuid ? process.getuid() : '?'}). Change not applied.` });
      }
      if (!enabled) {
        // kill-switch flipped off: end every existing session immediately
        sessions.clear();
      }
      return send(res, 200, { authEnabled: state.authEnabled });
    }

    /* ---- LAN info + QR ---- */
    if (p === '/api/lan' && req.method === 'GET') {
      const proto = String(req.headers['x-forwarded-proto'] || 'http');
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`);
      const selfUrl = PUBLIC_URL || `${proto}://${host}`;
      const addrs = PUBLIC_URL ? [{ name: 'public', address: PUBLIC_URL, url: PUBLIC_URL }] : lanAddresses(PORT);
      // QR customization: QR_URL (env) overrides the encoded address; otherwise the
      // first LAN/public address (or self URL) is used.
      let qrData = QR_URL || (addrs.length ? addrs[0].url : selfUrl);
      // Optional ?room= bakes the room into the QR target so a scan opens the app
      // already paired to that room (same sanitization as the WS join message).
      const room = String(url.searchParams.get('room') || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
      if (room) {
        const q = new URL(qrData);
        q.searchParams.set('room', room);
        qrData = q.toString();
      }
      const qr = await QRCode.toDataURL(qrData, { margin: 1, width: 360, color: { dark: '#0b0d10', light: '#ffffff' } });
      return send(res, 200, { selfUrl, addresses: addrs, qr, qrUrl: qrData, room: room || null, port: PORT });
    }

    if (p === '/api/authentik/blueprint' && req.method === 'GET') {
      if (!PUBLIC_URL) {
        return send(res, 400, { error: 'PUBLIC_URL is not set — it defines the redirect URI origin (e.g. PUBLIC_URL=https://zapp.innotel.tech)' });
      }
      const slug = (state.oidc && state.oidc.slug) || AUTHENTIK_SLUG || 'zapit';
      const clientId = (state.oidc && state.oidc.clientId) || AUTHENTIK_CLIENT_ID || 'zapit';
      const yaml = blueprintYaml({ slug, clientId, redirectUri: `${PUBLIC_URL}/api/auth/callback` });
      return send(res, 200, yaml, { 'Content-Type': 'application/yaml; charset=utf-8', 'Content-Disposition': 'attachment; filename="zapit-authentik.yaml"' });
    }

    /* ---- static ---- */
    return serveStatic(req, res, p);
  } catch (err) {
    console.error('[zapit] request error:', err);
    if (!res.headersSent) send(res, 500, { error: 'Internal error' });
  }
});

/* ------------------------------------------------------- gate + websocket */

function requestIsAuthenticated(req) {
  return !!getSession(req);
}

const wss = new WebSocketServer({ noServer: true });
const rooms = new Map(); // room -> Set<ws>

function joinRoom(ws, room) {
  let set = rooms.get(room);
  if (!set) rooms.set(room, (set = new Set()));
  set.add(ws);
  ws.zapitRoom = room;
}

function leaveRoom(ws) {
  const room = ws.zapitRoom;
  if (!room) return;
  const set = rooms.get(room);
  if (set) {
    set.delete(ws);
    if (!set.size) rooms.delete(room);
  }
  ws.zapitRoom = undefined;
}

function roomPeers(room, except) {
  const set = rooms.get(room);
  return set ? [...set].filter((c) => c !== except && c.readyState === 1) : [];
}

function wsSend(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      // Binary file chunk: [uint32 transferId][uint32 chunkIndex][payload]
      // transferId == sender's connId; fan out to every other peer in the room.
      if (!ws.zapitRoom || data.length <= 8) return;
      for (const peer of roomPeers(ws.zapitRoom, ws)) {
        if (peer.readyState === 1) peer.send(data, { binary: true });
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(data.toString('utf8')); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'join': {
        const room = String(msg.room || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24);
        if (!room) return wsSend(ws, { type: 'error', error: 'invalid room' });
        leaveRoom(ws);
        joinRoom(ws, room);
        ws.zapitConnIds = new Set();
        const peers = roomPeers(room, ws);
        wsSend(ws, { type: 'joined', room, peers: peers.length, yourId: nextConnId(ws) });
        for (const peer of peers) wsSend(peer, { type: 'peer-joined', count: roomPeers(room).length + 1 });
        break;
      }
      case 'hello': {
        if (!ws.zapitRoom) break;
        ws.zapitName = String(msg.name || 'device').slice(0, 40);
        const peers = roomPeers(ws.zapitRoom, ws);
        for (const peer of peers) {
          wsSend(ws, { type: 'peer-info', id: nextConnId(peer), name: peer.zapitName || 'device' });
          wsSend(peer, { type: 'peer-info', id: nextConnId(ws), name: ws.zapitName });
        }
        break;
      }
      case 'offer':
      case 'answer':
      case 'ice':
      case 'ring':
      case 'ringing':
      case 'accept':
      case 'decline': {
        // targeted signaling relay (WebRTC handshake + incoming-transfer notifications)
        if (!ws.zapitRoom) break;
        const id = Number(msg.to);
        const peer = roomPeers(ws.zapitRoom, ws).find((c) => c.zapitConnId === id);
        if (peer) {
          wsSend(peer, { type: msg.type, from: nextConnId(ws), payload: msg.payload });
        }
        break;
      }      case 'file-meta': {
        if (!ws.zapitRoom) break;
        const meta = {
          type: 'file-meta',
          from: nextConnId(ws),
          tid: Number(msg.tid) || 1,
          index: Number(msg.index) || 0,
          path: String(msg.path || msg.name || 'file').slice(0, 400),
          name: String(msg.name || 'file').slice(0, 255),
          size: Number(msg.size) || 0,
          mime: String(msg.mime || 'application/octet-stream').slice(0, 120),
          count: Math.max(1, Math.min(1000, Number(msg.count) || 1)),
        };
        for (const peer of roomPeers(ws.zapitRoom, ws)) wsSend(peer, meta);
        break;
      }
      case 'file-done': {
        if (!ws.zapitRoom) break;
        const done = { type: 'file-done', from: nextConnId(ws) };
        if (Number.isFinite(Number(msg.tid))) done.tid = Number(msg.tid);
        for (const peer of roomPeers(ws.zapitRoom, ws)) wsSend(peer, done);
        break;
      }
      case 'zing': {
        if (!ws.zapitRoom) break;
        const t = String(msg.text || '').slice(0, 100_000);
        for (const peer of roomPeers(ws.zapitRoom, ws)) wsSend(peer, { type: 'zing', text: t, from: nextConnId(ws) });
        break;
      }
      case 'leave': {
        leaveRoom(ws);
        break;
      }
      default:
        break;
    }
  });

  ws.on('close', () => {
    const room = ws.zapitRoom;
    leaveRoom(ws);
    if (room) {
      const remaining = roomPeers(room);
      for (const peer of remaining) wsSend(peer, { type: 'peer-left', count: remaining.length });
    }
  });
  ws.on('error', () => leaveRoom(ws));
});

let connCounter = 1;
function nextConnId(ws) {
  if (!ws.zapitConnId) ws.zapitConnId = connCounter++;
  return ws.zapitConnId;
}

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000);
heartbeat.unref();

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  if (state.authEnabled && !requestIsAuthenticated(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// Nothing is written back to the store: Cerulean mints this stack's token with
// a read/list policy, so pushing plain values into Cerulean Vault is an
// operator step — `python3 scripts/vault-migrate.py --from-env-file .env`.

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? '0.0.0.0 (all interfaces)' : HOST;
  console.log(`zapit  ▸  http://localhost:${PORT}`);
  console.log(`         ▸  listening on ${shown}`);
  const addrs = lanAddresses(PORT);
  if (addrs.length) console.log(`         ▸  LAN: ${addrs.map((a) => a.url).join('  ')}`);
  console.log(`         ▸  authentik SSO: ${state.oidc ? 'configured' : 'not configured'} | auth switch: ${state.authEnabled ? 'ON' : 'off'}`);
  if (!state.adminPasswordHash) {
    console.log('         ▸  tip: set ADMIN_PASSWORD env (or zapit/data/config.json adminPasswordHash) to manage the auth switch remotely');
  }
});

process.on('SIGINT', () => { console.log('\nbye'); process.exit(0); });
process.on('SIGTERM', () => process.exit(0));
