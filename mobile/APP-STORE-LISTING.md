# App Store listing — copy and App Privacy answers

Everything on this page goes into App Store Connect by hand. The app record has
to exist first (see [Creating the app record](README.md#creating-the-app-record)),
and the App Privacy answers are part of the version, so they are saved with it
before submission.

Character counts are against Apple's limits and were checked; only the fields
with a limit are listed. Text in `<angle brackets>` is the owner's to supply.

## Listing

| Field | Limit | Value |
| --- | --- | --- |
| Name | 30 | `ZAPIT File Transfer` |
| Subtitle | 30 | `Send files between devices` |
| Keywords | 100 | `file transfer,send files,airdrop,p2p,webrtc,share files,zip,files,wifi,nearby,direct` |
| Support URL | — | `https://zapp.innotel.tech/` |
| Marketing URL | — | `https://zapp.innotel.tech/` (optional) |
| Privacy Policy URL | — | `https://zapp.innotel.tech/privacy` |
| Version | — | `1.0` |
| Copyright | — | `<year and rights holder, e.g. 2026 Innotel>` |

The support and marketing URLs are the app's own address because the repository
has no separate support page; replace them if one appears.

### Promotional text (170)

```text
No account, no cloud, no upload folder. Pair two devices with one room code and zap files, folders and text across — device to device whenever the network allows it.
```

### Description (4000)

```text
ZAPIT File Transfer moves files between your own devices — iPhone to Mac, laptop to iPad — without an account, an email address, or a copy left behind in cloud storage.

Open ZAPIT on both devices, type the same room code, and drop what you want to send. The two devices connect and stream the data across. When a direct peer-to-peer connection is possible, your files travel device to device and never touch the server. If the network blocks that connection, ZAPIT falls back to a relay so the transfer still arrives.

SEND ANYTHING
• Files of any type, one or many at a time
• Whole folders from a computer — a folder drop arrives as one ZIP on the receiving device
• Zings: quick text, links or code snippets sent alongside your files
• Progress for every transfer, and Save or Save all as ZIP when it lands

BUILT FOR TWO SCREENS
• Pair with a room code: the same short code on each device is all it takes
• Codes rotate on their own — 15 minutes idle, paused while devices are connected — or with one tap
• Leave a room cleanly and pair a new code whenever you like
• Works between the app and ZAPIT in a browser, so a phone and a computer can swap files

NOTHING KEPT
• No account, no sign-up, no ads, no analytics, no tracking
• Files are never stored on the server; when a relay is needed they pass through in memory and are gone
• Close the app and the room is gone with it

ZAPIT is made for devices you already own: both ends stay open for the length of the transfer.

Requires iOS 15 or later. The other device can run ZAPIT for iOS or open zapp.innotel.tech in any modern browser.
```

## App Privacy

App Store Connect → **App Privacy** → **Get Started**, then:

| Question | Answer |
| --- | --- |
| Do you or your third-party partners collect data from this app? | **No** — "No, we do not collect data from this app" |
| Data types to declare | none |
| Used for tracking? | **No** |

That yields the **Data Not Collected** label. It matches what the binary
declares: `mobile/ios/App/App/PrivacyInfo.xcprivacy` has an empty
`NSPrivacyCollectedDataTypes` and `NSPrivacyTracking` = false, and reviewers do
compare the two.

Why it is accurate for this build:

- No account, no sign-up, no email capture — a room code is the only identifier
  and it lives in the app, not in a database.
- No analytics, crash-reporting, advertising or attribution SDK. The app ships a
  Capacitor WebView, not a data-collecting framework.
- Nothing is written to disk server-side. Room state and relayed chunks exist in
  memory only (`zapit/server.js`), which is real-time handling, not collection.
- The only things stored on the phone are the last room code and a device label
  in local storage — on-device data, so not collected.

This answer would have to change if any of these are added later: analytics or
crash reporting, accounts or sign-in for end users, persistent logging of rooms
or transfers on the server, or a third-party SDK that phones home. Adding one of
those means updating both this form and `PrivacyInfo.xcprivacy`.

## Privacy policy

The URL is mandatory even for an app that collects nothing, and it is live:
`https://zapp.innotel.tech/privacy` is `zapit/public/privacy.html`, served at
`/privacy` by the same process that serves the app. Editing the policy is an
edit to that file — the listing only holds the address. The text below is what
that page publishes, kept here so a change to one is a reminder to change the
other.

```markdown
# ZAPIT File Transfer — Privacy Policy

Last updated: 28 November 2026

ZAPIT File Transfer ("ZAPIT") moves files between devices you control. This
policy explains what the app does with your information. In short: it collects
nothing.

## What we collect

Nothing. There is no account, no sign-up, no email address, no advertising, no
analytics and no tracking. We do not build a profile of you, and we do not sell
or share data about you.

## What stays on your device

ZAPIT remembers the last room code you used and a short label for your device
(for example "iPhone · Safari") in the app's local storage, so the app is ready
the next time you open it. Both stay on your device and are deleted with the
app. Your files stay on your devices.

## What happens during a transfer

When you pair two devices with the same room code, ZAPIT tries to connect them
directly. In that mode files travel from one device to the other and never reach
our server.

If a direct connection is not possible, ZAPIT relays the transfer through the
ZAPIT server so it still arrives. Relayed data is passed along as it arrives and
is not written to disk, not stored after the transfer, and not read by us. Room
codes and connection state exist only in the server's memory while the room is
open.

## Third parties

ZAPIT uses no advertising, analytics, crash-reporting or attribution services,
and no third-party SDK collects data through the app. Transfers go only to the
device you paired with, or to the ZAPIT server that the app is configured to
use.

## Children

ZAPIT is a general-purpose file transfer tool. It is not directed at children
and collects no personal information from anyone.

## Changes

If this policy changes, the updated version will be published at this address
with a new date.

## Contact

Questions about this policy:
https://github.com/innotelinc/zapit/issues
```

## Still owner-only

Not copy, and deliberately not invented here: the **price** (free is still a
price and must be set), **content rights**, the **age rating** questionnaire
(nothing objectionable in the app, so 4+ is the expected outcome), **App Review
contact** details, **screenshots** from a real build, and **signing**. See
[What is not in this repository](README.md#what-is-not-in-this-repository).
