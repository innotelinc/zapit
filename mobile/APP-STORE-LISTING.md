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
| Keywords | 100 | `file,transfer,send,files,airdrop,p2p,webrtc,share,zip,wifi,nearby,direct` |
| Support URL | — | `https://zapp.innotel.tech/` |
| Marketing URL | — | `https://zapp.innotel.tech/` (optional) |
| Privacy Policy URL | — | `https://zapp.innotel.tech/privacy` |
| Version | — | `1.0` |
| Copyright | — | `<year and rights holder, e.g. 2026 Innotel>` |

The support and marketing URLs are the app's own address because the repository
has no separate support page; replace them if one appears.

Keywords are a comma-separated list **with no space anywhere in it**. App Store
Connect refuses a spaced list outright, and it keeps single terms, so `file
transfer` is not a keyword it stores — `file` and `transfer` are. Split the phrase
rather than closing the gap (`sendfiles` matches nothing). Keep this line equal to
`innotelinc/mintmark`'s `zapit/store.json`, whose `keywords` field the release job
writes: a spaced list in either one is a write Apple rejects.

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

## App Review notes

Paste into App Store Connect → App Review Information → **Notes**. The field allows
4,000 characters; this draft is about 1,900. It exists because a reviewer has one
device and ZAPIT needs two, so the second screen is our public web build — the
same page, no install.

```text
ZAPIT needs two screens to show a transfer, and App Review has one, so please pair
the app with our public web build in a desktop browser. Neither side has a login,
an account, or anything to purchase.

PAIR
1. Open the app. In the "Room code" field, type: appreview-01
2. Tap Pair.
3. On a desktop browser, open: https://zapp.innotel.tech/?room=appreview-01
The page fills in that code and pairs on load, so both screens show the same room.

SEND FROM THE APP
4. In the app, tap "browse" under "Drop files or folders here" and pick any photo
   or file.
5. It appears in the browser as a transfer row with progress; when it completes,
the browser offers Save.

SEND FROM THE BROWSER TO THE APP
6. On the desktop page, drop a file onto "Drop files or folders here" (or click
   "browse").
7. It appears in the app as a row with a checkmark and its size. Tap Save: the
file is written to the app's folder and the app says where it went — Files, then
"On My iPhone" then "ZAPIT".

ZINGS (short text, same connection)
8. Type a line in the box next to "Zap a Zing" on either side and tap "Zap it";
it appears in "Received zings appear here" on the other side.

WHAT TO EXPECT
- No sign-in, account, subscription or in-app purchase exists anywhere in the app.
- The only permission prompt is the iOS file picker, triggered by your own taps.
- The QR code in the app encodes a local-network address and is not used here.
- The footer on each screen reads "mode: p2p" when the two devices connected
directly, or "mode: relay" when the network blocked that and the transfer went
through our server as the designed fallback. Both modes transfer files; relayed
data is passed through in memory and not stored.
- iPhone and iPad run the same universal build; the steps are identical.

Privacy policy: https://zapp.innotel.tech/privacy
Support: https://github.com/innotelinc/zapit/issues
```

Saving a received file in the app is native code and cannot be exercised from
this repository, so it belongs on the device pass: the save writes through
`@capacitor/filesystem` into the app's Documents folder (why: `WKWebView` ignores
`<a download>` on `blob:` URLs, [webkit.org bug 216918](https://bugs.webkit.org/show_bug.cgi?id=216918)),
and `Info.plist` exposes that folder in Files. On the device, check three things:
the file lands in Files → On My iPhone → ZAPIT, the app's confirmation names that
path, and a large transfer still saves (the bytes are base64-encoded in memory).
If the plugin is missing from a build, Save says so instead of failing silently.

The web build keeps the ordinary browser download, so the same step reads
differently in a browser: there Save downloads the file.

## Still owner-only

Not copy, and deliberately not invented here: the **price** (free is still a
price and must be set), **content rights**, the **age rating** questionnaire
(nothing objectionable in the app, so 4+ is the expected outcome), **App Review
contact** details, **screenshots** from a real build, and **signing**. See
[What is not in this repository](README.md#what-is-not-in-this-repository).
