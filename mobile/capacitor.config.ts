import type { CapacitorConfig } from '@capacitor/cli'

/**
 * The App Store build of ZapIt.
 *
 * The UI is bundled: build.mjs copies zapit/public into www/, so the app opens
 * with no network and its page origin is capacitor://localhost rather than the
 * server. Everything that needs the server (config, QR/LAN info, the signaling
 * socket) is pointed at API_ORIGIN, which build.mjs injects — see
 * zapit/public/index.html and the ZAPIT_CORS_ORIGINS note in zapit/.env.example.
 */
const config: CapacitorConfig = {
  appId: 'tech.innotel.zapit',
  appName: 'ZAPIT',
  webDir: 'www',
  ios: {
    // The page paints its own safe-area padding from env(safe-area-inset-*).
    // Letting the web view add its own insets as well leaves a white strip below
    // the content on a home-indicator phone.
    contentInset: 'never'
  }
}

export default config
