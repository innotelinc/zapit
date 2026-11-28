#!/usr/bin/env node
/**
 * mobile-shell.js — the App Store build's three seams, held in place.
 *
 * 1. The server only answers cross-origin when the caller is named in
 *    ZAPIT_CORS_ORIGINS. The iOS shell's page origin is capacitor://localhost,
 *    so without that allowlist its /api/config and /api/lan calls are refused by
 *    the browser and the app pairs but shows no QR and no auth state. An
 *    unnamed origin must stay exactly as it was: no header at all.
 * 2. The bundled UI must carry the API origin ahead of its own script, because
 *    the page has to know where the server is before it boots.
 * 3. The store build's footer must point at the policy page that ships beside
 *    it, not at the web route: /privacy is the server's, and the WebView has no
 *    server to ask. The link target is checked to exist, so the footer cannot
 *    point somewhere the bundle leaves behind.
 */
'use strict';

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const MOBILE = path.join(ROOT, '..', 'mobile');
const PORT = 15170;
const ORIGIN = 'capacitor://localhost';

let passed = 0;
let failed = 0;
function ok(name, cond, extra) {
  if (cond) { passed++; console.log(`  ✔ ${name}`); }
  else { failed++; console.error(`  ✘ ${name}${extra ? ` — ${extra}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(method, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(`http://127.0.0.1:${PORT}${p}`, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Load a built page the way the WebView does: its own script, no server. The
 * probe requests are stubbed out — this checks what the page does before it
 * talks to anyone.
 */
async function loadShellPage(html, opts = {}) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {}); // a failed stub request is not the subject here
  const dom = new JSDOM(html, {
    url: 'https://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.fetch = async () => ({ ok: true, json: async () => ({ authEnabled: false }), text: async () => '' });
      // Native plugins arrive over the Capacitor bridge. opts.writes stands one in
      // and records what the page would have handed the device.
      if (opts.writes) {
        window.Capacitor = {
          Plugins: {
            Filesystem: {
              writeFile: async (call) => { opts.writes.push(call); return { uri: `file:///documents/${call.path}` }; },
            },
          },
        };
      }
    },
  });
  await sleep(100); // let boot()'s awaits settle
  return dom;
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zapit-shell-'));
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ADMIN_PASSWORD: 'shell-test',
      ZAPIT_DATA_DIR: dataDir,
      ZAPIT_CORS_ORIGINS: `${ORIGIN}, capacitor://staging`,
      AUTH_ENABLED: 'false',
    },
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 100; i++) {
      try { await request('GET', '/healthz'); break; } catch { await sleep(50); }
    }

    console.log('▶ cross-origin allowlist');
    const named = await request('GET', '/api/config', { Origin: ORIGIN });
    ok('named origin is answered', named.status === 200, `status ${named.status}`);
    ok('Access-Control-Allow-Origin echoes it', named.headers['access-control-allow-origin'] === ORIGIN, String(named.headers['access-control-allow-origin']));
    ok('credentials are allowed for it', named.headers['access-control-allow-credentials'] === 'true');
    ok('the answer varies by origin', /origin/i.test(String(named.headers.vary)));

    const second = await request('GET', '/api/config', { Origin: 'capacitor://staging' });
    ok('a second listed origin is answered too', second.headers['access-control-allow-origin'] === 'capacitor://staging');

    const stranger = await request('GET', '/api/config', { Origin: 'https://evil.example' });
    ok('an unlisted origin gets no CORS header', !stranger.headers['access-control-allow-origin'], String(stranger.headers['access-control-allow-origin']));

    const sameOrigin = await request('GET', '/api/config');
    ok('a request with no Origin is untouched', !sameOrigin.headers['access-control-allow-origin'] && sameOrigin.status === 200);

    const preflight = await request('OPTIONS', '/api/config', {
      Origin: ORIGIN,
      'Access-Control-Request-Method': 'GET',
    });
    ok('preflight is accepted', preflight.status === 204, `status ${preflight.status}`);
    ok('preflight names the methods', /GET/.test(String(preflight.headers['access-control-allow-methods'])));

    const evilPreflight = await request('OPTIONS', '/api/config', { Origin: 'https://evil.example' });
    ok('preflight from an unlisted origin is not given permission', !evilPreflight.headers['access-control-allow-origin']);

    console.log('▶ bundled UI');
    const built = spawnSync(process.execPath, ['build.mjs'], {
      cwd: MOBILE,
      env: { ...process.env, ZAPIT_API_ORIGIN: 'https://staging.zapit.example' },
      encoding: 'utf8',
    });
    ok('build.mjs succeeds', built.status === 0, built.stderr || built.stdout);

    const html = fs.readFileSync(path.join(MOBILE, 'www', 'index.html'), 'utf8');
    ok('the API origin is injected', html.includes('window.ZAPIT_API_ORIGIN="https://staging.zapit.example"'));
    ok('it is set before the app script runs', html.indexOf('window.ZAPIT_API_ORIGIN') < html.indexOf('function connect()'));
    ok('the server calls are not left relative', !html.includes("fetch('/api/config')") && !html.includes('new WebSocket(`${proto}://${location.host}/ws`)'));
    ok('the bundled icons ship with it', fs.existsSync(path.join(MOBILE, 'www', 'icon-180.png')));
    ok('the admin panel is left out of the store build', !fs.existsSync(path.join(MOBILE, 'www', 'admin.html')));

    const shell = await loadShellPage(html);
    try {
      const doc = shell.window.document;
      const link = doc.getElementById('privacyLink');
      const target = link && link.getAttribute('href');
      ok('the footer keeps a privacy link in the shell', !!link);
      ok('and it points at the bundled page, not the web route', target === 'privacy.html', String(target));
      ok('the link target ships with the app', !!target && !path.isAbsolute(target) && !target.includes('://')
        && fs.existsSync(path.join(MOBILE, 'www', target)));
      const policy = target && fs.existsSync(path.join(MOBILE, 'www', target))
        ? fs.readFileSync(path.join(MOBILE, 'www', target), 'utf8')
        : '';
      ok('and it is the policy, not the app shell again', policy.includes('Privacy Policy') && !policy.includes('id="modeTag"'));
      ok('the dead admin link stays gone too', !doc.getElementById('adminLink'));
    } finally {
      shell.window.close();
    }

    // A received file is kept through the Filesystem plugin: the WebView cannot
    // download a blob: URL, so this is the only working save inside the app.
    const writes = [];
    const saver = await loadShellPage(html, { writes });
    try {
      const w = saver.window;
      await w.__zapitSave(new w.Blob(['hello']), 'note.txt');
      ok('a save in the shell calls the Filesystem plugin', writes.length === 1, `${writes.length} writeFile calls`);
      ok('into the app Documents folder, under ZAPIT/', writes[0] && writes[0].path === 'ZAPIT/note.txt' && writes[0].directory === 'DOCUMENTS', JSON.stringify(writes[0] && { path: writes[0].path, directory: writes[0].directory }));
      ok('with the file bytes base64-encoded', writes[0] && writes[0].data === 'aGVsbG8=', String(writes[0] && writes[0].data));
      await w.__zapitSave(new w.Blob(['x']), '../../escape.txt');
      ok('and a name cannot climb out of that folder', writes[1] && writes[1].path === 'ZAPIT/.._.._escape.txt', String(writes[1] && writes[1].path));
    } finally {
      saver.window.close();
    }

    const again = spawnSync(process.execPath, ['build.mjs'], { cwd: MOBILE, encoding: 'utf8' });
    const rebuilt = fs.readFileSync(path.join(MOBILE, 'www', 'index.html'), 'utf8');
    ok('a second build succeeds', again.status === 0, again.stderr);
    ok('and still injects it exactly once', rebuilt.split('<script>window.ZAPIT_API_ORIGIN=').length - 1 === 1);
  } finally {
    server.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
