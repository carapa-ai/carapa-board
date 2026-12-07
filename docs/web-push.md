# Web Push

Browser and iPhone Home Screen web app notifications without Firebase. The
board holds the sender identity and the message encryption; registration and
delivery are described below.

## Configuration

`WEB_PUSH_SUBJECT` turns Web Push on. It is the contact the push services
require from a sender: `mailto:` followed by an address, or an `https://` URL.
The value is sent to the Apple, Google and Mozilla push services with every
message.

- Unset or empty: Web Push is off.
- A non-empty value that is neither form: Web Push is off and boot logs one
  warning naming the variable.
- Changing the value needs a board restart.

## Key

The board creates a P-256 sender key (PKCS#8 PEM) at boot when Web Push is on:

- Docker secret `/run/secrets/web_push_vapid_private_key`, used when it exists;
- otherwise `STORE_DIR/secrets/web_push_vapid_private_key` (file mode 0600,
  directory 0700), created on first boot. An existing key is never replaced.

A key file that cannot be read or is not a P-256 private key disables Web Push
for that process and logs one error naming the path.

Back the key up. A lost key invalidates every browser subscription, and users
must turn notifications on again. There is one key per board and no rotation
command.

`GET /api/push/web-config` (signed-in users) returns `{enabled, publicKey}`,
with the public key (`applicationServerKey`) as base64url. The web UI reads it
to subscribe.

## Turning it on

1. Set `WEB_PUSH_SUBJECT` and restart the board (see Configuration).
2. Open the board in the browser, go to Account → Devices and choose
   **Turn on notifications** under "Notifications on this device". Allow the
   browser's permission prompt.
3. The card then reads "Notifications are on for this device." From then on
   the board's notifications arrive on this device, also when the tab is
   closed. **Turn off** removes the subscription again.

Signing out removes the browser's subscription, so a signed-out browser no
longer shows the previous user's notifications. The next page load while
signed in re-registers an existing subscription with the board, and drops it
when the board's key has changed (turn notifications on again then).

## iPhone and iPad

Requires iOS or iPadOS 16.4 or newer. Safari only allows notifications for a
web app on the Home Screen, so first open the Share menu, choose **Add to Home
Screen**, then open CarapaBoard from the Home Screen icon and turn
notifications on from Account → Devices there.

The board needs HTTPS with a publicly trusted certificate for the browser to
accept the service worker (`/sw.js`). Whether a certificate authority
installed by hand on the phone is enough is untested.

## Limits

- A board with a self-signed certificate cannot be used: the browser refuses
  the service worker, so notifications cannot be turned on. The card reports
  it.
- There is no offline support, no install prompt and no 512-pixel icon.
  Chrome may not offer its own install banner; notifications in Chrome do not
  need installation.
- Each browser profile is turned on separately, and each user does it
  themselves.
- If the cleanup at sign-out fails (for example offline), the old subscription
  stays until the next sign-in in that browser replaces it or the push service
  reports it gone.
- The Android app keeps using Firebase and never registers the service worker.

## Supported browsers and push services

A browser subscription contains a URL chosen by the client, and the board
sends requests to it. Registration (`POST /api/devices/push-token` with
`platform: "web"`) and every send therefore accept only these push services:

| Host                                | Browsers                       |
| ----------------------------------- | ------------------------------ |
| `fcm.googleapis.com`                | Chrome and Chromium browsers   |
| `updates.push.services.mozilla.com` | Firefox                        |
| `*.push.apple.com`                  | Safari on iPhone, iPad and Mac |
| `*.notify.windows.com`              | Edge                           |

The endpoint must be `https` without credentials, on port 443. Other push
services (self-hosted ones, browsers not listed) are refused with
`invalid web push subscription`. The board must be able to reach these hosts
on port 443.

Registration returns `web push is not configured on this server` while
`WEB_PUSH_SUBJECT` is unset or invalid.

## What is sent

`notify_user` sends every browser subscription of a recipient one encrypted
message: `{v, ref, title, body, url}`.

- `title` is the notification summary (trimmed, at most 120 characters).
- `body` is the text, cut to 300 characters with `…` for a text notification;
  for every other kind (forms) it is `Open CarapaBoard to respond.`
- `url` is the notification's link when it is a path on the board (starts with
  `/`, not `//`), otherwise `/`.
- A user's quiet hours can hold a push back until their window ends and then
  send one push or a digest instead; see "Quiet hours" in
  [fcm-setup.md](fcm-setup.md).

Title, body and link travel inside the encrypted message. The push service
sees only the subscription address, the message size and the time. The text
is visible on the lock screen, as on Android.

Pushes go only to devices that are active, approved and not expired, of a
user that is not disabled. Deactivating a device stops them; reactivating it
resumes them without a new subscription.

Only new notifications are sent to browsers. A browser must show a
notification for every push it receives (Safari cancels subscriptions that
receive pushes without one), so the silent messages used for Android (dismiss
after acknowledging elsewhere, live speech pings) are not sent to browsers: a
notification acknowledged on another device stays in the browser's
notification list. Forms are answered in the app, not in the notification.

A send is not retried. Subscriptions the push service reports as gone are
deleted; other failures keep the subscription. Without Firebase, Android
tokens that are still registered are counted as failed on every send and kept.
