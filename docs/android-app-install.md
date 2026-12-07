# Installing the Android app from the board

An operator builds one release-signed APK for the board and publishes it into
the board's store. Every team member then downloads it from the board itself,
without USB or a debug build.

## 1. Build

Set up the signing keystore as in
[Android Play release](android-play-release.md#1-release-build-and-signing) and
the board's own Firebase project as in [FCM setup](fcm-setup.md) (the build
needs `ui/android/app/google-services.json`). Then, from a clean checkout:

```bash
export ANDROID_RELEASE_KEYSTORE_PROPERTIES=/path/to/keystore.properties
ui/android/build-release.sh apk
```

`build-release.sh` with no argument or `bundle` still builds the Play bundle.
The APK contains no board address, certificate pin or OTA key; the app gets
them from the pairing link. The script prints the APK path, size, sha256,
versionCode, versionName and commit.

## 2. Publish

After a successful build the script runs
`bun scripts/publish-android-apk.ts --apk <file> --version-code <n> --version-name <s> --commit <sha> --dir <dir>`.
It copies the APK to `<dir>/carapa-board-<versionCode>-<12 hex of sha256>.apk`,
then writes `<dir>/latest.json` through a temporary file and a rename, then
removes older `carapa-board-*.apk` files from `<dir>`. It refuses and changes
nothing for a missing or empty APK or an invalid version code, version name or
commit. Publishing a lower versionCode than the current one is allowed.

- With `ANDROID_APK_PUBLISH_DIR` set (for example to the board's
  `store/android-app/`), the script publishes there.
- Otherwise it publishes to `ui/android/app/build/outputs/apk/release/publish`.
  Copy both files in that directory (the APK and `latest.json`) into the
  board's `store/android-app/`.

## 3. Download

The board serves these public URLs (no sign-in needed):

| URL                         | Response                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `/android-app/latest.json`  | `file`, `versionCode`, `versionName`, `sha256`, `size`, `commit` of the published APK |
| `/android-app/download`     | Redirect to the APK file                                                              |
| `/android-app/files/<file>` | The APK (`carapa-board.apk` as download name)                                         |

All three answer 404 while no valid APK is published. `latest.json` is read on
each request, so a new publish is live at once.

## For team members

Open Account → Devices in the board on a computer. The "Connect the Android
app" card has two steps:

1. **Step 1: install the app.** Scan the first code with the phone camera (or
   open the link, or use "Copy link"). It downloads the APK from the board's
   Remote URL when that holds a valid address, otherwise from the Home / LAN URL.
   Android asks once to allow installs from the browser. If an app installed
   over USB is present, uninstall it first. If the address uses a certificate phones do not
   trust, the phone's browser warns before the download. The step shows only
   when an APK is published; otherwise the card says so.
2. **Step 2: connect the app.** Scan the second code with the phone camera
   while the app is signed out, as before.

When the app is too old for a web update, it shows "Android app update
required". If the board publishes an APK at least as new as the one the update
needs, the dialog also offers "Download the new app" and "Copy link". Install
it, then apply the web update. The app does not announce a newer APK unless a
web bundle requires it.

## Operator notes

- Keep the same signing keystore for every later build. Android refuses to
  update an app signed with another key; users must uninstall first.
- A debug build installed over USB (`ui/android/install-apk.sh`) has a
  different signature. Uninstall it before installing the release APK.
- Android asks each user to allow installs from the browser they download with.
- The download is public, like the web bundles under `/android-updates/`. The
  APK holds no board address or credential, only the Firebase client
  configuration that every distributed APK contains.
- The board does not check the APK's signature or contents; `store/android-app/`
  is operator-controlled. Do not run two publishes at the same time.
