#!/usr/bin/env node
/**
 * Bundles the ZapIt UI into the iOS shell.
 *
 * The App Store build ships the interface itself — zapit/public — instead of
 * loading the website in a web view, which is the difference between an app and
 * a wrapper. What it cannot ship is the server: rooms, signaling and the relay
 * live at API_ORIGIN, and the bundled page has to be told where that is.
 *
 * So this copies zapit/public into www/ and injects one script ahead of the
 * page's own:
 *
 *   <script>window.ZAPIT_API_ORIGIN="https://zapp.innotel.tech";</script>
 *
 * index.html reads that constant for /api/* and the /ws socket, and falls back
 * to its own origin on the web, where nothing changes. Override the origin with
 * ZAPIT_API_ORIGIN=... for a staging server.
 *
 * Two more steps belong to the shell rather than the site:
 *
 *  - admin.html is left out. The admin panel is the operator's surface in a
 *    browser; a consumer build that shipped it would hand App Review a login
 *    form with nothing behind it.
 *  - the 1024 App Store icon is rendered from zapit/public/icon.svg, flattened
 *    onto the shell's background, because App Store Connect refuses an icon with
 *    an alpha channel. It needs `sharp` (a devDependency) and the ios/ project;
 *    both are absent in the web test suite, where this step is skipped.
 *
 * Run `npm run sync` (this script, then `cap sync ios`) before building in
 * Xcode; `cap sync` copies www/ into ios/App/App/public and writes the
 * generated config.xml / capacitor.config.json the project ignores.
 */
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'zapit', 'public')
const OUT = path.join(HERE, 'www')
const PROJECT = path.join(HERE, 'ios', 'App', 'App')
const IOS_PUBLIC = path.join(PROJECT, 'public')

const API_ORIGIN = (process.env.ZAPIT_API_ORIGIN || 'https://zapp.innotel.tech').replace(/\/+$/, '')

async function main() {
  if (!/^https?:\/\/[^/\s]+$/.test(API_ORIGIN)) {
    throw new Error(`API origin must be a bare http(s) origin, got ${JSON.stringify(API_ORIGIN)}`)
  }

  await rm(OUT, { recursive: true, force: true })
  await mkdir(OUT, { recursive: true })
  await cp(SRC, OUT, { recursive: true })

  const index = path.join(OUT, 'index.html')
  const html = await readFile(index, 'utf8')
  if (!html.includes('<head>')) throw new Error('index.html has no <head> — cannot inject the API origin')
  if (html.includes('<script>window.ZAPIT_API_ORIGIN=')) {
    throw new Error('this copy of index.html already carries an injected API origin')
  }

  const inject = `<script>window.ZAPIT_API_ORIGIN=${JSON.stringify(API_ORIGIN)};</script>`
  await writeFile(index, html.replace('<head>', `<head>\n${inject}`))

  await rm(path.join(OUT, 'admin.html'), { force: true })

  console.log(`zapit-ios ▸ bundled ${await count(OUT)} files from zapit/public into mobile/www`)
  console.log(`           ▸ API origin ${API_ORIGIN}`)

  // What `cap sync` would do with webDir. Done here as well so the Xcode project
  // has its public/ resources even when sync is skipped on a machine without
  // CocoaPods. Before `cap add ios` there is no project to copy into, and
  // creating one here would make Capacitor think the platform already exists.
  if (await exists(PROJECT)) {
    await mkdir(IOS_PUBLIC, { recursive: true })
    await cp(OUT, IOS_PUBLIC, { recursive: true })
    console.log('           ▸ copied www/ into ios/App/App/public')
  }

  await renderAppIcon()
}

// The 1024 App Store icon is not committed: it is the same bolt as
// zapit/public/icon.svg, rendered at build time.
async function renderAppIcon() {
  if (!(await exists(PROJECT))) {
    console.log('zapit-ios ▸ no ios/ project yet — skipped AppIcon (run `npx cap add ios`)')
    return
  }

  let sharp
  try {
    ;({ default: sharp } = await import('sharp'))
  } catch {
    // Only an Xcode archive needs the PNG, and only a machine with the mobile
    // dependencies installed can make one. The web test suite runs this too.
    console.log('zapit-ios ▸ sharp not installed — skipped AppIcon (npm install in mobile/)')
    return
  }

  const svg = await readFile(path.join(SRC, 'icon.svg'))
  const bg = { r: 11, g: 13, b: 16, alpha: 1 }
  const out = path.join(PROJECT, 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png')
  await mkdir(path.dirname(out), { recursive: true })
  await sharp(svg, { density: 288 })
    .resize(1024, 1024, { fit: 'contain', background: bg })
    .flatten({ background: bg })
    .removeAlpha()
    .png({ compressionLevel: 9, palette: true, colours: 128, effort: 10 })
    .toFile(out)
  console.log('           ▸ rendered AppIcon-512@2x.png from zapit/public/icon.svg')
}

async function exists(target) {
  return !!(await stat(target).catch(() => null))
}

async function count(dir) {
  let files = 0
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    files += entry.isDirectory() ? await count(path.join(dir, entry.name)) : 1
  }
  return files
}

if (!(await exists(SRC))) {
  console.error(`zapit-ios ▸ missing ${path.relative(HERE, SRC)} — run from the zapit checkout`)
  process.exit(1)
}

main().catch((err) => {
  console.error(`zapit-ios ▸ ${err.message}`)
  process.exit(1)
})
