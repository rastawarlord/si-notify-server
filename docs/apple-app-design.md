# super-intelligent-push-server native Apple app: design

Status: draft for review. Nothing here is built yet.

## Goal

When a task finishes, one message is created. Every Apple device of the user (iPhone, iPad, Apple Watch) alerts once. Acknowledging the message on any one device:

1. stops the alert everywhere else (removes the delivered notification on each device), and
2. marks the message as acknowledged on the server, so the list on every device agrees.

## Why a native app (and not the web app)

Web push on iOS has no way to clear an alert on another device and no custom action buttons, and the Watch cannot run a web app. A native app using Apple Push Notification service (APNs) gets all three:

- **Silent pushes** (`content-available: 1`) reach the app in the background. The app calls `removeDeliveredNotifications(withIdentifiers:)` to clear the alert. Silent pushes are not allowed on web push, but are allowed on APNs.
- **Notification actions** ("Acknowledge") appear on iPhone, iPad, and Apple Watch.
- **Watch mirroring:** the Watch shows the iPhone's alerts and its actions. A separate Watch app is only needed if the Watch should work when the iPhone is away.

Costs and limits:
- APNs needs the paid Apple Developer Program (currently USD 99 per year). Needs your decision and your Apple ID.
- Background (silent) pushes are throttled by iOS and not guaranteed. If a device is off or out of data, its alert stays until it reconnects. Verify on real devices.
- Mirrored removals from iPhone to Watch are expected to sync. Verify this before relying on it.

## Architecture

```
Task ends
  -> scripts/notify.sh (unchanged)
  -> super-intelligent-push server: store message, send APNs alert to every registered device
       (category TASK_MESSAGE, actions: Acknowledge)
  -> iPhone / iPad / Watch show the alert once

Acknowledge (any device, notification action or in-app):
  -> app POST /api/messages/ack  (device token, not the pairing code)
  -> server marks message acked, bumps badge
  -> server sends silent APNs (content-available, collapse-id = message id) to the other devices
  -> each device's app removes the delivered notification with identifier = message id
```

### Server changes (`server.js`)

- **Device registry** (`data/devices.json`, mode 600): one entry per installed app: `deviceId`, `name`, `apnsToken`, `pairedAt`, `lastSeen`. Not the Watch separately unless it has its own app.
- **Pairing:** the app calls `POST /api/pair` with the pairing code and its APNs token. The server returns a per-device secret. The app stores it in the Keychain. Later calls use that secret, not the pairing code.
- **APNs sender:** HTTP/2 to `api.push.apple.com` (production) or `api.sandbox.push.apple.com` (development), with a token-based JWT signed by the `.p8` key. The key lives in `~/.config/secrets/`, never in the repo. Use the `node:http2` module or the `apn` package.
- **Endpoints:**
  - `POST /api/notify` (existing): stores the message and alerts every device.
  - `GET /api/messages` (existing): now authenticated by device secret.
  - `POST /api/messages/ack` (existing): now authenticated by device secret; sends silent clears to other devices.
- **Web push:** keep it during the transition. Retire it once the native app is verified.

### App (`SuperIntelligentPush`, one universal iOS/iPadOS app, plus a watchOS extension)

Screens:
- **Pair:** enter the server address and pairing code once. Store the device secret in the Keychain.
- **Messages:** newest first. Unacknowledged rows are marked. Tap to read in full.
- **Acknowledge:** per message and "all". Writes through the server so the other devices clear too.
- **Settings:** server address, device name, test alert.

Notification handling:
- Category `TASK_MESSAGE` with action `ACK` ("Acknowledge", no foreground needed).
- `UNUserNotificationCenter` delegate:
  - On the alert: store the message locally for the list.
  - On `ACK`: call the server, then remove the notification.
  - On a silent push: remove the delivered notification whose identifier matches the message id.
- Badge = unacknowledged count from the server.

### Watch

- Mirrors the iPhone alert with the same `ACK` action. Acknowledging on the Watch runs the same code path.
- A watchOS app is optional. Start without it, and add it only if the Watch needs to show the list on its own.

### Data and security

- The server runs on the Mac and goes to sleep with it. Moving the server to dockerhost would keep alerts working while the Mac sleeps. Decide before building (see questions).
- The public tunnel exposes the server. Every endpoint except health and the pairing call needs a device secret or the notify token.
- Message text is stored in `data/messages.json` (mode 600). It contains task names and results, so keep it out of git (the `.gitignore` already covers `data/`).
- No secrets in the repo. The `.p8` key, device secrets, and the notify token stay in `~/.config/secrets/` or the Keychain.

## Build steps (once approved)

1. Enrol in the Apple Developer Program. Create an App ID with the Push Notifications capability, and an APNs `.p8` key. (User step: needs your Apple ID.)
2. Server: device registry, pairing endpoint, APNs sender, silent clear on ack. Unit-test the APNs payloads against a sandbox device.
3. iOS app: pairing, Keychain, message list, notification category with `ACK`, silent-push clear.
4. Test on iPhone (sandbox build), then iPad, then Watch mirroring.
5. Retire the web push path once the native app passes the test plan.

## Test plan

- One task message reaches iPhone, iPad and Watch, each once.
- Acknowledge on the Watch clears the alert on iPhone and iPad within about a minute, and marks it acknowledged in the list on all three.
- Acknowledge on the iPad does the same in reverse.
- A device that is off still shows the alert when it comes back. The clear is delivered then, if the silent push is still valid. Record the actual behaviour.
- Badge count matches unacknowledged messages on every device.
- A bad or missing device secret is refused (403).
- The message text never appears in the APNs payload beyond the alert (keep it short and check the size limit of 4 KB).

## Open questions for you

1. **Apple Developer Program:** will you enrol (USD 99 per year), and which Apple ID should own the app?
2. **Server location:** keep it on the Mac (alerts stop when the Mac sleeps), or move it to dockerhost (always on, but the APNs key and message store move there too)?
3. **Watch app:** mirrored alerts only (simpler), or a standalone Watch app?
4. **Web push:** retire it once the native app works, or keep it as a fallback?
5. **App name and bundle ID:** see decision 5 below; the final bundle ID is `com.<you>.superintelligentpush`.

## Decisions (recorded 2026-12-03)

1. **Apple Developer Program:** not enrolling yet. Enrol when the app is good enough to publish. Until then, no APNs, no silent clears, and no Watch app.
   - Consequence: alerts keep coming from web push for now. Local development can run on a free Apple ID with the app installed on your own device (signed for 7 days at a time). The APNs parts of the build wait for enrolment.
2. **Server location:** the Mac only. Nothing goes on dockerhost, because the app is Apple.
3. **Watch:** mirrored alerts only for now. A standalone Watch app comes later.
4. **Web push:** kept, not retired, and not developed further for now. It is frozen as the fallback and archived for later.
5. **Names:** the app is **Super Intelligent Push** (Xcode project `SuperIntelligentPush`) and the server is `super-intelligent-push-server`. Both are tool-neutral: any AI assistant, agent or script can send pushes. Bundle ID for now: `local.superintelligentpush`.

Scope now: Phase 1 is the mirror-alerts app. Build the app shell, the message list, and the Keychain pairing against the existing server endpoints, with local notifications for testing. Add APNs silent clears after enrolment.
